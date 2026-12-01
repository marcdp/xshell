
using System.Reflection;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.AspNetCore.Http;
using DProjects.Utils;
using DProjects.Fs.Http;
using DProjects.XShell.Services;

namespace DProjects.XShell {

    public static class Extensions {

        internal const string ResourceName = "DProjects.XShell";

        // inner class
        public class Configuration {
            public AppConfig App { get; init; } = new AppConfig();
            public TempConfig Temp { get; init; } = new TempConfig();            
            public ServerConfig Server { get; init; } = new ServerConfig();
            public SharesConfig Shares { get; init; } = new SharesConfig();
            public MiddlewareConfig[] Middlewares { get; init; } = [];
            public Dictionary<string, string> Overrides { get; init; } = new();
        }
        public class AppConfig {
            public string BasePath { get; init; } = "";
            public string Module { get; init; } = "";
            public string Description { get; init; } = "";
            public Dictionary<string, string> Params { get; init; } = new();
            public string[] Sources { get; init; } = new string[] { };            
        }
        public class TempConfig {
            public string Path { get; init; } = "";
            public string BasePath { get; init; } = "/temp";
            public TimeSpan ExpirationTime { get; init; } = TimeSpan.FromHours(1);
            public long FileSizeLimit { get; init; } = 100 * 1024 * 1024; // 100 MB
        }
        public class ServerConfig {
            public string? Environment { get; init; } = null;
            public string ContentSecurityPolicy { get; init; } = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-src 'self' blob:";
            public string[] UnhandledPrefixes { get; init; } = new string[] { "/_", "/api", "/temp", "/shares" };
        }
        public class SharesConfig {
            public string BasePath { get; init; } = "/shares";
            public FilesystemHttpMiddleware.Options[] Shares { get; init; }  = Array.Empty<FilesystemHttpMiddleware.Options>();  
        }
        public class MiddlewareConfig {
            private static readonly JsonElement EmptyOptions = JsonSerializer.SerializeToElement(new { });

            public string Implementation { get; init; } = "";
            public JsonElement Options { get; init; } = EmptyOptions;
        }


        // methods
        public static void UseXShell(this WebApplication app, Configuration config) => UseXShell(app, config, null);

