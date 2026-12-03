
using System.Text;
using Microsoft.Extensions.Hosting;

using Microsoft.AspNetCore.Http;

namespace DProjects.XShell.Middlewares {
    public sealed class DevelopmentMiddleware {

        // options
        public sealed class Options {
            public string Directory { get; init; } = "";
            public string? Id { get; init; }
            public string? Label { get; init; }
            public string? Description { get; init; }
            public string? Author { get; init; }
            public string? Website { get; init; }
            public string? Icon { get; init; }
            public string[]? Tags { get; init; }
        }


        // vars
        private readonly Func<HttpContext, PathString, Task> mServePhysicalFiles;
        private readonly PhysicalFilePipeline mFiles;
        private readonly Options mOptions;
        private readonly Services.ModuleIndexBuilder mIndexBuilder = new();
        private readonly Services.RepositoryIndexBuilder mRepositoryIndexBuilder = new();


        // ctor
        public DevelopmentMiddleware(RequestDelegate next, IServiceProvider services, Options options, IHostEnvironment environment,
            IHostApplicationLifetime lifetime, ServerConfigurationContext? configuration = null) {
            mOptions = options;
            mFiles = new PhysicalFilePipeline(options.Directory, environment, configuration);
            mServePhysicalFiles = mFiles.Build(services, next, lifetime, SetNoCacheHeaders);
        }

        // methods
        public async Task InvokeAsync(HttpContext context) {
            // Validate the public path and handle indexes before resolving generation URLs.
            var requestPath = context.Request.Path;
            if (!mFiles.CheckPath(context, requestPath)) return;
            var relativePath = requestPath.Value ?? "";
            var canGenerate = HttpMethods.IsGet(context.Request.Method) || HttpMethods.IsHead(context.Request.Method);
            if (canGenerate && await TryServeRepositoryIndexAsync(context, relativePath)) return;
            var parts = relativePath.Split('/', StringSplitOptions.None);
            if (canGenerate && await TryServeModuleIndexAsync(context, parts)) return;

            // Process authored resources using the resolved path. The static pipeline owns any request rewrite.
            var resourcePath = await ResolveResourcePathAsync(context, relativePath, parts);
            if (resourcePath == null) return;
            if (canGenerate && (await TryServeManifestAsync(context, resourcePath) || await TryServeCompiledResourceAsync(context, resourcePath))) return;
            await mServePhysicalFiles(context, new PathString(resourcePath));
        }

        // methods (private)
        private async ValueTask<string?> ResolveResourcePathAsync(HttpContext context, string relativePath, string[] parts) {
            // Only a generation segment triggers development translation.
            if (parts.Length < 3 || !parts[2].Contains(".dev", StringComparison.Ordinal)) return relativePath;
            if (parts.Length < 4 || !parts[2].EndsWith(".dev", StringComparison.Ordinal)) {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return null;
            }
            if (parts[0] != "") return relativePath;

            // Require a valid module, a version matching its descriptor, and a contained target.
            var moduleId = parts[1];
            var version = parts[2][..^4];
            if (!Services.ModuleIndexBuilder.IsValidVersion(version) ||
                parts.Skip(3).SkipLast(parts[^1] == "" ? 1 : 0).Any(part => part is "" or "." or ".." || part.Contains('\\')) ||
                !TryGetModuleDirectory(moduleId, out var moduleDirectory)) {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return null;
            }
            try {
                var manifest = FindDescriptor(moduleDirectory);
                if (manifest == null || (await Services.ModuleIndexBuilder.ReadManifestAsync(manifest, context.RequestAborted)).Version != version) {
                    context.Response.StatusCode = StatusCodes.Status404NotFound;
                    return null;
                }
            } catch (Exception exception) when (exception is InvalidOperationException or IOException or UnauthorizedAccessException) {
                context.Response.StatusCode = StatusCodes.Status500InternalServerError;
                return null;
            }

            var translated = "/" + moduleId + "/" + string.Join('/', parts.Skip(3));
            return mFiles.CheckPath(context, new PathString(translated)) ? translated : null;
        }
        private async Task<bool> TryServeManifestAsync(HttpContext context, string relativePath) {
            // Both descriptor extensions use the same authored manifest and generated inventory.
            if (!TryGetDescriptorKind(relativePath, out var descriptorKind)) return false;
            var requestedFile = Path.GetFullPath(Path.Combine(mFiles.DirectoryPath, relativePath.TrimStart('/')));
            var directory = Path.GetDirectoryName(requestedFile) ?? "";
            if (!ServerConfigurationContext.IsInside(directory, mFiles.DirectoryPath) || !Directory.Exists(directory)) {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return true;
            }
            var descriptorPath = FindDescriptor(directory);
            if (descriptorPath == null) return false;

            var json = await new Services.DescriptorInventory().CreateJsonAsync(descriptorPath, descriptorKind, context.RequestAborted);
            await WriteGeneratedResponseAsync(context, json, "application/json");
            return true;
        }
        private async Task<bool> TryServeCompiledResourceAsync(HttpContext context, string relativePath) {
            // Restrict compilation to supported extensions.
            if (!relativePath.EndsWith(".js", StringComparison.OrdinalIgnoreCase) &&
                !relativePath.EndsWith(".html", StringComparison.OrdinalIgnoreCase) &&
                !relativePath.EndsWith(".css", StringComparison.OrdinalIgnoreCase)) return false;

            // Resolve the actual source, including HTML components requested as JavaScript.
            var file = Path.GetFullPath(Path.Combine(mFiles.DirectoryPath, relativePath.TrimStart('/')));
            var extension = Path.GetExtension(file);
            if (!mFiles.Contains(file) || extension.Equals(".html")) {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return true;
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
                    return true;
                }
            } else if (!File.Exists(file)) {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return true;
            }

