using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using DProjects.XShell.Services;

namespace DProjects.XShell {

    public static class Extensions {

        // methods
        public static void AddXShell(this WebApplicationBuilder builder, ServerConfiguration config) {
            // Bind declarations once and make the immutable contributions available to handlers through DI.
            ArgumentNullException.ThrowIfNull(builder);
            ArgumentNullException.ThrowIfNull(config);
            ArgumentNullException.ThrowIfNull(config.Server);
            var prepared = MiddlewareRegistration.Prepare(config.Middlewares);
            builder.Services.AddSingleton(prepared);
            builder.Services.AddKeyedSingleton(MiddlewareRegistration.ClientConfigurationKey, prepared.ClientConfiguration);
        }
        public static void UseXShell(this WebApplication app) {
            // Register handlers in declaration order. WebApplication owns endpoint routing.
            ArgumentNullException.ThrowIfNull(app);
            var prepared = app.Services.GetRequiredService<MiddlewareRegistration.Prepared>();
            for (var index = 0; index < prepared.Registrations.Length; index++) {
                prepared.Registrations[index].Register(app, index);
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