        internal static void UseXShell(this WebApplication app, Configuration config, MiddlewareRegistration[]? middlewares) {

            // validate static host configuration before resolving resources or registering middleware
            ArgumentNullException.ThrowIfNull(app);
            ArgumentNullException.ThrowIfNull(config);
            ValidateConfiguration(config);
            // Add configured middleware before the resource routes and SPA fallback.
            var configured = middlewares ?? MiddlewareRegistration.Prepare(config.Middlewares);
            for (var index = 0; index < configured.Length; index++) {
                configured[index].Register(app, index);
            }

            // config webapplication
            var environment = (string.IsNullOrEmpty(config.Server.Environment) ? app.Environment.EnvironmentName : config.Server.Environment);
            var isDevelopment = environment.Equals("Development", StringComparison.OrdinalIgnoreCase);
            string resourceBasePath = config.App.BasePath + "/_resources/" + ResourceName;
            string resourcePath = GetResourcePath(isDevelopment);
            if (!Directory.Exists(resourcePath)) throw new DirectoryNotFoundException($"XShell resources directory not found: {resourcePath}");

            // /_resources
            app.UseMiddleware<Middlewares.ResourcesMiddleware>(resourcePath, resourceBasePath, isDevelopment);

            // /_temp
            UsePrivateMiddleware<Middlewares.TempMiddleware>(app, config.Temp, "Could not initialize temp.path. Check that the directory is writable.");

            // /_shares
            for (var index = 0; index < config.Shares.Shares.Length; index++) {
                UsePrivateMiddleware<FilesystemHttpMiddleware>(app, config.Shares.Shares[index],
                    $"Could not initialize shares.shares[{index}]. Check its filesystem URL, credentials and accessibility.");
            }

            // redirect canonical base URL
            app.Use(async (context, next) => {
                if (context.Request.Path == config.App.BasePath) {
                    context.Response.Redirect(config.App.BasePath + "/");
                    return;
                } else if (config.App.BasePath.Length > 0 && !context.Request.Path.StartsWithSegments(config.App.BasePath)) {
                    if (config.App.BasePath.Length > 0 && context.Request.Path.StartsWithSegments(config.App.BasePath)) {
                    } else {
                        context.Response.Redirect(config.App.BasePath + "/");
                        return;

                    }
                }
                await next();
            });

            // select registered endpoints
            app.UseRouting();

            // bootstrap files /
            var bootstrapPath = System.IO.Path.Combine(resourcePath, "bootstrap");
            var bootstrapFiles = (new Services.BootstrapFilesBuilder()).Build(config, environment, bootstrapPath);

            // SPA fallback
            app.Use(async (context, next) => {
                if (!HttpMethods.IsGet(context.Request.Method) && !HttpMethods.IsHead(context.Request.Method)) {
                    await next();
                    return;
                }

                // bootstrap files
                foreach (var aa in bootstrapFiles.Keys) {
                    if (context.Request.Path == config.App.BasePath + aa) {
                        var content = bootstrapFiles[aa];
                        // Keep Development scripts current with the manifests read during the same startup.
                        if (isDevelopment && aa.EndsWith(".js", StringComparison.OrdinalIgnoreCase)) {
                            content = await File.ReadAllTextAsync(Path.Combine(bootstrapPath, aa[1..]), context.RequestAborted);
                            context.Response.Headers.CacheControl = "no-store";
                        }
                        await WriteGeneratedTextAsync(context, content, MimeTypeUtils.GetMimeType(context.Request.Path));
                        return;
                    }
                }

                // if routing already found an endpoint, let it handle the request
                if (context.GetEndpoint() != null) {
                    await next();
                    return;
                }

                // only handle requests inside app.basePath
                if (!context.Request.Path.StartsWithSegments(config.App.BasePath, out var remaining)) {
                    await next();
                    return;
                }

                var slug = remaining.Value ?? "";

                // reserved prefixes must continue through the pipeline
                foreach (var unhandledPrefix in config.Server.UnhandledPrefixes) {
                    if (slug.StartsWith(unhandledPrefix, StringComparison.OrdinalIgnoreCase)) {
                        await next();
                        return;
                    }
                }

                // SPA fallback
                await WriteGeneratedTextAsync(context, bootstrapFiles["/index.html"], "text/html");
            });


        }

        // methods (internal)
        internal static string GetResourcePath(bool isDevelopment) {
            // Development and deployed builds use distinct physical resource trees.
            var assembly = typeof(Extensions).Assembly;
            var directory = isDevelopment
                ? assembly.GetCustomAttributes<AssemblyMetadataAttribute>().FirstOrDefault(x => x.Key == "ProjectDirectory")?.Value
                : Path.GetDirectoryName(assembly.Location);
            if (string.IsNullOrEmpty(directory)) throw new InvalidOperationException("Unable to determine the DProjects.XShell resource directory.");
            return Path.Combine(directory, "Resources", ResourceName);
        }

        // private methods
        private static void UsePrivateMiddleware<T>(WebApplication app, object options, string error) =>
            UsePrivateMiddleware(app, typeof(T), error, options);

