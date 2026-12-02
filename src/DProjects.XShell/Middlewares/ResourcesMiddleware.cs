
using System.Text;
using Microsoft.Extensions.Hosting;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;

namespace DProjects.XShell.Middlewares {
    public sealed class ResourcesMiddleware {

        // options
        public sealed class Options {
            public string Directory { get; init; } = "";
        }


        // vars
        private readonly Func<HttpContext, PathString, Task> mPipeline;
        private readonly PhysicalFilePipeline mFiles;
        private readonly Services.ModuleIndexBuilder mIndexBuilder = new();
        private readonly Services.RepositoryIndexBuilder mRepositoryIndexBuilder = new();


        // ctor
        public ResourcesMiddleware(RequestDelegate next, IServiceProvider services, Options options, IHostEnvironment environment,
            IHostApplicationLifetime lifetime, ServerConfigurationContext? configuration = null) {
            mFiles = new PhysicalFilePipeline(options.Directory, environment, configuration);
            var physicalPath = mFiles.DirectoryPath;

            // create inner middleware pipeline
            var app = new ApplicationBuilder(services);

            // serve self-contained generated descriptors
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
                if (!ServerConfigurationContext.IsInside(descriptorDirectory, physicalPath)) {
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

            // compile module resources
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
                if (!mFiles.Contains(file)) {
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
                    if (!jsExists && htmlExists && mFiles.Contains(htmlFile)) {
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
                while (!string.IsNullOrEmpty(directory) && ServerConfigurationContext.IsInside(directory, physicalPath)) {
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

                // return response
                var bytes = Encoding.UTF8.GetBytes(fileContent.Content);
                SetNoCacheHeaders(context.Response);
                context.Response.ContentType = fileContent.ContentType;
                context.Response.ContentLength = bytes.Length;
                if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.Body.WriteAsync(bytes, context.RequestAborted);
            });

            mPipeline = mFiles.Build(app, next, lifetime, SetNoCacheHeaders);
        }


        // methods
        public async Task InvokeAsync(HttpContext context) {
            // Validate the local request path before inspecting repository content.
            var remaining = context.Request.Path;
            if (!mFiles.CheckPath(context, remaining)) return;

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
                await mPipeline(context, remaining);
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
            // Translate the versioned URL locally while retaining the public URL for redirects.
            var translated = new PathString("/" + moduleId + "/" + string.Join('/', parts.Skip(3)));
            if (mFiles.CheckPath(context, translated)) await mPipeline(context, translated);
        }

        // private methods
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
                var bytes = Encoding.UTF8.GetBytes(await mRepositoryIndexBuilder.BuildAsync(mFiles.DirectoryPath, context.RequestAborted, mFiles.Contains));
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
            var candidate = Path.GetFullPath(Path.Combine(mFiles.DirectoryPath, moduleId));
            if (!Directory.Exists(candidate) || !mFiles.Contains(candidate)) return false;
            moduleDirectory = candidate;
            return true;
        }
        private string? FindDescriptor(string directory) {
            var descriptor = Services.ModuleIndexBuilder.FindManifest(directory);
            return descriptor != null && mFiles.Contains(descriptor) ? descriptor : null;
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
    }
}
