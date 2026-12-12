using System.Reflection;
using System.Runtime.ExceptionServices;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services;
using DProjects.XShell.Services.Auth;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Endpoints {

    internal sealed class EndpointRegistration(string field, string path, Type handler, object[] arguments, string? authorization, EndpointOpenApi? openApi) {

        private sealed class ProtectedEndpoint;

        internal string? Authorization => authorization;
        internal object? Options => arguments.FirstOrDefault();
        internal bool HasOpenApi => openApi != null;

        // methods
        internal static EndpointRegistration[] Prepare(ServerConfiguration.Endpoint[] declarations,
            Dictionary<string, (JsonElement Value, string Source)> contributions) {
            // Validate mounts as literal paths before collecting client contributions.
            if (declarations == null) throw new ServerConfigurationException("endpoints must be an array.");
            for (var index = 0; index < declarations.Length; index++) {
                var field = $"endpoints[{index}]";
                var declaration = declarations[index] ?? throw new ServerConfigurationException($"{field} must be an object.");
                if (string.IsNullOrWhiteSpace(declaration.Handler)) throw new ServerConfigurationException($"{field}.handler is required and must be a nonempty string.");
                if (!RequestPaths.IsMountPath(declaration.Path) || declaration.Path.IndexOfAny(['{', '}']) >= 0) {
                    throw new ServerConfigurationException($"{field}.path: Expected a valid literal HTTP mount path.");
                }
                if (declaration.Options.ValueKind != JsonValueKind.Object) throw new ServerConfigurationException($"{field}.options must be a JSON object.");
                if (declaration.Authorization != null && !AuthRegistration.IsName(declaration.Authorization)) {
                    throw new ServerConfigurationException($"{field}.authorization: Expected a valid policy name.");
                }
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
                ClientConfiguration.Collect(type, optionsType, declaration.Path, arguments, field, contributions);
                var mount = declaration.Path == "/" ? "" : declaration.Path;
                var document = declaration.OpenApi ? new EndpointOpenApi(index, mount, type.Name) : null;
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
                if (openApi != null) {
                    endpoint.Map(group.MapGroup("").WithMetadata(openApi));
                    openApi.Map(group);
                } else {
                    endpoint.Map(group);
                }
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
                        context.Response.Headers.CacheControl = "private, no-store";
                        return Task.CompletedTask;
                    });
                }
                return next(context);
            });
        }
    }
}
