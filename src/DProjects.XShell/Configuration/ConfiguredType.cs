using System.Reflection;
using System.Text.Json;
using DProjects.XShell.Services;
using DProjects.XShell.Services.Auth;

namespace DProjects.XShell.Configuration {

    // Resolves configured handler types and binds their options for startup activation.
    internal static class ConfiguredType {

        // methods
        internal static void ValidateHandlerDeclaration(string handler, string path, JsonElement options, string? authorization, string field, bool routeGroup = false) {
            // Validate declaration fields in order before resolving handlers or collecting contributions.
            if (string.IsNullOrWhiteSpace(handler)) throw new ServerConfigurationException($"{field}.handler is required and must be a nonempty string.");
            if (handler.Split(',', 2)[0].Trim() == "DProjects.Fs.Http.FilesystemHttpMiddleware") {
                throw new ServerConfigurationException($"{field}.handler: FilesystemHttpMiddleware has been removed. Use DProjects.XShell.Endpoints.FilesystemEndpoint under endpoints.");
            }
            if (!RequestPaths.IsMountPath(path) || (routeGroup && path.IndexOfAny(['{', '}']) >= 0)) {
                var mountKind = routeGroup ? "literal HTTP mount path" : "HTTP mount path";
                throw new ServerConfigurationException($"{field}.path: Expected a valid {mountKind}.");
            }
            if (options.ValueKind != JsonValueKind.Object) throw new ServerConfigurationException($"{field}.options must be a JSON object.");
            if (authorization != null && !AuthRegistration.IsName(authorization)) {
                throw new ServerConfigurationException($"{field}.authorization: Expected a valid policy name.");
            }
        }
        internal static Type? Resolve(string reference) {
            // Resolve names through the runtime loader and keep file paths and URLs out of configuration.
            if (reference.IndexOfAny(['/', '\\', ':']) >= 0) return null;
            try {
                return Type.GetType(reference, assemblyResolver: null,
                    (assembly, name, ignoreCase) => (assembly ?? typeof(ConfiguredType).Assembly).GetType(name, false, ignoreCase), throwOnError: false);
            } catch (Exception exception) when (exception is ArgumentException or TypeLoadException or IOException or BadImageFormatException or
                NotSupportedException or AmbiguousMatchException) {
                // Loader diagnostics can contain the supplied name or assembly location.
                return null;
            }
        }
        internal static object[] BindHandlerOptions(Type? optionsType, Type[] parameters, JsonElement options, string field, string kind) {
            // Give each declaration its own options instance and require an unambiguous constructor slot.
            if (optionsType == null) {
                if (options.EnumerateObject().Any()) {
                    throw new ServerConfigurationException($"{field}.options: This {kind} does not accept configuration options.");
                }
                return [];
            }
            if (!optionsType.IsClass || !optionsType.IsVisible || optionsType.IsAbstract || optionsType.ContainsGenericParameters ||
                parameters.Count(parameter => parameter == optionsType) != 1 ||
                parameters.Count(parameter => parameter.IsAssignableFrom(optionsType)) != 1) {
                throw new ServerConfigurationException($"{field}.options: Expected a public, concrete nested Options class with one unambiguous constructor parameter of that type.");
            }
            try {
                var boundOptions = ServerConfigurationLoader.Deserialize(options, optionsType, field + ".options");
                if (boundOptions == null) throw new ServerConfigurationException($"{field}.options: Options must bind to an instance of the Options class.");
                return [boundOptions];
            } catch (Exception exception) when (exception is not (ServerConfigurationException or OperationCanceledException)) {
                throw new ServerConfigurationException($"{field}.options: Could not bind {kind} options. Check the options class and its configuration.");
            }
        }
        internal static T CreateRegistrar<T>(string handler, string field, string kind) where T : class {
            // Resolve and activate only a configured public registrar using the same class resolution as middleware.
            var type = Resolve(handler);
            if (type == null) {
                throw new ServerConfigurationException($"{field}.handler: Registrar type could not be resolved. Use a full type name for XShell types or an assembly-qualified name.");
            }
            if (!type.IsClass || !type.IsVisible || type.IsAbstract || type.ContainsGenericParameters ||
                !typeof(T).IsAssignableFrom(type) || type.GetConstructor(Type.EmptyTypes) == null) {
                throw new ServerConfigurationException($"{field}.handler: Expected a public, concrete {typeof(T).Name} with a public parameterless constructor.");
            }
            try {
                return (T)Activator.CreateInstance(type)!;
            } catch (Exception exception) when (exception is not OperationCanceledException) {
                throw new ServerConfigurationException($"{field}.handler: Could not initialize the {kind} registrar.");
            }
        }
    }
}
