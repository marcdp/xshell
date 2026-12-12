using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using DProjects.XShell.Services;
using DProjects.XShell.Services.Auth;
using DProjects.XShell.Services.Auth.Authorization;
using Microsoft.AspNetCore.Authorization;

namespace DProjects.XShell {

    public static class Extensions {

        private sealed record SecuritySettings(string[] SchemeNames, string[] PolicyNames, bool HasCors);

        // methods
        public static void AddXShell(this WebApplicationBuilder builder, ServerConfiguration config) {
            // Bind declarations once and make the immutable contributions available to handlers through DI.
            ArgumentNullException.ThrowIfNull(builder);
            ArgumentNullException.ThrowIfNull(config);
            ArgumentNullException.ThrowIfNull(config.Server);
            var prepared = MiddlewareRegistration.Prepare(config.Middlewares);
            AuthRegistration.Add(builder, config);
            builder.Services.AddSingleton(prepared);
            builder.Services.AddSingleton(new SecuritySettings(config.Auth.Authentication.Schemes.Keys.ToArray(),
                config.Auth.Authorization.Policies.Keys.ToArray(), config.Cors != null));
            builder.Services.AddKeyedSingleton(MiddlewareRegistration.ClientConfigurationKey, prepared.ClientConfiguration);
        }
        public static void UseXShell(this WebApplication app) {
            // Register handlers in declaration order. WebApplication owns endpoint routing.
            ArgumentNullException.ThrowIfNull(app);
            var prepared = app.Services.GetRequiredService<MiddlewareRegistration.Prepared>();
            var settings = app.Services.GetRequiredService<SecuritySettings>();
            var policies = AuthRegistration.Use(app, prepared.Registrations, settings.SchemeNames, settings.PolicyNames, settings.HasCors);
            MiddlewareRegistration.ValidatePhysicalMounts(app.Services, prepared.Registrations);
            MountAuthorization.Use(app, prepared.Registrations, policies);
            var pipeline = (IApplicationBuilder)app;
            if (app.Services.GetService<IAuthorizationPolicyProvider>() != null && !pipeline.Properties.ContainsKey("__AuthorizationMiddlewareSet")) {
                app.UseAuthorization();
            }
            for (var index = 0; index < prepared.Registrations.Length; index++) {
                prepared.Registrations[index].Register(app, index, policies[index]);
            }
        }

        // methods (internal)
        internal static bool IsRequestBasePath(string? path, bool allowEmpty, bool allowTrailingSlash = false) {
            if (path == "" && allowEmpty) return true;
            return !string.IsNullOrEmpty(path) && path.StartsWith('/') && !path.StartsWith("//", StringComparison.Ordinal) && (allowTrailingSlash || !path.EndsWith('/')) &&
                path.IndexOfAny(['?', '#', '\\']) < 0 && !path.Any(char.IsWhiteSpace);
        }

    }
}
