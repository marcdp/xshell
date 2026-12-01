using System.Reflection;
using System.Runtime.ExceptionServices;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Services {

    internal sealed class MiddlewareRegistration(Type implementation, PathString mountPath, object[] arguments, ParameterInfo[] invocationDependencies) {

        internal sealed record Prepared(MiddlewareRegistration[] Registrations, IReadOnlyDictionary<string, JsonElement> ClientConfiguration);

        // vars
        private static readonly JsonSerializerOptions ClientJsonOptions = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };

        // methods
        internal static Prepared Prepare(Extensions.MiddlewareConfig[] declarations) {
            // Resolve and bind every declaration before any middleware can be initialized.
            ServerConfigurationLoader.ValidateMiddlewares(declarations);
            var registrations = new MiddlewareRegistration[declarations.Length];
            var contributions = new Dictionary<string, (JsonElement Value, int Index)>(StringComparer.Ordinal);
            for (var index = 0; index < declarations.Length; index++) {
                var field = $"middlewares[{index}]";
                var declaration = declarations[index];
                var type = ResolveType(declaration.Implementation, field);
                var dependencies = GetInvocationDependencies(type, field);
                var mountPath = new PathString(declaration.Path);
                var arguments = BindArguments(type, declaration.Options, field, out var bindMountPath);
                CollectClientConfiguration(type, declaration.Path, arguments, index, contributions);
                registrations[index] = new MiddlewareRegistration(type, mountPath, bindMountPath ? [.. arguments, mountPath] : arguments, dependencies);
            }
            return new Prepared(registrations, contributions.ToDictionary(item => item.Key, item => item.Value.Value, StringComparer.Ordinal).AsReadOnly());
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
        private static void CollectClientConfiguration(Type type, string mountPath, object[] arguments, int index,
            Dictionary<string, (JsonElement Value, int Index)> contributions) {
            // Invoke the public convention once with the same options instance used for activation.
            var field = $"middlewares[{index}].GetClientConfiguration";
            Dictionary<string, object?> values;
            try {
                var methods = type.GetMethods(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static |
                    BindingFlags.Instance | BindingFlags.FlattenHierarchy).Where(method => method.Name == "GetClientConfiguration").ToArray();
                if (methods.Length == 0) return;
                var method = methods[0];
                Type[] expected = arguments.Length == 0 ? [typeof(string)] : [typeof(string), type.GetNestedType("Options")!];
                if (methods.Length != 1 || !method.IsPublic || !method.IsStatic || method.IsGenericMethod ||
                    method.ReturnType != typeof(Dictionary<string, object?>) ||
                    !method.GetParameters().Select(parameter => parameter.ParameterType).SequenceEqual(expected)) {
                    throw new ServerConfigurationException($"{field}: Expected one public static method returning Dictionary<string, object?> and taking the mount path and, when applicable, the nested Options type.");
                }
                values = (Dictionary<string, object?>?)method.Invoke(null, [mountPath, .. arguments]) ??
                    throw new ServerConfigurationException($"{field}: Expected a non-null configuration dictionary.");
            } catch (TargetInvocationException exception) when (exception.InnerException is OperationCanceledException cancellation) {
                ExceptionDispatchInfo.Capture(cancellation).Throw();
                throw;
            } catch (Exception exception) when (exception is not (ServerConfigurationException or OperationCanceledException)) {
                throw new ServerConfigurationException($"{field}: Could not collect client configuration. Check the contribution method.");
            }

            // Snapshot only explicitly returned data and compose it before considering application overrides.
            foreach (var (path, value) in values) {
                if (path is "app" or "xshell" || !ServerConfigurationLoader.IsClientOverridePath(path)) {
                    throw new ServerConfigurationException($"{field}: Expected a safe dotted path relative to config.xshell. Host metadata is reserved.");
                }
                JsonElement snapshot;
                try {
                    snapshot = JsonSerializer.SerializeToElement(value, ClientJsonOptions);
                } catch (Exception exception) when (exception is not OperationCanceledException) {
                    throw new ServerConfigurationException($"{field}: Value at '{path}' could not be serialized as JSON.");
                }
                if (HasUnsafeProperties(snapshot)) {
                    throw new ServerConfigurationException($"{field}: Value at '{path}' contains a forbidden object property.");
                }
                if (contributions.TryGetValue(path, out var existing)) {
                    if (JsonElement.DeepEquals(existing.Value, snapshot)) continue;
                    throw new ServerConfigurationException($"{field}: Conflicting contribution at '{path}' from middlewares[{existing.Index}].");
                }
                foreach (var (otherPath, other) in contributions) {
                    if (path.StartsWith(otherPath + ".", StringComparison.Ordinal) || otherPath.StartsWith(path + ".", StringComparison.Ordinal)) {
                        throw new ServerConfigurationException($"{field}: Contribution at '{path}' overlaps '{otherPath}' from middlewares[{other.Index}].");
                    }
                }
                contributions.Add(path, (snapshot, index));
            }
        }

        private static bool HasUnsafeProperties(JsonElement value) => value.ValueKind switch {
            JsonValueKind.Object => value.EnumerateObject().Any(property =>
                ServerConfigurationLoader.IsUnsafeClientKey(property.Name) || HasUnsafeProperties(property.Value)),
            JsonValueKind.Array => value.EnumerateArray().Any(HasUnsafeProperties),
            _ => false
        };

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

        private static object[] BindArguments(Type type, JsonElement options, string field, out bool bindMountPath) {
            // Keep explicit constructor arguments unambiguous when ASP.NET Core matches them by assignability.
            var constructors = type.GetConstructors();
            if (constructors.Length != 1) {
                throw new ServerConfigurationException($"{field}.implementation: Expected a single public middleware constructor.");
            }
            var constructorParameters = constructors[0].GetParameters();
            var parameters = constructorParameters.Select(parameter => parameter.ParameterType).ToArray();
            if (parameters.Count(parameter => parameter == typeof(RequestDelegate)) != 1 ||
                parameters.Count(parameter => parameter.IsAssignableFrom(typeof(RequestDelegate))) != 1) {
                throw new ServerConfigurationException($"{field}.implementation: The constructor must accept one unambiguous RequestDelegate parameter.");
            }

            // A PathString mountPath constructor parameter can opt into the declared HTTP mount.
            bindMountPath = constructorParameters.Any(parameter => parameter.Name == "mountPath" && parameter.ParameterType == typeof(PathString));
            if (bindMountPath && parameters.Count(parameter => parameter.IsAssignableFrom(typeof(PathString))) != 1) {
                throw new ServerConfigurationException($"{field}.implementation: The mountPath constructor parameter must be unambiguous.");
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
