using System.Reflection;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Services {

    internal sealed class MiddlewareRegistration(Type implementation, PathString mountPath, object[] arguments, ParameterInfo[] invocationDependencies) {

        // methods
        internal static MiddlewareRegistration[] Prepare(Extensions.MiddlewareConfig[] declarations) {
            // Resolve and bind every declaration before any middleware can be initialized.
            ServerConfigurationLoader.ValidateMiddlewares(declarations);
            var registrations = new MiddlewareRegistration[declarations.Length];
            for (var index = 0; index < declarations.Length; index++) {
                var field = $"middlewares[{index}]";
                var declaration = declarations[index];
                var type = ResolveType(declaration.Implementation, field);
                var dependencies = GetInvocationDependencies(type, field);
                var arguments = BindArguments(type, declaration.Options, field);
                registrations[index] = new MiddlewareRegistration(type, new PathString(declaration.Path), arguments, dependencies);
            }
            return registrations;
        }

        internal void Register(IApplicationBuilder app, int index) {
            // Detect missing request dependencies before listening without instantiating scoped services.
            if (invocationDependencies.Length > 0) {
                var services = app.ApplicationServices.GetRequiredService<IServiceProviderIsService>();
                foreach (var parameter in invocationDependencies) {
                    var key = parameter.GetCustomAttribute<FromKeyedServicesAttribute>()?.Key;
                    var registered = key == null ? services.IsService(parameter.ParameterType) :
                        app.ApplicationServices.GetService<IServiceProviderIsKeyedService>()?.IsKeyedService(parameter.ParameterType, key) == true;
                    if (!registered) {
                        throw new ServerConfigurationException($"middlewares[{index}].implementation: Register the required Invoke or InvokeAsync dependencies with ASP.NET Core DI.");
                    }
                }
            }

            // Use native middleware activation and redact initialization errors before ASP.NET Core logs them.
            var error = $"middlewares[{index}].implementation: Middleware initialization failed. Check its constructor dependencies and options.";
            if (!mountPath.HasValue || mountPath == "/") {
                Extensions.UsePrivateMiddleware(app, implementation, error, arguments);
            } else {
                app.Use(next => BuildMountedMiddleware(app, next, error));
            }
        }

        // methods (private)
        private RequestDelegate BuildMountedMiddleware(IApplicationBuilder app, RequestDelegate next, string error) {
            // Activate once and keep the original paths available to the mounted middleware's continuation.
            var pathStateKey = new object();
            var mounted = Extensions.BuildPrivateMiddleware(app, ContinueAsync, implementation, error, arguments);
            return InvokeAsync;

            async Task InvokeAsync(HttpContext context) {
                var request = context.Request;
                if (!request.Path.StartsWithSegments(mountPath, out var matched, out var remaining)) {
                    await next(context);
                    return;
                }

                // Present the matching middleware with its local path and restore the caller's view on exit.
                var original = (request.Path, request.PathBase);
                context.Items[pathStateKey] = original;
                try {
                    request.Path = remaining;
                    request.PathBase = original.PathBase.Add(matched);
                    await mounted(context);
                } finally {
                    (request.Path, request.PathBase) = original;
                    context.Items.Remove(pathStateKey);
                }
            }

            async Task ContinueAsync(HttpContext context) {
                // Downstream mounts match the original request, then the calling middleware resumes in its own path.
                var request = context.Request;
                var local = (request.Path, request.PathBase);
                try {
                    (request.Path, request.PathBase) = ((PathString, PathString))context.Items[pathStateKey]!;
                    await next(context);
                } finally {
                    (request.Path, request.PathBase) = local;
                }
            }
        }

        private static Type ResolveType(string reference, string field) {
            // Use standard assembly-name resolution. Unqualified names belong to XShell's assembly.
            Type? type = null;
            try {
                if (reference.IndexOfAny(['/', '\\', ':']) < 0) {
                    type = Type.GetType(reference, assemblyResolver: null,
                        (assembly, name, ignoreCase) => (assembly ?? typeof(Extensions).Assembly).GetType(name, false, ignoreCase), throwOnError: false);
                }
            } catch (Exception exception) when (exception is ArgumentException or TypeLoadException or IOException or BadImageFormatException or
                NotSupportedException or AmbiguousMatchException) {
                // Loader diagnostics can contain the supplied name or assembly location.
            }
            if (type == null) {
                throw new ServerConfigurationException($"{field}.implementation: Middleware type could not be resolved. Use a full type name for XShell types or an assembly-qualified name.");
            }
            if (!type.IsClass || !type.IsVisible || type.IsAbstract || type.ContainsGenericParameters) {
                throw new ServerConfigurationException($"{field}.implementation: Middleware must be a public, concrete class without open generic parameters.");
            }
            if (typeof(IMiddleware).IsAssignableFrom(type)) {
                throw new ServerConfigurationException($"{field}.implementation: IMiddleware factory activation is unsupported. Use conventional ASP.NET Core middleware.");
            }
            return type;
        }

        private static ParameterInfo[] GetInvocationDependencies(Type type, string field) {
            // Match the native convention for the public entry point and its request parameter.
            var methods = type.GetMethods(BindingFlags.Instance | BindingFlags.Public)
                .Where(method => method.Name is "Invoke" or "InvokeAsync").ToArray();
            if (methods.Length == 1 && !methods[0].IsGenericMethod && typeof(Task).IsAssignableFrom(methods[0].ReturnType)) {
                var parameters = methods[0].GetParameters();
                if (parameters.Length > 0 && parameters[0].ParameterType == typeof(HttpContext) &&
                    !parameters.Skip(1).Any(parameter => parameter.ParameterType.IsByRef)) {
                    return parameters[1..];
                }
            }
            throw new ServerConfigurationException($"{field}.implementation: Expected one public Invoke or InvokeAsync method returning Task and taking HttpContext first.");
        }

        private static object[] BindArguments(Type type, JsonElement options, string field) {
            // Keep explicit constructor arguments unambiguous when ASP.NET Core matches them by assignability.
            var constructors = type.GetConstructors();
            if (constructors.Length != 1) {
                throw new ServerConfigurationException($"{field}.implementation: Expected a single public middleware constructor.");
            }
            var parameters = constructors[0].GetParameters().Select(parameter => parameter.ParameterType).ToArray();
            if (parameters.Count(parameter => parameter == typeof(RequestDelegate)) != 1 ||
                parameters.Count(parameter => parameter.IsAssignableFrom(typeof(RequestDelegate))) != 1) {
                throw new ServerConfigurationException($"{field}.implementation: The constructor must accept one unambiguous RequestDelegate parameter.");
            }

            // Bind the optional nested Options class independently for each declaration.
            var optionsType = type.GetNestedType("Options", BindingFlags.Public | BindingFlags.NonPublic);
            if (optionsType == null) {
                if (options.EnumerateObject().Any()) {
                    throw new ServerConfigurationException($"{field}.options: This middleware does not accept configuration options.");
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
                throw new ServerConfigurationException($"{field}.options: Could not bind middleware options. Check the options class and its configuration.");
            }
        }
    }
}
