
using System.Text;
using Microsoft.AspNetCore.Http.Extensions;
using Microsoft.Extensions.Hosting;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.FileProviders;

namespace DProjects.XShell.Middlewares {
    public sealed class ResourcesMiddleware {

        // options
        public sealed class Options {
            public string Directory { get; init; } = "";
            public bool Development { get; init; }
        }


        // vars
        private readonly RequestDelegate mPipeline;
        private readonly string mPhysicalPath;
        private readonly object mRequestPathsKey = new();
        private readonly bool mIsDevelopment;
        private readonly Services.ModuleIndexBuilder mIndexBuilder = new();
        private readonly Services.RepositoryIndexBuilder mRepositoryIndexBuilder = new();


        // ctor
        public ResourcesMiddleware(RequestDelegate next, IServiceProvider services, Options options, IHostEnvironment environment,
            ServerConfigurationContext? configuration = null) {
            // Resolve and validate the configured directory before exposing it.
            var directory = ServerConfigurationContext.ResolvePhysicalDirectory(options.Directory, configuration?.DirectoryPath ?? environment.ContentRootPath);
            var physicalPath = ServerConfigurationContext.ResolveLinks(new DirectoryInfo(directory));
            if (configuration != null && (IsInside(configuration.SelectedPath, directory) || IsInside(configuration.FilePath, physicalPath))) {
                throw new ArgumentException("The resource directory must not contain the private server configuration file.", nameof(options));
            }
            using (var entries = Directory.EnumerateFileSystemEntries(physicalPath).GetEnumerator()) {
                entries.MoveNext();
            }
            var fileProvider = new PhysicalFileProvider(physicalPath);
            mPhysicalPath = physicalPath;
            mIsDevelopment = options.Development;

            // content types
            var contentTypeProvider = new FileExtensionContentTypeProvider();
            contentTypeProvider.Mappings[".jsonc"] = "application/json";
            contentTypeProvider.Mappings[".md"] = "text/markdown";

            // create inner middleware pipeline
            var app = new ApplicationBuilder(services);

            // serve self-contained generated descriptors during development
            if (mIsDevelopment) {
                app.Use(async (context, nextMiddleware) => {
                    if (!HttpMethods.IsGet(context.Request.Method) && !HttpMethods.IsHead(context.Request.Method)) {
                        await nextMiddleware();
                        return;
                    }
                    var relativePath = context.Request.Path.Value ?? "";
                    if (!TryGetDescriptorKind(relativePath, out var descriptorKind)) {
                        await nextMiddleware();
                        return;
                    }

                    // resolve the requested descriptor directory without allowing traversal outside the resource root
                    var relativeFile = relativePath.TrimStart('/');
                    var requestedFile = Path.GetFullPath(Path.Combine(physicalPath, relativeFile.Replace('/', Path.DirectorySeparatorChar)));
                    var descriptorDirectory = Path.GetDirectoryName(requestedFile) ?? "";
                    if (!IsInside(descriptorDirectory, physicalPath)) {
                        context.Response.StatusCode = StatusCodes.Status404NotFound;
                        return;
                    }
                    if (!Directory.Exists(descriptorDirectory)) {
                        context.Response.StatusCode = StatusCodes.Status404NotFound;
                        return;
                    }

                    // use exactly one authored JSON or JSONC representation for either request extension
                    var descriptorPath = FindDescriptor(descriptorDirectory);
                    if (descriptorPath == null) {
                        await nextMiddleware();
                        return;
                    }
                    var json = await new Services.DescriptorInventory().CreateJsonAsync(descriptorPath, descriptorKind, context.RequestAborted);
                    var bytes = Encoding.UTF8.GetBytes(json);

                    // return strict generated JSON for both JSON and JSONC request URLs
                    SetNoCacheHeaders(context.Response);
                    context.Response.ContentType = "application/json";
                    context.Response.ContentLength = bytes.Length;
                    if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.Body.WriteAsync(bytes, context.RequestAborted);
                });
            }

            // compile module resources during development
            if (mIsDevelopment) {
                app.Use(async (context, nextMiddleware) => {
                    if (!HttpMethods.IsGet(context.Request.Method) && !HttpMethods.IsHead(context.Request.Method)) {
                        await nextMiddleware();
                        return;
                    }
                    var relativePath = context.Request.Path.Value ?? "";
                    if (!relativePath.EndsWith(".js", StringComparison.OrdinalIgnoreCase) && 
                        !relativePath.EndsWith(".html", StringComparison.OrdinalIgnoreCase) && 
                        !relativePath.EndsWith(".css", StringComparison.OrdinalIgnoreCase)) {
                        await nextMiddleware();
                        return;
                    }
                    // prepare
                    var relativeFile = relativePath.TrimStart('/');
                    var file = Path.GetFullPath(Path.Combine(physicalPath, relativeFile.Replace('/', Path.DirectorySeparatorChar)));
                    var extension = System.IO.Path.GetExtension(file);
                    // prevent path traversal
                    if (!IsContained(file)) {
                        context.Response.StatusCode = StatusCodes.Status404NotFound;
                        return;
                    }
                    if (extension.Equals(".js")) {
                        var htmlFile = Path.ChangeExtension(file, ".html");
                        var jsExists = File.Exists(file);
                        var htmlExists = File.Exists(htmlFile);
                        if (jsExists && htmlExists) {
                            throw new InvalidOperationException($"Conflicting development resources '{file}' and '{htmlFile}' both resolve to '{relativePath}'.");
                        }
                        if (!jsExists && htmlExists && IsContained(htmlFile)) {
                            file = htmlFile;
                        } else if (!jsExists) {
                            context.Response.StatusCode = StatusCodes.Status404NotFound;
                            return;
                        }
                    } else if (extension.Equals(".html")) {
                        context.Response.StatusCode = StatusCodes.Status404NotFound;
                        return;
                    } else if (!File.Exists(file)) {
                        context.Response.StatusCode = StatusCodes.Status404NotFound;
                        return;
                    }
                    // search manifest.json or manifest.jsonc in the file's directory or its parent directories
                    string directory = Path.GetDirectoryName(file) ?? "";
                    string? moduleJson = null;
                    while (!string.IsNullOrEmpty(directory) && IsInside(directory, physicalPath)) {
                        var candidate = FindDescriptor(directory);
                        if (candidate != null) {
                            if (Services.DescriptorClassifier.GetKind(candidate) == Services.DescriptorKind.Module) moduleJson = candidate;
                            break;
                        }
                        directory = Path.GetDirectoryName(directory) ?? "";
                    }
                    if (moduleJson == null) {
                        await nextMiddleware();
                        return;
                    }
                    // compile to js
                    Services.ModuleFileCompiler.FileContent fileContent;
                    try {
                        fileContent = await new Services.ModuleFileCompiler().CompileAsync(moduleJson, file, context.RequestAborted);
                    } catch (Exception ex) when (!context.RequestAborted.IsCancellationRequested) {
                        context.Response.StatusCode = StatusCodes.Status500InternalServerError;
                        context.Response.ContentType = "text/plain; charset=utf-8";
                        SetNoCacheHeaders(context.Response);
                        await context.Response.WriteAsync(ex.ToString(), context.RequestAborted);
                        return;
                    }
                    //var fileContent = await new Services.ModuleFileCompiler().CompileAsync(moduleJson, file, context.RequestAborted);
                    // return response
                    var bytes = Encoding.UTF8.GetBytes(fileContent.Content);
                    SetNoCacheHeaders(context.Response);
                    context.Response.ContentType = fileContent.ContentType;
                    context.Response.ContentLength = bytes.Length;
                    if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.Body.WriteAsync(bytes, context.RequestAborted);
                });
            }

            // default files
            app.UseDefaultFiles(new DefaultFilesOptions {
                FileProvider = fileProvider,
                RedirectToAppendTrailingSlash = false
            });
            app.Use(async (context, nextMiddleware) => {
                // Check the file selected by DefaultFiles before serving it or redirecting.
                var (original, mapped) = ((PathString, PathString))context.Items[mRequestPathsKey]!;
                if (context.Request.Path != mapped) {
                    if (!IsSafeResourcePath(context.Request.Path.Value ?? "")) {
                        context.Response.StatusCode = StatusCodes.Status404NotFound;
                        return;
                    }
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
                OnPrepareResponse = context => {
                    if (mIsDevelopment) {
                        SetNoCacheHeaders(context.Context.Response);
                    }
                }
            });

            // continue with outer application pipeline when not handled
            app.Run(context => {
                var (original, _) = ((PathString, PathString))context.Items[mRequestPathsKey]!;
                context.Request.Path = original;
                return next(context);
            });

            // build inner pipeline
            mPipeline = app.Build();
        }


        // methods
        public async Task InvokeAsync(HttpContext context) {
            // Work with local paths and apply containment checks in both operating modes.
            var remaining = context.Request.Path;
            if (!IsSafeResourcePath(remaining.Value ?? "")) {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }
            if (!mIsDevelopment) {
                await RunPipelineAsync(context, remaining);
                return;
            }

            // Serve generated indexes before translating versioned asset paths.
            if (await TryServeRepositoryIndexAsync(context, remaining)) return;
            if (await TryServeModuleIndexAsync(context, remaining)) return;
            var parts = (remaining.Value ?? "").Split('/', StringSplitOptions.None);

            // validate the versioned development asset URL
            if (parts.Length >= 3 && parts[2].Contains(".dev", StringComparison.Ordinal) &&
                (parts.Length < 4 || !parts[2].EndsWith(".dev", StringComparison.Ordinal))) {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }
            if (parts.Length < 4 || parts[0] != "" || !parts[2].EndsWith(".dev", StringComparison.Ordinal)) {
                await RunPipelineAsync(context, remaining);
                return;
            }
            var moduleId = parts[1];
            var version = parts[2][..^4];
            if (!Services.ModuleIndexBuilder.IsValidVersion(version) ||
                parts.Skip(3).SkipLast(parts[^1] == "" ? 1 : 0).Any(part => part is "" or "." or ".." || part.Contains('\\'))) {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }
            if (!TryGetModuleDirectory(moduleId, out var moduleDirectory)) {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }
            try {
                var manifest = FindDescriptor(moduleDirectory);
                if (manifest == null || (await Services.ModuleIndexBuilder.ReadManifestAsync(manifest, context.RequestAborted)).Version != version) {
                    context.Response.StatusCode = StatusCodes.Status404NotFound;
                    return;
                }
            } catch (Exception exception) when (exception is InvalidOperationException or IOException or UnauthorizedAccessException) {
                context.Response.StatusCode = StatusCodes.Status500InternalServerError;
                return;
            }
            var translatedPath = "/" + moduleId + "/" + string.Join('/', parts.Skip(3));

            // translate the versioned request to the physical development resource path
            if (!IsSafeResourcePath(translatedPath)) {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }
            await RunPipelineAsync(context, new PathString(translatedPath));
        }

        // private methods
        private async Task RunPipelineAsync(HttpContext context, PathString mapped) {
            // Keep rewrites local even when a file is missing or processing throws.
            var original = context.Request.Path;
            context.Items[mRequestPathsKey] = (original, mapped);
            context.Request.Path = mapped;
            try {
                await mPipeline(context);
            } finally {
                context.Request.Path = original;
                context.Items.Remove(mRequestPathsKey);
            }
        }
        private async Task<bool> TryServeModuleIndexAsync(HttpContext context, PathString remaining) {
            if (!HttpMethods.IsGet(context.Request.Method) && !HttpMethods.IsHead(context.Request.Method)) return false;
            var parts = (remaining.Value ?? "").Split('/', StringSplitOptions.None);
            if (parts.Length != 3 || parts[0] != "" || parts[2] != "index.json") return false;
            if (!TryGetModuleDirectory(parts[1], out var moduleDirectory)) {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return true;
            }
            try {
                var manifest = FindDescriptor(moduleDirectory);
                if (manifest == null) {
                    context.Response.StatusCode = StatusCodes.Status404NotFound;
                    return true;
                }
                var bytes = Encoding.UTF8.GetBytes(await mIndexBuilder.BuildAsync(manifest, context.RequestAborted));
                SetNoCacheHeaders(context.Response);
                context.Response.ContentType = "application/json";
                context.Response.ContentLength = bytes.Length;
                if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.Body.WriteAsync(bytes, context.RequestAborted);
            } catch (Exception exception) when (exception is InvalidOperationException or IOException or UnauthorizedAccessException) {
                context.Response.StatusCode = StatusCodes.Status500InternalServerError;
            }
            return true;
        }
        private async Task<bool> TryServeRepositoryIndexAsync(HttpContext context, PathString remaining) {
            if (!HttpMethods.IsGet(context.Request.Method) && !HttpMethods.IsHead(context.Request.Method)) return false;
            if (remaining.Value != "/index.json") return false;
            try {
                // generate the repository module catalog on demand
                var bytes = Encoding.UTF8.GetBytes(await mRepositoryIndexBuilder.BuildAsync(mPhysicalPath, context.RequestAborted, IsContained));
                SetNoCacheHeaders(context.Response);
                context.Response.ContentType = "application/json";
                context.Response.ContentLength = bytes.Length;
                if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.Body.WriteAsync(bytes, context.RequestAborted);
            } catch (Exception exception) when (exception is InvalidOperationException or IOException or UnauthorizedAccessException) {
                context.Response.StatusCode = StatusCodes.Status500InternalServerError;
            }
            return true;
        }
        private bool TryGetModuleDirectory(string moduleId, out string moduleDirectory) {
            moduleDirectory = "";
            if (!Services.ModuleIds.IsValid(moduleId)) return false;
            var candidate = Path.GetFullPath(Path.Combine(mPhysicalPath, moduleId));
            if (!Directory.Exists(candidate) || !IsContained(candidate)) return false;
            moduleDirectory = candidate;
            return true;
        }
        private string? FindDescriptor(string directory) {
            var descriptor = Services.ModuleIndexBuilder.FindManifest(directory);
            return descriptor != null && IsContained(descriptor) ? descriptor : null;
        }
        private static void SetNoCacheHeaders(HttpResponse response) {
            response.Headers.CacheControl = "no-cache, no-store, must-revalidate";
            response.Headers.Pragma = "no-cache";
            response.Headers.Expires = "0";
        }
        private static bool TryGetDescriptorKind(string relativePath, out Services.DescriptorKind kind) {
            // route all descriptor extensions through one enrichment path
            var fileName = relativePath[(relativePath.LastIndexOf('/') + 1)..];
            if (!fileName.Equals(Services.ManifestFileNames.Json, StringComparison.OrdinalIgnoreCase) &&
                !fileName.Equals(Services.ManifestFileNames.Jsonc, StringComparison.OrdinalIgnoreCase)) {
                kind = default;
                return false;
            }
            kind = Services.DescriptorClassifier.GetKind(relativePath);
            return true;
        }
        private static bool IsInside(string path, string root) {
            var comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
            root = Path.GetFullPath(root) .TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            path = Path.GetFullPath(path) .TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            return path.StartsWith(root, comparison);
        }
        private bool IsContained(string path) {
            // Account for links in parent directories as well as a link at the requested entry.
            var item = Directory.Exists(path) ? (FileSystemInfo)new DirectoryInfo(path) : new FileInfo(path);
            return IsInside(path, mPhysicalPath) && IsInside(ServerConfigurationContext.ResolveLinks(item), mPhysicalPath);
        }
        private bool IsSafeResourcePath(string relativePath) {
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
                return IsContained(Path.Combine(mPhysicalPath, relativePath.TrimStart('/')));
            } catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException) {
                return false;
            }
        }


        
    }
}
