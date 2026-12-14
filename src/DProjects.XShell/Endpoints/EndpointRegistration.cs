using System.Reflection;
using System.Runtime.ExceptionServices;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Endpoints {

    // Prepares configured endpoints for dependency injection and maps their native route groups.
    internal sealed class EndpointRegistration(string field, string path, Type handler, object[] arguments, string? authorization, EndpointOpenApi? openApi) {

        // inner classes
        private sealed class ProtectedEndpoint;

        // props
        internal string? Authorization => authorization;
        internal object? Options => arguments.FirstOrDefault();
        internal bool HasOpenApi => openApi != null;
        internal bool RequiresTrustedRequestScheme => handler.IsDefined(typeof(RequiresTrustedRequestSchemeAttribute), inherit: false);

        // methods
        internal static EndpointRegistration[] Prepare(ServerConfiguration.Endpoint[] declarations,
            XShellConfigurationContributions contributions) {
            // Validate mounts as literal paths before collecting configuration contributions.
            if (declarations == null) throw new ServerConfigurationException("endpoints must be an array.");
            for (var index = 0; index < declarations.Length; index++) {
                var field = $"endpoints[{index}]";
                var declaration = declarations[index] ?? throw new ServerConfigurationException($"{field} must be an object.");
                ConfiguredType.ValidateHandlerDeclaration(declaration.Handler, declaration.Path, declaration.Options, declaration.Authorization, field, routeGroup: true);
            }

            // Resolve and bind each declaration independently, using the middleware options convention.
            var registrations = new EndpointRegistration[declarations.Length];
            for (var index = 0; index < declarations.Length; index++) {
                var field = $"endpoints[{index}]";
                var declaration = declarations[index];
                var type = ConfiguredType.Resolve(declaration.Handler) ??
                    throw new ServerConfigurationException($"{field}.handler: Endpoint type could not be resolved. Use a full type name for XShell types or an assembly-qualified name.");
                var constructors = type.GetConstructors();
                if (!type.IsClass || !type.IsVisible || type.IsAbstract || type.ContainsGenericParameters ||
                    !typeof(IEndpoint).IsAssignableFrom(type) || constructors.Length != 1) {
                    throw new ServerConfigurationException($"{field}.handler: Expected a public, concrete IEndpoint with a single public constructor.");
                }
                var optionsType = type.GetNestedType("Options", BindingFlags.Public | BindingFlags.NonPublic);
                var parameters = constructors[0].GetParameters().Select(parameter => parameter.ParameterType).ToArray();
                var arguments = ConfiguredType.BindHandlerOptions(optionsType, parameters, declaration.Options, field, "endpoint");
                contributions.Collect(type, optionsType, declaration.Path, arguments, field);
                var mount = declaration.Path == "/" ? "" : declaration.Path;
                var document = declaration.OpenApi ? new EndpointOpenApi(index, mount, type) : null;
                registrations[index] = new EndpointRegistration(field, mount, type, arguments, declaration.Authorization, document);
            }
            return registrations;
        }
        internal void Add(IServiceCollection services) {
            // Key the singleton by declaration and let the host dispose every activated endpoint.
            services.AddKeyedSingleton<IEndpoint>(this, (provider, _) => (IEndpoint)ActivatorUtilities.CreateInstance(provider, handler, arguments));
            openApi?.Add(services);
        }
        internal void Map(WebApplication app) {
            // Give the handler a native group with its own mount and policy metadata.
            try {
                var endpoint = app.Services.GetRequiredKeyedService<IEndpoint>(this);
                var group = app.MapGroup(path);
                if (authorization != null) group.RequireAuthorization(authorization).WithMetadata(new ProtectedEndpoint());
                if (openApi != null) group.WithMetadata(openApi);
                endpoint.Map(group);
                openApi?.Map(group);
            } catch (Exception exception) when (exception is not OperationCanceledException) {
                var failure = exception is TargetInvocationException { InnerException: { } inner } ? inner : exception;
                if (failure is OperationCanceledException) ExceptionDispatchInfo.Throw(failure);
                throw new ServerConfigurationException(failure is ServerConfigurationException configurationError
                    ? $"{field}: {configurationError.Message}"
                    : $"{field}.handler: Endpoint initialization failed. Check its constructor dependencies, options and routes.");
            }
        }
        internal static void PreventCaching(WebApplication app) {
            // Preserve the cache policy for protected responses, including challenges and forbids.
            app.Use((HttpContext context, RequestDelegate next) => {
                if (context.GetEndpoint()?.Metadata.GetMetadata<ProtectedEndpoint>() != null) {
                    context.Response.OnStarting(() => {
                        // Enforce the protected route policy without discarding stricter directives set by the host.
                        var headers = context.Response.GetTypedHeaders();
                        if (headers.CacheControl is not { } cache) {
                            context.Response.Headers.CacheControl = "private, no-store";
                        } else if (cache.Public || !cache.Private || !cache.NoStore) {
                            cache.Public = false;
                            cache.Private = true;
                            cache.NoStore = true;
                            headers.CacheControl = cache;
                        }
                        return Task.CompletedTask;
                    });
                }
                return next(context);
            });
        }
    }
}
