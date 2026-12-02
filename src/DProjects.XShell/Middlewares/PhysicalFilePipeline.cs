using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Extensions;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;

namespace DProjects.XShell.Middlewares {

    internal sealed class PhysicalFilePipeline {

        // props
        internal string DirectoryPath { get; }

        // ctor
        internal PhysicalFilePipeline(string directoryOption, IHostEnvironment environment, ServerConfigurationContext? configuration) {
            // Resolve and validate the configured directory before exposing it.
            var directory = ServerConfigurationContext.ResolvePhysicalDirectory(directoryOption, configuration?.DirectoryPath ?? environment.ContentRootPath);
            var physicalPath = ServerConfigurationContext.ResolveLinks(new DirectoryInfo(directory));
            if (configuration != null && (IsInside(configuration.SelectedPath, directory) || IsInside(configuration.FilePath, physicalPath))) {
                throw new ArgumentException("The resource directory must not contain the private server configuration file.", nameof(directoryOption));
            }
            using (var entries = Directory.EnumerateFileSystemEntries(physicalPath).GetEnumerator()) {
                entries.MoveNext();
            }
            DirectoryPath = physicalPath;
        }

        // methods
        internal Func<HttpContext, PathString, Task> Build(IApplicationBuilder app, RequestDelegate next, IHostApplicationLifetime lifetime,
            Action<HttpResponse>? prepareResponse = null) {
            var fileProvider = new PhysicalFileProvider(DirectoryPath);
            var requestPathsKey = new object();

            // content types
            var contentTypeProvider = new FileExtensionContentTypeProvider();
            contentTypeProvider.Mappings[".jsonc"] = "application/json";
            contentTypeProvider.Mappings[".md"] = "text/markdown";

            // default files
            app.UseDefaultFiles(new DefaultFilesOptions {
                FileProvider = fileProvider,
                RedirectToAppendTrailingSlash = false
            });
            app.Use(async (context, nextMiddleware) => {
                // Check the file selected by DefaultFiles before serving it or redirecting.
                var (original, mapped) = ((PathString, PathString))context.Items[requestPathsKey]!;
                if (context.Request.Path != mapped) {
                    if (!CheckPath(context, context.Request.Path)) return;
                    var request = context.Request;
                    if (!(original.Value ?? "").EndsWith("/", StringComparison.Ordinal) && request.PathBase.Add(original).HasValue) {
                        context.Response.Redirect(UriHelper.BuildAbsolute(request.Scheme, request.Host, request.PathBase, original.Add("/"),
                            request.QueryString), permanent: true);
                        return;
                    }
                }
                await nextMiddleware();
            });

            // static files
            app.UseStaticFiles(new StaticFileOptions {
                FileProvider = fileProvider,
                ContentTypeProvider = contentTypeProvider,
                OnPrepareResponse = context => prepareResponse?.Invoke(context.Context.Response)
            });

            // continue with outer application pipeline when not handled
            app.Run(context => {
                var (original, _) = ((PathString, PathString))context.Items[requestPathsKey]!;
                context.Request.Path = original;
                return next(context);
            });

            // Own the provider until the host drains requests and shuts down.
            RequestDelegate pipeline;
            try {
                pipeline = app.Build();
                lifetime.ApplicationStopped.Register(fileProvider.Dispose);
            } catch {
                fileProvider.Dispose();
                throw;
            }
            return RunAsync;

            async Task RunAsync(HttpContext context, PathString mapped) {
                // Keep rewrites local even when a file is missing or processing throws.
                var original = context.Request.Path;
                context.Items[requestPathsKey] = (original, mapped);
                context.Request.Path = mapped;
                try {
                    await pipeline(context);
                } finally {
                    context.Request.Path = original;
                    context.Items.Remove(requestPathsKey);
                }
            }
        }

        internal bool CheckPath(HttpContext context, PathString path) {
            // Validate physical paths before file access, including rewritten paths.
            if (IsSafePath(path.Value ?? "")) return true;
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            return false;
        }
        internal bool Contains(string path) {
            // Account for links in parent directories as well as a link at the requested entry.
            var item = Directory.Exists(path) ? (FileSystemInfo)new DirectoryInfo(path) : new FileInfo(path);
            return IsInside(path, DirectoryPath) && IsInside(ServerConfigurationContext.ResolveLinks(item), DirectoryPath);
        }

        internal static bool IsInside(string path, string root) {
            var comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
            root = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            path = Path.GetFullPath(path).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            return path.StartsWith(root, comparison);
        }

        // methods (private)
        private bool IsSafePath(string relativePath) {
            try {
                var decoded = relativePath.TrimStart('/');
                for (var i = 0; i < 8; i++) {
                    if (decoded.Split('/').Any(part => part is "." or ".." || part.Contains('\\') || part.Contains(':') || part.Contains('\0'))) return false;
                    var next = Uri.UnescapeDataString(decoded);
                    if (next == decoded) break;
                    if (next.Count(character => character == '/') != decoded.Count(character => character == '/')) return false;
                    decoded = next;
                }
                if (Uri.UnescapeDataString(decoded) != decoded) return false;
                if (decoded.Split('/').Any(part => part is "." or ".." || part.Contains('\\') || part.Contains(':') || part.Contains('\0'))) return false;
                return Contains(Path.Combine(DirectoryPath, relativePath.TrimStart('/')));
            } catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException) {
                return false;
            }
        }
    }
}
