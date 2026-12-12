using System.Reflection;
using System.Runtime.ExceptionServices;
using System.Text.Json;
using DProjects.Fs.Http;
using DProjects.XShell.Middlewares;
using DProjects.XShell.Services.Auth;
using DProjects.XShell.Services.Auth.Authorization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace DProjects.XShell.Services {

    internal sealed class MiddlewareRegistration(Type handler, PathString mountPath, object[] arguments, ParameterInfo[] invocationDependencies, string? authorization) {

        internal sealed record Prepared(MiddlewareRegistration[] Registrations, IReadOnlyDictionary<string, JsonElement> ClientConfiguration);

        // consts
        internal const string ClientConfigurationKey = "DProjects.XShell.ClientConfiguration";

        internal string? Authorization => authorization;
        private FilesystemHttpMiddleware.Options? FilesystemOptions => arguments.FirstOrDefault() as FilesystemHttpMiddleware.Options;
        internal string? FilesystemPolicy => FilesystemOptions is { AllowAnonymous: false } options &&
            !string.IsNullOrEmpty(options.AuthorizationPolicy) ? options.AuthorizationPolicy : null;

        // vars
        private static readonly JsonSerializerOptions ClientJsonOptions = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };

        // methods
        internal static Prepared Prepare(ServerConfiguration.Middleware[] declarations) {
            // Resolve and bind every declaration before any middleware can be initialized.
            ValidateMiddlewares(declarations);
            var registrations = new MiddlewareRegistration[declarations.Length];
            var contributions = new Dictionary<string, (JsonElement Value, int Index)>(StringComparer.Ordinal);
            for (var index = 0; index < declarations.Length; index++) {
                var field = $"middlewares[{index}]";
                var declaration = declarations[index];
                var type = ResolveType(declaration.Handler, field);
                var dependencies = GetInvocationDependencies(type, field);
                var mountPath = new PathString(declaration.Path);
                var optionsType = type.GetNestedType("Options", BindingFlags.Public | BindingFlags.NonPublic);
                var arguments = BindArguments(type, optionsType, declaration.Options, field);
                CollectClientConfiguration(type, optionsType, declaration.Path, arguments, index, contributions);
                registrations[index] = new MiddlewareRegistration(type, mountPath, arguments, dependencies, declaration.Authorization);
            }
            return new Prepared(registrations, contributions.ToDictionary(item => item.Key, item => item.Value.Value, StringComparer.Ordinal).AsReadOnly());
        }

        internal bool Matches(PathString path) => !mountPath.HasValue || mountPath == "/" || path.StartsWithSegments(mountPath);

        internal static void ValidatePhysicalMounts(IServiceProvider services, MiddlewareRegistration[] registrations) {
            // Prevent public or differently protected aliases of the same built-in file tree.
            var configuration = services.GetService<ServerConfigurationContext>();
            var hasProtectedMounts = registrations.Any(middleware => middleware.Authorization != null);
            if (!hasProtectedMounts && configuration == null) return;
            var environment = services.GetRequiredService<IHostEnvironment>();
            var baseDirectory = configuration?.DirectoryPath ?? environment.ContentRootPath;
            var roots = new List<(string Directory, string? Policy)>();
            foreach (var registration in registrations) {
                var filesystem = registration.FilesystemOptions;
                if (!hasProtectedMounts && filesystem == null) continue;
                string? directory;
                try {
                    directory = registration.GetPhysicalDirectory(baseDirectory, environment.IsDevelopment());
                    if (directory == null) continue;
                    var physicalPath = ServerConfigurationContext.ResolveLinks(new DirectoryInfo(directory));
                    if (filesystem != null && configuration != null && (ServerConfigurationContext.IsInside(configuration.SelectedPath, directory) ||
                        ServerConfigurationContext.IsInside(configuration.FilePath, physicalPath))) {
                        throw new ServerConfigurationException("A hosted filesystem must not contain the private server configuration file.");
                    }
                    directory = physicalPath;
                } catch (Exception exception) when (exception is IOException or ArgumentException or UnauthorizedAccessException or NotSupportedException) {
                    throw new ServerConfigurationException("Could not validate a middleware resource directory.");
                }
                if (hasProtectedMounts && roots.Any(root => !string.Equals(root.Policy, registration.Authorization, StringComparison.OrdinalIgnoreCase) &&
                    (ServerConfigurationContext.IsInside(directory, root.Directory) || ServerConfigurationContext.IsInside(root.Directory, directory)))) {
                    throw new ServerConfigurationException("Overlapping middleware resource directories must use the same authorization policy.");
                }
                roots.Add((directory, registration.Authorization));
            }
        }

        internal void Register(IApplicationBuilder app, int index, AuthorizationPolicy? policy = null) {
            var field = $"middlewares[{index}]";
            // Detect missing request dependencies before listening without instantiating scoped services.
            if (invocationDependencies.Length > 0) {
                var services = app.ApplicationServices.GetRequiredService<IServiceProviderIsService>();
                foreach (var parameter in invocationDependencies) {
                    var key = parameter.GetCustomAttribute<FromKeyedServicesAttribute>()?.Key;
                    var registered = key == null ? services.IsService(parameter.ParameterType) :
                        app.ApplicationServices.GetService<IServiceProviderIsKeyedService>()?.IsKeyedService(parameter.ParameterType, key) == true;
                    if (!registered) {
                        throw new ServerConfigurationException($"{field}.handler: Register the required Invoke or InvokeAsync dependencies with ASP.NET Core DI.");
                    }
                }
            }

            // Use native middleware activation and redact initialization errors before ASP.NET Core logs them.
            app.Use(next => {
                RequestDelegate Build(RequestDelegate continuation) => !mountPath.HasValue || mountPath == "/"
                    ? BuildPrivateMiddleware(app, continuation, field)
                    : BuildMountedMiddleware(app, continuation, field);
                if (policy == null) return Build(next);

                // Expose the policy's principal to this handler and restore the caller's principal before continuing.
                var userKey = new object();
                var middleware = Build(async context => {
                    var state = MountAuthorization.AuthenticationState.Capture(context);
                    try {
                        ((MountAuthorization.AuthenticationState)context.Items[userKey]!).Restore(context);
                        await next(context);
                    } finally {
                        state.Restore(context);
                    }
                });
                return async context => {
                    if (!Matches(context.Request.Path)) {
                        await next(context);
                        return;
                    }
                    if (!MountAuthorization.TryGetAuthentication(context, this, out var authentication)) return;
                    var original = MountAuthorization.AuthenticationState.Capture(context);
                    context.Items[userKey] = original;
                    try {
                        authentication.Restore(context);
                        await middleware(context);
                    } finally {
                        original.Restore(context);
                        context.Items.Remove(userKey);
                    }
                };
            });
        }

        // methods (private)
        private string? GetPhysicalDirectory(string baseDirectory, bool development) {
            // Use the same directory sources as the built-in middleware constructors.
            var directory = arguments.FirstOrDefault() switch {
                StaticFilesMiddleware.Options options => options.Directory,
                DevelopmentMiddleware.Options options => options.Directory,
                TempMiddleware.Options options => options.Directory,
                XShellWebMiddleware.Options => Path.Combine(XShellWebMiddleware.GetResourcePath(development), "bootstrap"),
                FilesystemHttpMiddleware.Options options when options.FilesystemUrl?.StartsWith("file:", StringComparison.OrdinalIgnoreCase) == true &&
                    Uri.TryCreate(options.FilesystemUrl, UriKind.Absolute, out var uri) && uri.IsFile =>
                    Path.Combine(uri.LocalPath, options.FilesystemPath?.TrimStart('/', '\\') ?? ""),
                _ => null
            };
            if (directory == null) return null;
            return ServerConfigurationContext.ResolvePhysicalDirectory(directory, baseDirectory);
        }

        private static void ValidateMiddlewares(ServerConfiguration.Middleware[] middlewares) {
            // Validate every declaration before running any contribution method.
            if (middlewares == null) throw new ServerConfigurationException("middlewares must be an array.");
            for (var index = 0; index < middlewares.Length; index++) {
                var middleware = middlewares[index];
                if (middleware == null) throw new ServerConfigurationException($"middlewares[{index}] must be an object.");
                if (string.IsNullOrWhiteSpace(middleware.Handler)) {
                    throw new ServerConfigurationException($"middlewares[{index}].handler is required and must be a nonempty string.");
                }
                if (middleware.Path != "/" && (!Extensions.IsRequestBasePath(middleware.Path, true) ||
                    middleware.Path.Split('/').Skip(1).Any(segment => segment is "" or "." or ".."))) {
                    throw new ServerConfigurationException($"middlewares[{index}].path: Expected a valid HTTP mount path.");
                }
                if (middleware.Options.ValueKind != JsonValueKind.Object) {
                    throw new ServerConfigurationException($"middlewares[{index}].options must be a JSON object.");
                }
                if (middleware.Authorization != null && !AuthRegistration.IsName(middleware.Authorization)) {
                    throw new ServerConfigurationException($"middlewares[{index}].authorization: Expected a valid policy name.");
                }
            }
        }

        private static void CollectClientConfiguration(Type type, Type? optionsType, string mountPath, object[] arguments, int index,
            Dictionary<string, (JsonElement Value, int Index)> contributions) {
            // Invoke the public convention once with the same options instance used for activation.
            var field = $"middlewares[{index}].GetClientConfiguration";
            Dictionary<string, object?> values;
            try {
                var methods = type.GetMethods(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static |
                    BindingFlags.Instance | BindingFlags.FlattenHierarchy).Where(method => method.Name == "GetClientConfiguration").ToArray();
                if (methods.Length == 0) return;
                var method = methods[0];
                Type[] expected = optionsType == null ? [typeof(string)] : [typeof(string), optionsType];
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
                if (!IsValidClientConfigurationPath(path)) {
                    throw new ServerConfigurationException($"{field}: Expected a safe dotted path relative to config.xshell. Host metadata is reserved.");
                }
                JsonElement snapshot;
                try {
                    snapshot = JsonSerializer.SerializeToElement(value, ClientJsonOptions);
                } catch (Exception exception) when (exception is not OperationCanceledException) {
                    throw new ServerConfigurationException($"{field}: Value at '{path}' could not be serialized as JSON.");
                }
                if (!IsValidClientConfigurationValue(snapshot)) {
                    throw new ServerConfigurationException($"{field}: Value at '{path}' contains a forbidden object property.");
                }
                if (contributions.TryGetValue(path, out var existing)) {
                    if (JsonElement.DeepEquals(existing.Value, snapshot)) continue;
                    throw new ServerConfigurationException($"{field}: Conflicting contribution at '{path}' from middlewares[{existing.Index}].");
                }
                foreach (var (otherPath, other) in contributions) {
                    if (ClientPathsOverlap(path, otherPath)) {
                        throw new ServerConfigurationException($"{field}: Contribution at '{path}' overlaps '{otherPath}' from middlewares[{other.Index}].");
                    }
                }
                contributions.Add(path, (snapshot, index));
            }
        }

        internal static bool IsValidClientConfigurationPath(string path) =>
            path is not ("app" or "xshell") &&
            !path.StartsWith("app.", StringComparison.Ordinal) && !path.StartsWith("xshell.", StringComparison.Ordinal) &&
            !path.Split('.').Any(part => part.Length == 0 || IsUnsafeClientKey(part));

        internal static bool ClientPathsOverlap(string first, string second) =>
            first.StartsWith(second + ".", StringComparison.Ordinal) || second.StartsWith(first + ".", StringComparison.Ordinal);

        internal static bool IsValidClientConfigurationValue(JsonElement value) => value.ValueKind switch {
            JsonValueKind.Object => value.EnumerateObject().All(property =>
                !IsUnsafeClientKey(property.Name) && IsValidClientConfigurationValue(property.Value)),
            JsonValueKind.Array => value.EnumerateArray().All(IsValidClientConfigurationValue),
            JsonValueKind.Undefined => false,
            _ => true
        };

        private static bool IsUnsafeClientKey(string key) => key is "__proto__" or "prototype" or "constructor";

        private RequestDelegate BuildPrivateMiddleware(IApplicationBuilder app, RequestDelegate next, string field) {
            // Keep native activation and report only sanitized startup errors.
            try {
                var branch = app.New();
                branch.UseMiddleware(handler, arguments);
                branch.Run(next);
                return branch.Build();
            } catch (Exception exception) when (exception is not OperationCanceledException) {
                var failure = exception is TargetInvocationException { InnerException: { } inner } ? inner : exception;
                if (failure is OperationCanceledException) ExceptionDispatchInfo.Throw(failure);
                throw new ServerConfigurationException(failure is ServerConfigurationException configurationError
                    ? $"{field}: {configurationError.Message}"
                    : $"{field}.handler: Middleware initialization failed. Check its constructor dependencies and options.");
            }
        }

        private RequestDelegate BuildMountedMiddleware(IApplicationBuilder app, RequestDelegate next, string field) {
            // Activate once and keep the original paths available to the mounted middleware's continuation.
            var pathStateKey = new object();
            var mounted = BuildPrivateMiddleware(app, ContinueAsync, field);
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
                throw new ServerConfigurationException($"{field}.handler: Middleware type could not be resolved. Use a full type name for XShell types or an assembly-qualified name.");
            }
            if (!type.IsClass || !type.IsVisible || type.IsAbstract || type.ContainsGenericParameters) {
                throw new ServerConfigurationException($"{field}.handler: Middleware must be a public, concrete class without open generic parameters.");
            }
            if (typeof(IMiddleware).IsAssignableFrom(type)) {
                throw new ServerConfigurationException($"{field}.handler: IMiddleware factory activation is unsupported. Use conventional ASP.NET Core middleware.");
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
            throw new ServerConfigurationException($"{field}.handler: Expected one public Invoke or InvokeAsync method returning Task and taking HttpContext first.");
        }

        private static object[] BindArguments(Type type, Type? optionsType, JsonElement options, string field) {
            // Keep explicit constructor arguments unambiguous when ASP.NET Core matches them by assignability.
            var constructors = type.GetConstructors();
            if (constructors.Length != 1) {
                throw new ServerConfigurationException($"{field}.handler: Expected a single public middleware constructor.");
            }
            var parameters = constructors[0].GetParameters().Select(parameter => parameter.ParameterType).ToArray();
            if (parameters.Count(parameter => parameter == typeof(RequestDelegate)) != 1 ||
                parameters.Count(parameter => parameter.IsAssignableFrom(typeof(RequestDelegate))) != 1) {
                throw new ServerConfigurationException($"{field}.handler: The constructor must accept one unambiguous RequestDelegate parameter.");
            }

            // Bind the optional nested Options class independently for each declaration.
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
