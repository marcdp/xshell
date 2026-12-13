using System.Reflection;
using System.Runtime.ExceptionServices;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Authorization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Services {

    // Validates configured middleware and installs each handler in its declared mount context.
    internal sealed class MiddlewareRegistration(Type handler, PathString mountPath, object[] arguments, ParameterInfo[] invocationDependencies, string? authorization) {

        // inner classes
        internal sealed record Prepared(MiddlewareRegistration[] Registrations, IReadOnlyDictionary<string, JsonElement> XShellConfiguration);

        // props
        internal string? Authorization => authorization;
        internal object? Options => arguments.FirstOrDefault();

        // methods
        internal static Prepared Prepare(ServerConfiguration.Middleware[] declarations) {
            // Validate middleware declarations and prepare their private options for activation.
            var contributions = new XShellConfigurationContributions();
            return new Prepared(Prepare(declarations, contributions), contributions.Snapshot());
        }
        internal static MiddlewareRegistration[] Prepare(ServerConfiguration.Middleware[] declarations,
            XShellConfigurationContributions contributions) {
            // Resolve and bind every declaration before any middleware can be initialized.
            ValidateMiddlewares(declarations);
            var registrations = new MiddlewareRegistration[declarations.Length];
            for (var index = 0; index < declarations.Length; index++) {
                var field = $"middlewares[{index}]";
                var declaration = declarations[index];
                var type = ResolveType(declaration.Handler, field);
                var dependencies = GetInvocationDependencies(type, field);
                var mountPath = new PathString(declaration.Path);
                var optionsType = type.GetNestedType("Options", BindingFlags.Public | BindingFlags.NonPublic);
                var arguments = BindArguments(type, optionsType, declaration.Options, field);
                contributions.Collect(type, optionsType, declaration.Path, arguments, field);
                registrations[index] = new MiddlewareRegistration(type, mountPath, arguments, dependencies, declaration.Authorization);
            }
            return registrations;
        }
        internal bool Matches(PathString path) {
            // Check whether the middleware's mount contains the request path.
            return !mountPath.HasValue || mountPath == "/" || path.StartsWithSegments(mountPath);
        }
        internal void Register(IApplicationBuilder app, int index, AuthorizationPolicy? policy = null) {
            // Compose configured middleware with the application pipeline in declaration order.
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
                RequestDelegate Build(RequestDelegate continuation) {
                    // Choose private or mounted activation according to the configured path.
                    return !mountPath.HasValue || mountPath == "/"
                        ? BuildPrivateMiddleware(app, continuation, field)
                        : BuildMountedMiddleware(app, continuation, field);
                }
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

        // methods private
        private static void ValidateMiddlewares(ServerConfiguration.Middleware[] middlewares) {
            // Validate every declaration before running any contribution method.
            if (middlewares == null) throw new ServerConfigurationException("middlewares must be an array.");
            for (var index = 0; index < middlewares.Length; index++) {
                var field = $"middlewares[{index}]";
                var middleware = middlewares[index] ?? throw new ServerConfigurationException($"{field} must be an object.");
                ConfiguredType.ValidateHandlerDeclaration(middleware.Handler, middleware.Path, middleware.Options, middleware.Authorization, field);
            }
        }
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
                // Run the mounted middleware with its public path and authentication context.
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
            // Apply middleware-specific activation constraints after resolving the shared class reference.
            var type = ConfiguredType.Resolve(reference);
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
            if (type == typeof(Middlewares.AppMiddleware) && options.EnumerateObject().Any(property =>
                property.Name.Equals("client", StringComparison.OrdinalIgnoreCase))) {
                throw new ServerConfigurationException($"{field}.options.client has been removed. Use options.xshell with nested configuration objects.");
            }
            if (type == typeof(Middlewares.AppMiddleware) && options.EnumerateObject().Any(property =>
                property.Name.Equals("module", StringComparison.OrdinalIgnoreCase))) {
                throw new ServerConfigurationException($"{field}.options.module has been renamed. Use options.root for the root module reference.");
            }
            var parameters = constructors[0].GetParameters().Select(parameter => parameter.ParameterType).ToArray();
            if (parameters.Count(parameter => parameter == typeof(RequestDelegate)) != 1 ||
                parameters.Count(parameter => parameter.IsAssignableFrom(typeof(RequestDelegate))) != 1) {
                throw new ServerConfigurationException($"{field}.handler: The constructor must accept one unambiguous RequestDelegate parameter.");
            }

            return ConfiguredType.BindHandlerOptions(optionsType, parameters, options, field, "middleware");
        }
    }
}
