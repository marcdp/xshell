using System.Security.Cryptography;
using DProjects.Utils;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.OpenApi;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.Hosting;
using Microsoft.Net.Http.Headers;
using Microsoft.OpenApi;

namespace DProjects.XShell.Endpoints {


    // Serves temporary file uploads and downloads and expires stored files.
    [OpenApiMetadata("Temporary Files API", "1.0.0", Description = "Upload temporary files and download them using the identifiers returned by the upload operation.")]
    public sealed class TempEndpoint : IEndpoint, IDisposable {

        // inner classes
        public sealed class Options {
            public string Directory { get; init; } = "";
            public TimeSpan ExpirationTime { get; init; } = TimeSpan.FromHours(1);
            public long FileSizeLimit { get; init; } = 100 * 1024 * 1024;
        }

        // fields
        private static readonly HashSet<string> InlineContentTypes = new(StringComparer.OrdinalIgnoreCase) {"image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "text/plain", "application/pdf"};
        private readonly Options mOptions;
        private readonly string mStorageDirectory;
        private readonly FileExtensionContentTypeProvider mContentTypes = new();
        private readonly Timer mTimer;
        private readonly CancellationTokenRegistration mShutdown;

        // ctor
        public TempEndpoint(Options options, IHostEnvironment environment, ServerConfigurationContext? configuration = null,
            IHostApplicationLifetime? lifetime = null) {
            mOptions = options;
            if (options.ExpirationTime <= TimeSpan.Zero) throw new ArgumentOutOfRangeException(nameof(options.ExpirationTime));
            if (options.FileSizeLimit <= 0) throw new ArgumentOutOfRangeException(nameof(options.FileSizeLimit));
            // Resolve storage relative to the server configuration when one is available.
            mStorageDirectory = PhysicalPaths.ResolvePhysicalDirectory(options.Directory, configuration?.DirectoryPath ?? environment.ContentRootPath);

            // Keep the private configuration outside the storage tree and check directory writability.
            var directory = Directory.CreateDirectory(mStorageDirectory);
            if (configuration != null && (PhysicalPaths.IsInside(configuration.SelectedPath, mStorageDirectory) ||
                PhysicalPaths.IsInside(configuration.FilePath, PhysicalPaths.ResolveLinks(directory)))) {
                throw new ServerConfigurationException("Temporary storage must not contain the private server configuration file.");
            }
            using (new FileStream(Path.Combine(mStorageDirectory, Guid.NewGuid().ToString("N") + ".probe"), FileMode.CreateNew,
                FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose)) { }

            // Preserve the five-minute cleanup interval and stop it when the host shuts down.
            mTimer = new Timer(_ => RemoveExpiredFiles(DateTime.UtcNow), null, TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(5));
            mShutdown = lifetime?.ApplicationStopping.Register(mTimer.Dispose) ?? default;
        }

        // methods
        public void Dispose() {
            // Unregister the shutdown callback and wait for any active cleanup to finish.
            mShutdown.Dispose();
            mTimer.DisposeAsync().AsTask().GetAwaiter().GetResult();
        }
        internal void RemoveExpiredFiles(DateTime now) {
            // Expire only GUID upload directories and leave links untouched.
            try {
                foreach (var directory in new DirectoryInfo(mStorageDirectory).EnumerateDirectories()) {
                    if (!Guid.TryParse(directory.Name, out _) || directory.LinkTarget != null) continue;
                    if (directory.CreationTimeUtc.Add(mOptions.ExpirationTime) < now) {
                        try {
                            directory.Delete(recursive: true);
                        } catch { }
                    }
                }
            } catch { }
        }
        public static Dictionary<string, object?> GetClientConfiguration(string path, Options options) {
            // Publish the configured HTTP endpoint.
            return new() { ["services.temp.options.url"] = string.IsNullOrEmpty(path) ? "/" : path };
        }
        public void Map(IEndpointRouteBuilder endpoints) {
            // Map the upload and download operations with their response metadata.
            endpoints.MapPost("", UploadAsync)
                .WithSummary("Upload a temporary file")
                .WithDescription($"Send exactly one file of up to {mOptions.FileSizeLimit} bytes. The file field may have any name. Success returns a plain-text temp:/ URI.")
                .Produces<string>(StatusCodes.Status201Created, "text/plain")
                .Produces(StatusCodes.Status413PayloadTooLarge)
                .Produces(StatusCodes.Status415UnsupportedMediaType)
                .AddOpenApiOperationTransformer(DescribeMultipartUpload);
            endpoints.MapGet("/{id}/{filename}", Download)
                .WithSummary("Download a temporary file")
                .Produces(StatusCodes.Status200OK, contentType: "application/octet-stream")
                .AddOpenApiOperationTransformer(DescribeBinaryDownload);

            // Keep the mount's legacy 404 and 405 responses for unmatched URLs, ahead of the SPA fallback.
            endpoints.MapGet("/{**path}", () => TypedResults.NotFound()).WithOrder(int.MaxValue - 1).ExcludeFromDescription();
            endpoints.MapFallback("/{**path}", () => TypedResults.StatusCode(StatusCodes.Status405MethodNotAllowed)).ExcludeFromDescription();
        }

        // methods private
        private async Task<Results<ContentHttpResult, BadRequest, StatusCodeHttpResult>> UploadAsync(HttpRequest request, CancellationToken cancellationToken) {
            // Read the full form to enforce the one-file limit regardless of field name.
            if (!request.HasFormContentType) return TypedResults.StatusCode(StatusCodes.Status415UnsupportedMediaType);
            IFormCollection form;
            try {
                form = await request.ReadFormAsync(cancellationToken);
            } catch (InvalidDataException) {
                return TypedResults.BadRequest();
            }
            if (form.Files.Count != 1) return TypedResults.BadRequest();
            var file = form.Files[0];
            if (file.Length > mOptions.FileSizeLimit) return TypedResults.StatusCode(StatusCodes.Status413PayloadTooLarge);
            var filename = GetFilename(file.FileName);
            if (filename == null) return TypedResults.BadRequest();

            // Save and hash the file, removing incomplete uploads if writing or hashing fails.
            var id = Guid.NewGuid().ToString("N");
            var directory = Path.Combine(mStorageDirectory, id);
            var filePath = Path.Combine(directory, filename);
            Directory.CreateDirectory(directory);
            string hash;
            try {
                await using (var output = new FileStream(filePath, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, true)) {
                    await file.CopyToAsync(output, cancellationToken);
                }
                await using var input = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, FileOptions.Asynchronous | FileOptions.SequentialScan);
                hash = Convert.ToHexStringLower(await SHA256.HashDataAsync(input, cancellationToken));
            } catch {
                try { Directory.Delete(directory, recursive: true); } catch { }
                throw;
            }

            // Return the logical URI as plain text with no HTTP Location header.
            var url = $"temp:/{id}/{Uri.EscapeDataString(filename)}?size={file.Length}&type={MimeTypeUtils.GetMimeType(filename)}&hash={hash}&expiration={DateTimeOffset.UtcNow.Add(mOptions.ExpirationTime).ToUnixTimeSeconds()}";
            return TypedResults.Text(url, "text/plain", statusCode: StatusCodes.Status201Created);
        }
        private Results<FileStreamHttpResult, NotFound> Download(string id, string filename, HttpResponse response) {
            // Route values already contain the decoded path. Validate the storage directory and basename.
            var basename = GetFilename(filename);
            if (!Guid.TryParse(id, out _) || basename == null) return TypedResults.NotFound();

            var directory = Path.Combine(mStorageDirectory, id);
            var filePath = Path.Combine(directory, basename);
            if (!PhysicalPaths.IsStrictlyInside(filePath, directory) || !File.Exists(filePath) ||
                new DirectoryInfo(directory).LinkTarget != null || new FileInfo(filePath).LinkTarget != null) {
                return TypedResults.NotFound();
            }

            // Restrict inline rendering to the explicit preview types.
            if (!mContentTypes.TryGetContentType(basename, out var contentType)) {
                contentType = "application/octet-stream";
            }
            var inline = InlineContentTypes.Contains(contentType);
            var disposition = new ContentDispositionHeaderValue(inline ? "inline" : "attachment");
            if (!inline) {
                disposition.FileName = basename;
                disposition.FileNameStar = basename;
            }
            response.Headers[HeaderNames.ContentDisposition] = disposition.ToString();
            response.Headers["X-Content-Type-Options"] = "nosniff";

            // Let the file result stream the response, observe request cancellation and dispose the stream.
            var stream = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, FileOptions.Asynchronous | FileOptions.SequentialScan);
            return TypedResults.File(stream, contentType);
        }
        private static Task DescribeMultipartUpload(OpenApiOperation operation, OpenApiOperationTransformerContext context, CancellationToken cancellationToken) {
            // Supply a conventional file field for clients while the handler accepts any field name.
            operation.RequestBody = new OpenApiRequestBody {
                Required = true,
                Content = new Dictionary<string, OpenApiMediaType> {
                    ["multipart/form-data"] = new() {
                        Schema = new OpenApiSchema {
                            Type = JsonSchemaType.Object,
                            Required = new HashSet<string> { "file" },
                            Properties = new Dictionary<string, IOpenApiSchema> { ["file"] = BinarySchema() }
                        }
                    }
                }
            };
            return Task.CompletedTask;
        }
        private static Task DescribeBinaryDownload(OpenApiOperation operation, OpenApiOperationTransformerContext context, CancellationToken cancellationToken) {
            // Describe the stream regardless of the media type selected from the filename.
            if (operation.Responses?.TryGetValue("200", out var result) == true && result is OpenApiResponse response) {
                response.Content = new Dictionary<string, OpenApiMediaType> {
                    ["application/octet-stream"] = new() { Schema = BinarySchema() },
                    ["*/*"] = new() { Schema = BinarySchema() }
                };
            }
            return Task.CompletedTask;
        }
        private static OpenApiSchema BinarySchema() {
            // Describe uploaded bytes as a binary payload in API Explorer.
            return new() { Type = JsonSchemaType.String, Format = "binary" };
        }
        private static string? GetFilename(string filename) {
            // sanitize the filename to prevent directory traversal and invalid characters
            if (String.IsNullOrWhiteSpace(filename)) return null;
            filename = filename.Replace('\\', '/');
            filename = filename[(filename.LastIndexOf('/') + 1)..];
            if (filename is "" or "." or "..") return null;
            if (filename.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return null;
            return filename;
        }
    }

}
