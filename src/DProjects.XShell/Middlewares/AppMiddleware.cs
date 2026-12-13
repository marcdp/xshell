using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using DProjects.Utils;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace DProjects.XShell.Middlewares {

    // Serves application startup files and navigation fallback at the configured mount.
    public sealed partial class AppMiddleware {

        // inner classes
        public sealed class Options {
            public string Root { get; init; } = "";
            public string Description { get; init; } = "";
            public string[] Repositories { get; init; } = [];
            public Dictionary<string, string> Params { get; init; } = new();
            [JsonPropertyName("xshell")]
            public Dictionary<string, JsonElement> XShell { get; init; } = new();
            public string ContentSecurityPolicy { get; init; } = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-src 'self' blob:";
            public string[] UnhandledPrefixes { get; init; } = ["/_", "/api"];
        }

        // fields
        private readonly RequestDelegate mNext;
        private readonly Options mOptions;
        private readonly bool mDevelopment;
        private readonly string mBootstrapPath;
        private readonly Dictionary<string, string> mBootstrapFiles;
        private readonly byte[] mApplicationIndex;
        private readonly string[] mRepositories;

        // ctor
        public AppMiddleware(RequestDelegate next, Options options, IHostEnvironment environment,
            [FromKeyedServices(XShellConfigurationContributions.Key)] IReadOnlyDictionary<string, JsonElement> contributions,
            ServerConfigurationContext? configuration = null) {
            Validate(options);
            mNext = next;
            mOptions = options;
            mDevelopment = environment.IsDevelopment();
            var bootstrap = Path.Combine(GetResourcePath(mDevelopment), "bootstrap");
            mBootstrapPath = PhysicalPaths.ResolveLinks(new DirectoryInfo(bootstrap));
            if (configuration != null && (PhysicalPaths.IsInside(configuration.SelectedPath, bootstrap) ||
                PhysicalPaths.IsInside(configuration.FilePath, mBootstrapPath))) {
                throw new ServerConfigurationException("AppMiddleware: Place the server configuration outside the bundled bootstrap directory.");
            }

            // Snapshot startup inputs and bundled files. Render the HTML against the current request base.
            mRepositories = options.Repositories.ToArray();
            mApplicationIndex = BootstrapFilesBuilder.BuildApplicationIndex(options, environment.EnvironmentName, XShellConfigurationContributions.Compose(options.XShell, contributions));
            mBootstrapFiles = BootstrapFilesBuilder.Load(mBootstrapPath);
            if (mBootstrapFiles.ContainsKey("/index.json")) throw new InvalidOperationException("The bundled bootstrap cannot supply the generated application index.json.");
            if (!mBootstrapFiles.ContainsKey("/index.html")) throw new InvalidOperationException("The bundled bootstrap is missing index.html.");
        }

        // methods
        public async Task InvokeAsync(HttpContext context) {
            // Serve the application bootstrap for matching navigation requests and pass other traffic downstream.
            var request = context.Request;
            var path = request.Path.Value ?? "";
            var publicBasePath = request.PathBase.ToUriComponent();

            // Respect registered routes and leave unsupported methods to the host.
            var endpoint = context.GetEndpoint();
            var isApplicationIndex = path.Equals("/index.json", StringComparison.OrdinalIgnoreCase);
            if (!HttpMethods.IsGet(request.Method) && !HttpMethods.IsHead(request.Method)) {
                await mNext(context);
                return;
            }
            if (endpoint is RouteEndpoint) {
                if (isApplicationIndex) {
                    context.RequestServices.GetService<ILogger<AppMiddleware>>()?.LogWarning("Registered endpoint {Endpoint} takes precedence over the XShell application index at {Path}.",
                        endpoint.DisplayName, publicBasePath + "/index.json");
                }
                await mNext(context);
                return;
            }

            // Canonicalize the application mount without changing the query.
            if (path.Length == 0 && publicBasePath.Length > 0 && endpoint == null) {
                context.Response.Redirect(publicBasePath + "/" + request.QueryString.ToUriComponent());
                return;
            }

            // Serve mutable startup inputs before static files and navigation fallback.
            if (isApplicationIndex) {
                context.Response.Headers.CacheControl = "no-store";
                await WriteBytesAsync(context, mApplicationIndex, "application/json");
                return;
            }

            // Serve known bootstrap files before considering SPA fallback.
            if (path != "/index.html" && mBootstrapFiles.TryGetValue(path, out var content)) {
                if (mDevelopment && path.EndsWith(".js", StringComparison.OrdinalIgnoreCase)) {
                    var file = PhysicalPaths.ResolveLinks(new FileInfo(Path.Combine(mBootstrapPath, path[1..])));
                    if (!PhysicalPaths.IsInside(file, mBootstrapPath)) {
                        await mNext(context);
                        return;
                    }
                    content = await File.ReadAllTextAsync(file, context.RequestAborted);
                    context.Response.Headers.CacheControl = "no-store";
                }
                if (path == "/sw.js") {
                    // Serve the same delegate for every registration query at this application mount.
                    var appBaseUrl = new Uri($"{request.Scheme}://{request.Host.ToUriComponent()}{publicBasePath}/");
                    content = BootstrapFilesBuilder.RenderWorker(content, mRepositories);
                    context.Response.Headers.CacheControl = "no-cache";
                    context.Response.Headers.ContentSecurityPolicy = BootstrapFilesBuilder.WorkerContentSecurityPolicy(mRepositories, appBaseUrl);
                }
                await WriteTextAsync(context, content, MimeTypeUtils.GetMimeType(path));
                return;
            }

            // Serve the explicit HTML endpoint even when a different verb is registered there.
            // For a client route, leave any selected endpoint and reserved prefixes to the host.
            if (path != "/index.html" && (endpoint != null || request.Path.StartsWithSegments("/_assets") ||
                mOptions.UnhandledPrefixes.Any(prefix => path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)))) {
                await mNext(context);
                return;
            }
            var html = BootstrapFilesBuilder.RenderIndex(mBootstrapFiles["/index.html"], mOptions, publicBasePath);
            await WriteTextAsync(context, html, "text/html");
        }
        internal static string GetResourcePath(bool development) {
            // Development builds use the source tree. Deployed builds use files beside the assembly.
            var assembly = typeof(AppMiddleware).Assembly;
            var directory = development
                ? assembly.GetCustomAttributes<AssemblyMetadataAttribute>().FirstOrDefault(attribute => attribute.Key == "ProjectDirectory")?.Value
                : Path.GetDirectoryName(assembly.Location);
            if (string.IsNullOrEmpty(directory)) throw new InvalidOperationException("Unable to determine the DProjects.XShell resource directory.");
            return Path.Combine(directory, "Resources", "DProjects.XShell");
        }

        // methods private
        private static void Validate(Options options) {
            // Use fixed diagnostics that do not disclose configured values.
            if (!ModuleReference().IsMatch(options.Root ?? "")) {
                throw new ServerConfigurationException("AppMiddleware options.root is required and must be a module reference, for example module:x-demo:0.9.0.");
            }
            if (options.Repositories == null || options.Repositories.Length == 0 || options.Repositories.All(string.IsNullOrWhiteSpace)) {
                throw new ServerConfigurationException("AppMiddleware options.repositories must list at least one repository index URL, for example /repository/index.json.");
            }
            for (var index = 0; index < options.Repositories.Length; index++) {
                var repositoryUrl = options.Repositories[index];
                if (string.IsNullOrWhiteSpace(repositoryUrl) || !repositoryUrl.EndsWith("index.json", StringComparison.Ordinal) ||
                    !Uri.TryCreate(new Uri("http://localhost/"), repositoryUrl, out var url) || url.Scheme is not ("http" or "https") || url.UserInfo.Length > 0) {
                    throw new ServerConfigurationException($"AppMiddleware options.repositories[{index}] must be an HTTP repository index URL ending in index.json, without credentials.");
                }
            }
            if (options.Params == null || options.Params.ContainsValue(null!)) {
                throw new ServerConfigurationException("AppMiddleware options.params must contain string values.");
            }
            if (options.UnhandledPrefixes == null || options.UnhandledPrefixes.Any(prefix => !RequestPaths.IsRequestBasePath(prefix, false, true))) {
                throw new ServerConfigurationException("AppMiddleware options.unhandledPrefixes must contain nonempty rooted request paths.");
            }
        }
        private static Task WriteTextAsync(HttpContext context, string content, string contentType) {
            // Encode bundled text as UTF-8 before writing it.
            return WriteBytesAsync(context, Encoding.UTF8.GetBytes(content), contentType);
        }
        private static async Task WriteBytesAsync(HttpContext context, byte[] bytes, string contentType) {
            // Send the same representation headers for HEAD and GET.
            context.Response.ContentType = contentType;
            context.Response.ContentLength = bytes.Length;
            if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.Body.WriteAsync(bytes, context.RequestAborted);
        }
        [GeneratedRegex(@"\Amodule:[a-z][a-z0-9]*(?:-[a-z0-9]+)*:(?:latest|[~^]?(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))\z")]
        private static partial Regex ModuleReference();
    }
}