            // The nearest descriptor determines whether this is an authored module resource.
            string? moduleJson = null;
            for (var directory = Path.GetDirectoryName(file); directory != null && ServerConfigurationContext.IsInside(directory, mFiles.DirectoryPath);
                directory = Path.GetDirectoryName(directory)) {
                var candidate = FindDescriptor(directory);
                if (candidate == null) continue;
                if (Services.DescriptorClassifier.GetKind(candidate) == Services.DescriptorKind.Module) moduleJson = candidate;
                break;
            }
            if (moduleJson == null) return false;

            // Preserve the compiler's error response independently of successful generated responses.
            Services.ModuleFileCompiler.FileContent compiled;
            try {
                compiled = await new Services.ModuleFileCompiler().CompileAsync(moduleJson, file, context.RequestAborted);
            } catch (Exception exception) when (!context.RequestAborted.IsCancellationRequested) {
                context.Response.StatusCode = StatusCodes.Status500InternalServerError;
                context.Response.ContentType = "text/plain; charset=utf-8";
                SetNoCacheHeaders(context.Response);
                await context.Response.WriteAsync(exception.ToString(), context.RequestAborted);
                return true;
            }

            await WriteGeneratedResponseAsync(context, compiled.Content, compiled.ContentType);
            return true;
        }
        private async Task<bool> TryServeModuleIndexAsync(HttpContext context, string[] parts) {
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
                var json = await mIndexBuilder.BuildAsync(manifest, context.RequestAborted);
                await WriteGeneratedResponseAsync(context, json, "application/json");
            } catch (Exception exception) when (exception is InvalidOperationException or IOException or UnauthorizedAccessException) {
                context.Response.StatusCode = StatusCodes.Status500InternalServerError;
            }
            return true;
        }
        private async Task<bool> TryServeRepositoryIndexAsync(HttpContext context, string relativePath) {
            if (relativePath != "/index.json") return false;
            try {
                // generate the repository module catalog on demand
                var metadata = new Services.RepositoryMetadata(mOptions.Id, mOptions.Label, mOptions.Description, mOptions.Author, mOptions.Website,
                    mOptions.Icon, mOptions.Tags);
                var json = await mRepositoryIndexBuilder.BuildAsync(mFiles.DirectoryPath, context.RequestAborted, mFiles.Contains, metadata);
                await WriteGeneratedResponseAsync(context, json, "application/json");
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
        private static async Task WriteGeneratedResponseAsync(HttpContext context, string content, string contentType) {
            // Use identical representation headers for GET and HEAD.
            var bytes = Encoding.UTF8.GetBytes(content);
            SetNoCacheHeaders(context.Response);
            context.Response.ContentType = contentType;
            context.Response.ContentLength = bytes.Length;
            if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.Body.WriteAsync(bytes, context.RequestAborted);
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
