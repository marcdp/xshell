using System.Reflection;
using System.Runtime.ExceptionServices;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using DProjects.XShell.Services;

namespace DProjects.XShell {

    public static class Extensions {

        // configuration
        public class Configuration {
            public ServerConfig Server { get; init; } = new();
            public MiddlewareConfig[] Middlewares { get; init; } = [];
        }
        public class ServerConfig {
            public string? Environment { get; init; }
        }
        public class MiddlewareConfig {
            private static readonly JsonElement EmptyOptions = JsonSerializer.SerializeToElement(new { });

            public string Handler { get; init; } = "";
            public string Path { get; init; } = "";
            public JsonElement Options { get; init; } = EmptyOptions;
        }

        // methods
        public static void AddXShell(this WebApplicationBuilder builder, Configuration config) {
            // Bind declarations once and make the immutable contributions available to handlers through DI.
            ArgumentNullException.ThrowIfNull(builder);
            ArgumentNullException.ThrowIfNull(config);
            ArgumentNullException.ThrowIfNull(config.Server);
            var prepared = MiddlewareRegistration.Prepare(config.Middlewares);
            builder.Services.AddSingleton(prepared);
            builder.Services.AddSingleton(prepared.ClientConfiguration);
        }
        public static void UseXShell(this WebApplication app) {
            // Register handlers in declaration order. WebApplication owns endpoint routing.
            ArgumentNullException.ThrowIfNull(app);
            var prepared = app.Services.GetRequiredService<MiddlewareRegistration.Prepared>();
            for (var index = 0; index < prepared.Registrations.Length; index++) {
                prepared.Registrations[index].Register(app, index);
            }
        }

        // private methods
        internal static void UsePrivateMiddleware(IApplicationBuilder app, Type handler, string error, params object[] arguments) =>
            app.Use(next => BuildPrivateMiddleware(app, next, handler, error, arguments));

        internal static RequestDelegate BuildPrivateMiddleware(IApplicationBuilder app, RequestDelegate next, Type handler, string error, object[] arguments) {
            // Sanitize initialization failures before ASP.NET logs them. Provider errors can contain credentials.
            try {
                var branch = app.New();
                branch.UseMiddleware(handler, arguments);
                branch.Run(next);
                return branch.Build();
            } catch (TargetInvocationException exception) when (exception.InnerException is ServerConfigurationException configurationError) {
                ExceptionDispatchInfo.Throw(configurationError);
                throw;
            } catch (Exception exception) when (exception is not (OperationCanceledException or ServerConfigurationException)) {
                throw new ServerConfigurationException(error);
            }
        }
        internal static bool IsRequestBasePath(string? path, bool allowEmpty, bool allowTrailingSlash = false) {
            if (path == "" && allowEmpty) return true;
            return !string.IsNullOrEmpty(path) && path.StartsWith('/') && !path.StartsWith("//", StringComparison.Ordinal) && (allowTrailingSlash || !path.EndsWith('/')) &&
                path.IndexOfAny(['?', '#', '\\']) < 0 && !path.Any(char.IsWhiteSpace);
        }

    }
}