        internal static void UsePrivateMiddleware(IApplicationBuilder app, Type implementation, string error, params object[] arguments) {
            // Sanitize initialization failures before ASP.NET logs them. Provider errors can contain credentials.
            app.Use(next => {
                try {
                    var branch = app.New();
                    branch.UseMiddleware(implementation, arguments);
                    branch.Run(next);
                    return branch.Build();
                } catch (Exception exception) when (exception is not OperationCanceledException) {
                    throw new ServerConfigurationException(error);
                }
            });
        }
        private static async Task WriteGeneratedTextAsync(HttpContext context, string content, string contentType) {
            var bytes = Encoding.UTF8.GetBytes(content);
            context.Response.ContentType = contentType;
            context.Response.ContentLength = bytes.Length;
            if (!HttpMethods.IsHead(context.Request.Method)) {
                await context.Response.Body.WriteAsync(bytes, context.RequestAborted);
            }
        }
        internal static void ValidateConfiguration(Configuration config) {
            if (config.App == null) throw new ArgumentNullException(nameof(config.App), "XShell App configuration is required.");
            if (config.Temp == null) throw new ArgumentNullException(nameof(config.Temp), "XShell Temp configuration is required.");
            if (config.Server == null) throw new ArgumentNullException(nameof(config.Server), "XShell Server configuration is required.");
            if (config.App.Description == null) throw new ArgumentNullException(nameof(config.App.Description), "XShell App.Description must not be null.");
            if (config.App.Params == null) throw new ArgumentNullException(nameof(config.App.Params), "XShell App.Params must not be null.");
            if (config.Overrides == null) throw new ArgumentNullException(nameof(config.Overrides), "XShell Overrides must not be null.");
            foreach (var path in config.Overrides.Keys) {
                if (path.StartsWith("app.", StringComparison.Ordinal)) {
                    throw new ArgumentException($"XShell configuration override '{path}' is reserved for host/bootstrap metadata and cannot be set through Overrides.", nameof(config));
                }
            }

            // validate required paths and numeric Temp limits
            if (string.IsNullOrWhiteSpace(config.App.Module)) throw new ArgumentException("XShell App.Module must be a non-empty module specification.", nameof(config));
            if (string.IsNullOrWhiteSpace(config.Temp.Path)) throw new ArgumentException("XShell Temp.Path must be a non-empty physical storage path.", nameof(config));
            try {
                Path.GetFullPath(config.Temp.Path);
            } catch (ArgumentException exception) {
                throw new ArgumentException("XShell Temp.Path must be a valid physical storage path.", nameof(config), exception);
            } catch (NotSupportedException exception) {
                throw new ArgumentException("XShell Temp.Path must be a valid physical storage path.", nameof(config), exception);
            }
            if (config.Temp.FileSizeLimit <= 0) throw new ArgumentOutOfRangeException(nameof(config.Temp.FileSizeLimit), "XShell Temp.FileSizeLimit must be greater than zero.");
            if (config.Temp.ExpirationTime <= TimeSpan.Zero) throw new ArgumentOutOfRangeException(nameof(config.Temp.ExpirationTime), "XShell Temp.ExpirationTime must be greater than zero.");

            // validate independent host request paths without changing their values
            if (!IsRequestBasePath(config.App.BasePath, true)) throw new ArgumentException("XShell App.BasePath must be empty or a rooted request path starting with '/'.", nameof(config));
            if (!IsRequestBasePath(config.Temp.BasePath, false)) throw new ArgumentException("XShell Temp.BasePath must be a non-empty rooted request path starting with '/'.", nameof(config));

            // validate values consumed by generated HTML and SPA fallback
            if (config.Server.UnhandledPrefixes == null) throw new ArgumentNullException(nameof(config.Server.UnhandledPrefixes), "XShell Server.UnhandledPrefixes must not be null.");
            for (var index = 0; index < config.Server.UnhandledPrefixes.Length; index++) {
                if (!IsRequestBasePath(config.Server.UnhandledPrefixes[index], false, true)) {
                    throw new ArgumentException($"XShell Server.UnhandledPrefixes[{index}] must be a non-empty rooted request path starting with '/'.", nameof(config));
                }
            }
        }
        internal static bool IsRequestBasePath(string? path, bool allowEmpty, bool allowTrailingSlash = false) {
            if (path == "" && allowEmpty) return true;
            return !string.IsNullOrEmpty(path) && path.StartsWith('/') && !path.StartsWith("//", StringComparison.Ordinal) && (allowTrailingSlash || !path.EndsWith('/')) &&
                path.IndexOfAny(['?', '#', '\\']) < 0 && !path.Any(char.IsWhiteSpace);
        }

    }
}
