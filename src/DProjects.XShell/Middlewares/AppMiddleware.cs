using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using DProjects.Utils;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace DProjects.XShell.Middlewares {

    // Serves application startup files and navigation fallback at the configured mount.
    public sealed class AppMiddleware {

        // inner classes
        public sealed class Options {
            public string Root { get; init; } = "";
            public string Description { get; init; } = "";
            public string[] Repositories { get; init; } = [];
            public Dictionary<string, string> Params { get; init; } = new();
            [JsonPropertyName("xshell")]
            public Dictionary<string, JsonElement> XShell { get; init; } = new();
            public string ContentSecurityPolicy { get; init; } = BootstrapFilesBuilder.DefaultContentSecurityPolicy;
            public JsonElement? Manifest { get; init; }
            public string[] UnhandledPrefixes { get; init; } = ["/_", "/api"];
        }

        // fields
        private readonly RequestDelegate mNext;
        private readonly Options mOptions;
        private readonly bool mDevelopment;
        private readonly string mBootstrapPath;
        private readonly Dictionary<string, string> mBootstrapFiles;
        private readonly BootstrapFilesBuilder.ApplicationConfiguration mApplication;
        private readonly BootstrapManifest? mManifest;

        // ctor
        public AppMiddleware(RequestDelegate next, Options options, IHostEnvironment environment,
            [FromKeyedServices(XShellConfigurationContributions.Key)] IReadOnlyDictionary<string, JsonElement> contributions,
            ServerConfigurationContext? configuration = null) {
            if (options.UnhandledPrefixes == null || options.UnhandledPrefixes.Any(prefix => !RequestPaths.IsRequestBasePath(prefix, false, true))) {
                throw new ServerConfigurationException("AppMiddleware options.unhandledPrefixes must contain nonempty rooted request paths.");
            }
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
            const string field = "AppMiddleware options";
            mApplication = BootstrapFilesBuilder.CreateConfiguration(options.Root, environment.EnvironmentName, options.Repositories, options.Params,
                options.XShell, contributions, field);
            if (options.Manifest is { } manifest) mManifest = new BootstrapManifest(manifest, field + ".manifest");
            mBootstrapFiles = BootstrapFilesBuilder.Load(mBootstrapPath);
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
            if (endpoint is RouteEndpoint || !HttpMethods.IsGet(request.Method) && !HttpMethods.IsHead(request.Method)) {
                await mNext(context);
                return;
            }

            // Canonicalize the application mount without changing the query.
            if (path.Length == 0 && publicBasePath.Length > 0 && endpoint == null) {
                context.Response.Redirect(publicBasePath + "/" + request.QueryString.ToUriComponent());
                return;
            }

            // Serve the native manifest and any bundled icons at the current application mount.
            if (mManifest != null) {
                var icons = mManifest.LocalIcons(publicBasePath, "AppMiddleware options.manifest");
                if (path == BootstrapManifest.Path) {
                    var name = string.IsNullOrWhiteSpace(mOptions.Description) ? mApplication.Root.Split(':')[1] : mOptions.Description;
                    context.Response.Headers.CacheControl = "no-cache";
                    await WriteTextAsync(context, mManifest.Render(publicBasePath, name), "application/manifest+json");
                    return;
                }
                if (icons.Contains(path, StringComparer.Ordinal)) {
                    var file = PhysicalPaths.ResolveLinks(new FileInfo(Path.Combine(mBootstrapPath, path[1..])));
                    if (!PhysicalPaths.IsStrictlyInside(file, mBootstrapPath) || !File.Exists(file)) {
                        context.Response.StatusCode = StatusCodes.Status404NotFound;
                        return;
                    }
                    context.Response.ContentType = MimeTypeUtils.GetMimeType(path);
                    context.Response.ContentLength = new FileInfo(file).Length;
                    if (!HttpMethods.IsHead(request.Method)) await context.Response.SendFileAsync(file, context.RequestAborted);
                    return;
                }
            }

            // Serve known bootstrap files before considering SPA fallback.
            if (path != "/index.html" && mBootstrapFiles.TryGetValue(path, out var content)) {
                Uri? repositoryBase = null;
                if (path is "/index.js" or "/sw.js") {
                    // Validate both scripts at the public mount, including any upstream PathBase.
                    var origin = new Uri($"{request.Scheme}://{request.Host.ToUriComponent()}/");
                    repositoryBase = BootstrapFilesBuilder.GetRepositoryValidationBase(origin, publicBasePath);
                    if (BootstrapFilesBuilder.FindInvalidRepository(mApplication.Repositories, repositoryBase) is int index) {
                        context.Response.StatusCode = StatusCodes.Status500InternalServerError;
                        context.Response.Headers.CacheControl = "no-store";
                        await WriteTextAsync(context, $"AppMiddleware options.repositories[{index}] is invalid at the public application mount.", "text/plain");
                        return;
                    }
                }
                if (mDevelopment && path.EndsWith(".js", StringComparison.OrdinalIgnoreCase)) {
                    var file = PhysicalPaths.ResolveLinks(new FileInfo(Path.Combine(mBootstrapPath, path[1..])));
                    if (!PhysicalPaths.IsInside(file, mBootstrapPath)) {
                        await mNext(context);
                        return;
                    }
                    content = await File.ReadAllTextAsync(file, context.RequestAborted);
                    context.Response.Headers.CacheControl = "no-store";
                }
                if (path == "/index.js") {
                    // Revalidate the generated deployment script and keep Development source uncached.
                    content = BootstrapFilesBuilder.RenderBootstrap(content, mApplication);
                    context.Response.Headers.CacheControl = mDevelopment ? "no-store" : "no-cache";
                } else if (path == "/sw.js") {
                    // Serve the same delegate for every registration query at this application mount.
                    content = BootstrapFilesBuilder.RenderWorker(content, mApplication);
                    context.Response.Headers.CacheControl = "no-cache";
                    context.Response.Headers.ContentSecurityPolicy = BootstrapFilesBuilder.WorkerContentSecurityPolicy(mApplication.Repositories, repositoryBase!);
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
            var html = BootstrapFilesBuilder.RenderIndex(mBootstrapFiles["/index.html"], mOptions.Description, mOptions.ContentSecurityPolicy, publicBasePath, mManifest != null);
            await WriteTextAsync(context, html, "text/html");
        }
        internal static string GetResourcePath(bool development) {
            // Locate the resource tree used by application hosting.
            return BootstrapFilesBuilder.GetResourcePath(development);
        }

        // methods private
        private static async Task WriteTextAsync(HttpContext context, string content, string contentType) {
            // Send UTF-8 representation headers for both HEAD and GET.
            var bytes = Encoding.UTF8.GetBytes(content);
            context.Response.ContentType = contentType;
            context.Response.ContentLength = bytes.Length;
            if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.Body.WriteAsync(bytes, context.RequestAborted);
        }
    }
}
