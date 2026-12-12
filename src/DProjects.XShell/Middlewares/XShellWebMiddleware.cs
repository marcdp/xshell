using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using DProjects.Utils;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace DProjects.XShell.Middlewares {

    public sealed partial class XShellWebMiddleware {

        // options
        public sealed class Options {
            public string Module { get; init; } = "";
            public string Description { get; init; } = "";
            public string[] Repositories { get; init; } = [];
            public Dictionary<string, string> Params { get; init; } = new();
            public Dictionary<string, JsonElement> Client { get; init; } = new();
            public string ContentSecurityPolicy { get; init; } = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-src 'self' blob:";
            public string[] UnhandledPrefixes { get; init; } = ["/_", "/api"];
        }

        // vars
        private readonly RequestDelegate mNext;
        private readonly Options mOptions;
        private readonly string mEnvironment;
        private readonly bool mDevelopment;
        private readonly string mBootstrapPath;
        private readonly Dictionary<string, string> mBootstrapFiles;
        private readonly IReadOnlyDictionary<string, JsonElement> mClient;

        // ctor
        public XShellWebMiddleware(RequestDelegate next, Options options, IHostEnvironment environment,
            [FromKeyedServices(MiddlewareRegistration.ClientConfigurationKey)] IReadOnlyDictionary<string, JsonElement> contributions,
            ServerConfigurationContext? configuration = null) {
            // Validate application options and merge client settings before loading bundled resources.
            Validate(options);
            mClient = MergeClient(options.Client, contributions);
            mNext = next;
            mOptions = options;
            mEnvironment = environment.EnvironmentName;
            mDevelopment = environment.IsDevelopment();
            var bootstrap = Path.Combine(GetResourcePath(mDevelopment), "bootstrap");
            mBootstrapPath = ServerConfigurationContext.ResolveLinks(new DirectoryInfo(bootstrap));
            if (configuration != null && (ServerConfigurationContext.IsInside(configuration.SelectedPath, bootstrap) ||
                ServerConfigurationContext.IsInside(configuration.FilePath, mBootstrapPath))) {
                throw new ServerConfigurationException("XShellWebMiddleware: Place the server configuration outside the bundled bootstrap directory.");
            }

            // Load the bundled files once. Render the HTML against the current request base.
            mBootstrapFiles = BootstrapFilesBuilder.Load(mBootstrapPath);
            if (!mBootstrapFiles.ContainsKey("/index.html")) throw new InvalidOperationException("The bundled bootstrap is missing index.html.");
        }

        // methods
        public async Task InvokeAsync(HttpContext context) {
            var request = context.Request;
            var path = request.Path.Value ?? "";
            var publicBasePath = request.PathBase.ToUriComponent();

            // Respect registered routes and leave unsupported methods to the host.
            var endpoint = context.GetEndpoint();
            if (endpoint is RouteEndpoint || (!HttpMethods.IsGet(request.Method) && !HttpMethods.IsHead(request.Method))) {
                await mNext(context);
                return;
            }

            // Canonicalize the application mount without changing the query.
            if (path.Length == 0 && publicBasePath.Length > 0 && endpoint == null) {
                context.Response.Redirect(publicBasePath + "/" + request.QueryString.ToUriComponent());
                return;
            }

            // Serve known bootstrap files before considering SPA fallback.
            if (path != "/index.html" && mBootstrapFiles.TryGetValue(path, out var content)) {
                if (mDevelopment && path.EndsWith(".js", StringComparison.OrdinalIgnoreCase)) {
                    var file = ServerConfigurationContext.ResolveLinks(new FileInfo(BootstrapFilesBuilder.GetBootstrapFilePath(mBootstrapPath, path)));
                    if (!ServerConfigurationContext.IsInside(file, BootstrapFilesBuilder.GetBootstrapFileRoot(mBootstrapPath, path))) {
                        await mNext(context);
                        return;
                    }
                    content = await File.ReadAllTextAsync(file, context.RequestAborted);
                    context.Response.Headers.CacheControl = "no-store";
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
            var html = BootstrapFilesBuilder.RenderIndex(mBootstrapFiles["/index.html"], mOptions, publicBasePath, mEnvironment, mClient);
            await WriteTextAsync(context, html, "text/html");
        }

        // methods (internal)
        internal static IReadOnlyDictionary<string, JsonElement> MergeClient(Dictionary<string, JsonElement> client,
            IReadOnlyDictionary<string, JsonElement> contributions) {
            // Exact app settings override contributions. Parent and child paths would depend on application order.
            var result = new Dictionary<string, JsonElement>(contributions, StringComparer.Ordinal);
            foreach (var (path, value) in client) {
                if (!MiddlewareRegistration.IsValidClientConfigurationPath(path) || !MiddlewareRegistration.IsValidClientConfigurationValue(value)) {
                    throw new ServerConfigurationException("XShellWebMiddleware options.client: Expected safe dotted paths and JSON values. Host app metadata is reserved.");
                }
                if (result.Keys.Any(other => MiddlewareRegistration.ClientPathsOverlap(path, other))) {
                    throw new ServerConfigurationException("XShellWebMiddleware options.client: A client setting overlaps a parent or child path.");
                }
                result[path] = value.Clone();
            }
            return result.AsReadOnly();
        }

        internal static string GetResourcePath(bool development) {
            // Development builds use the source tree. Deployed builds use files beside the assembly.
            var assembly = typeof(XShellWebMiddleware).Assembly;
            var directory = development
                ? assembly.GetCustomAttributes<AssemblyMetadataAttribute>().FirstOrDefault(attribute => attribute.Key == "ProjectDirectory")?.Value
                : Path.GetDirectoryName(assembly.Location);
            if (string.IsNullOrEmpty(directory)) throw new InvalidOperationException("Unable to determine the DProjects.XShell resource directory.");
            return Path.Combine(directory, "Resources", "DProjects.XShell");
        }

        // methods (private)
        private static void Validate(Options options) {
            // Use fixed diagnostics that do not disclose configured values.
            if (!ModuleReference().IsMatch(options.Module ?? "")) {
                throw new ServerConfigurationException("XShellWebMiddleware options.module is required and must be a module reference, for example module:x-demo:0.9.0.");
            }
            if (options.Repositories == null || options.Repositories.Length == 0 || options.Repositories.All(string.IsNullOrWhiteSpace)) {
                throw new ServerConfigurationException("XShellWebMiddleware options.repositories must list at least one repository index URL, for example /repository/index.json.");
            }
            for (var index = 0; index < options.Repositories.Length; index++) {
                var repositoryUrl = options.Repositories[index];
                if (string.IsNullOrWhiteSpace(repositoryUrl) || !repositoryUrl.EndsWith("index.json", StringComparison.Ordinal) ||
                    !Uri.TryCreate(new Uri("http://localhost/"), repositoryUrl, out var url) || url.Scheme is not ("http" or "https") || url.UserInfo.Length > 0) {
                    throw new ServerConfigurationException($"XShellWebMiddleware options.repositories[{index}] must be an HTTP repository index URL ending in index.json, without credentials.");
                }
            }
            if (options.Params == null || options.Params.ContainsValue(null!)) {
                throw new ServerConfigurationException("XShellWebMiddleware options.params must contain string values.");
            }
            if (options.UnhandledPrefixes == null || options.UnhandledPrefixes.Any(prefix => !RequestPaths.IsRequestBasePath(prefix, false, true))) {
                throw new ServerConfigurationException("XShellWebMiddleware options.unhandledPrefixes must contain nonempty rooted request paths.");
            }
        }

        private static async Task WriteTextAsync(HttpContext context, string content, string contentType) {
            // HEAD uses the same content headers as GET.
            var bytes = Encoding.UTF8.GetBytes(content);
            context.Response.ContentType = contentType;
            context.Response.ContentLength = bytes.Length;
            if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.Body.WriteAsync(bytes, context.RequestAborted);
        }

        [GeneratedRegex(@"\Amodule:[a-z][a-z0-9]*(?:-[a-z0-9]+)*:(?:latest|[~^]?(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))\z")]
        private static partial Regex ModuleReference();
    }
}
