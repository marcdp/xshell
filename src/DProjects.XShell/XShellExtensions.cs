using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using DProjects.XShell.Configuration;
using DProjects.XShell.Endpoints;
using DProjects.XShell.Services;
using DProjects.XShell.Services.Auth;
using DProjects.XShell.Services.Auth.Authorization;
using Microsoft.AspNetCore.Authorization;

namespace DProjects.XShell {

    // Provides host setup entry points for registering XShell services and installing its request pipeline.
    public static class XShellExtensions {

        // inner classes
        private sealed record HostingSettings(MiddlewareRegistration[] Middlewares, EndpointRegistration[] Endpoints,
            string[] SchemeNames, string[] PolicyNames, bool HasCors);

        // methods
        public static void AddXShell(this WebApplicationBuilder builder, ServerConfiguration config) {
            // Bind declarations once and make the immutable contributions available to handlers through DI.
            ArgumentNullException.ThrowIfNull(builder);
            ArgumentNullException.ThrowIfNull(config);
            ArgumentNullException.ThrowIfNull(config.Server);
            var contributions = new Dictionary<string, (JsonElement Value, string Source)>(StringComparer.Ordinal);
            var middleware = MiddlewareRegistration.Prepare(config.Middlewares, contributions);
            var endpoints = EndpointRegistration.Prepare(config.Endpoints, contributions);
            AuthRegistration.Add(builder, config);
            foreach (var endpoint in endpoints) endpoint.Add(builder.Services);
            builder.Services.AddSingleton(new HostingSettings(middleware, endpoints, config.Auth.Authentication.Schemes.Keys.ToArray(),
                config.Auth.Authorization.Policies.Keys.ToArray(), config.Cors != null));
            builder.Services.AddKeyedSingleton(ClientConfiguration.Key, ClientConfiguration.Snapshot(contributions));
        }
        public static void UseXShell(this WebApplication app) {
            // Register handlers in declaration order. WebApplication owns endpoint routing.
            ArgumentNullException.ThrowIfNull(app);
            var settings = app.Services.GetRequiredService<HostingSettings>();
            var policies = AuthRegistration.Use(app, settings.Middlewares, settings.Endpoints, settings.SchemeNames, settings.PolicyNames, settings.HasCors);
            PhysicalMountValidation.Validate(app.Services, settings.Middlewares, settings.Endpoints);
            if (settings.Endpoints.Any(endpoint => endpoint.Authorization != null)) EndpointRegistration.PreventCaching(app);
            MountAuthorization.Use(app, settings.Middlewares, policies.Middleware, settings.Endpoints, policies.Named);
            var pipeline = (IApplicationBuilder)app;
            if (app.Services.GetService<IAuthorizationPolicyProvider>() != null && !pipeline.Properties.ContainsKey("__AuthorizationMiddlewareSet")) {
                app.UseAuthorization();
            }
            foreach (var endpoint in settings.Endpoints) endpoint.Map(app);
            if (settings.Endpoints.Any(endpoint => endpoint.HasOpenApi)) {
                // Validate the completed routes at pipeline build.
                app.Use(next => {
                    EndpointOpenApi.ValidateRoutes(app);
                    return next;
                });
                // Give selected service documents precedence over configured middleware after security processing.
                app.UseWhen(context => !EndpointOpenApi.IsDocument(context), RegisterMiddlewares);
            } else {
                RegisterMiddlewares(app);
            }

            void RegisterMiddlewares(IApplicationBuilder branch) {
                // Install the configured middleware and map its request pipeline.
                for (var index = 0; index < settings.Middlewares.Length; index++) {
                    settings.Middlewares[index].Register(branch, index, policies.Middleware[index]);
                }
            }
        }
    }
}
