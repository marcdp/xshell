using DProjects.Utils;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Net.Http.Headers;
using Microsoft.Extensions.Hosting;
using System.Text.RegularExpressions;

namespace DProjects.XShell.Middlewares {


    public sealed class TempMiddleware : IDisposable {

        // options
        public sealed class Options {
            public string Directory { get; init; } = "";
            public TimeSpan ExpirationTime { get; init; } = TimeSpan.FromHours(1);
            public long FileSizeLimit { get; init; } = 100 * 1024 * 1024;
            public bool PublishClientConfiguration { get; init; } = true;
        }

        // vars
        private static readonly HashSet<string> InlineContentTypes = new(StringComparer.OrdinalIgnoreCase) {"image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "text/plain", "application/pdf"};
        private readonly Options mOptions;
        private readonly string mStorageDirectory;
        private readonly FileExtensionContentTypeProvider mContentTypes = new();
        private readonly Timer mTimer;
        private readonly CancellationTokenRegistration mShutdown;

        // ctor
        public TempMiddleware(RequestDelegate next, Options options, IHostEnvironment environment, ServerConfigurationContext? configuration = null,
            IHostApplicationLifetime? lifetime = null) {
            // Validate and resolve storage settings independently of the selected application.
            mOptions = options;
            if (options.ExpirationTime <= TimeSpan.Zero) throw new ArgumentOutOfRangeException(nameof(options.ExpirationTime));
            if (options.FileSizeLimit <= 0) throw new ArgumentOutOfRangeException(nameof(options.FileSizeLimit));
            mStorageDirectory = ResolveStorageDirectory(options.Directory, configuration?.DirectoryPath ?? environment.ContentRootPath);

            // Keep the private configuration outside the storage tree and check directory writability.
            var directory = Directory.CreateDirectory(mStorageDirectory);
            if (configuration != null && IsInside(configuration.FilePath, ServerConfigurationContext.ResolveLinks(directory))) {
                throw new ArgumentException("Temporary storage must not contain the private server configuration file.", nameof(options.Directory));
            }
            using (new FileStream(Path.Combine(mStorageDirectory, Guid.NewGuid().ToString("N") + ".probe"), FileMode.CreateNew,
                FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose)) { }

            // Preserve the five-minute cleanup interval and stop it when the host shuts down.
            mTimer = new Timer(_ => RemoveExpiredFiles(DateTime.UtcNow), null, TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(5));
            mShutdown = lifetime?.ApplicationStopping.Register(mTimer.Dispose) ?? default;
        }
        public void Dispose() {
            mShutdown.Dispose();
            mTimer.Dispose(); 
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

        private static string ResolveStorageDirectory(string directory, string baseDirectory) {
            // Resolve physical paths only and keep provider URLs out of this option.
            ArgumentException.ThrowIfNullOrWhiteSpace(directory);
            var drivePath = OperatingSystem.IsWindows() && directory.Length > 2 && directory[1] == ':' && (directory[2] == '/' || directory[2] == '\\');
            if (directory.Contains("://", StringComparison.Ordinal) || (!drivePath && Regex.IsMatch(directory, @"\A[a-zA-Z][a-zA-Z0-9+.-]*:"))) {
                throw new ArgumentException("Expected a physical storage directory.", nameof(directory));
            }
            var absolute = Path.GetFullPath(directory, baseDirectory);
            if (absolute[Path.GetPathRoot(absolute)!.Length..].Split(Path.DirectorySeparatorChar)
                .Any(part => part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)) throw new ArgumentException("Invalid storage directory.", nameof(directory));
            return absolute;
        }


        // methods
        public static Dictionary<string, object?> GetClientConfiguration(string path, Options options) {
            // Publish the HTTP endpoint alone and let additional instances opt out.
            return options.PublishClientConfiguration
                ? new() { ["services.temp.options.url"] = string.IsNullOrEmpty(path) ? "/" : path }
                : new();
        }

        public async Task InvokeAsync(HttpContext context) {
            // Handle uploads at the mount itself, including its trailing-slash form.
            var path = context.Request.Path;
            if (HttpMethods.IsPost(context.Request.Method) && (!path.HasValue || path == "/")) {
                await PostAsync(context);
                return;
            }

            // route GET requests to the download handler
            if (HttpMethods.IsGet(context.Request.Method)) {
                await GetAsync(context, path);
                return;
            }

            context.Response.StatusCode = StatusCodes.Status405MethodNotAllowed;
        }


        // private methods
        private async Task PostAsync(HttpContext context) {
            // reject requests that are not form submissions (multipart/form-data)
            if (!context.Request.HasFormContentType) {
                context.Response.StatusCode = StatusCodes.Status415UnsupportedMediaType;
                return;
            }

            // read the form data from the request
            var form = await context.Request.ReadFormAsync(context.RequestAborted);

            // require exactly one uploaded file
            if (form.Files.Count != 1) {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                return;
            }

            // take the uploaded file and sanitize its filename
            var file = form.Files[0];

            // check file size limit
            if (file.Length > mOptions.FileSizeLimit) {
                context.Response.StatusCode = StatusCodes.Status413PayloadTooLarge;
                return;
            }

            var filename = GetFilename(file.FileName);

            // reject invalid filenames
            if (filename == null) {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                return;
            }
            // create a unique directory for this upload and compute the target file path
            var id = Guid.NewGuid().ToString("N");
            var directory = Path.Combine(mStorageDirectory, id);
            var filePath = Path.Combine(directory, filename);

            Directory.CreateDirectory(directory);

            // save the uploaded file to disk asynchronously
            await using (var output = new FileStream(filePath, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, true)) {
                await file.CopyToAsync(output, context.RequestAborted);
            }

            // respond with 201 Created and return the URL in the body
            context.Response.StatusCode = StatusCodes.Status201Created;

            // build the public URL for the saved file
            var url = $"temp:/{id}/{Uri.EscapeDataString(filename)}?size={file.Length}&type={MimeTypeUtils.GetMimeType(filename)}&hash={ComputeHash(filePath)}&expiration={System.DateTimeOffset.UtcNow.Add(mOptions.ExpirationTime).ToUnixTimeSeconds()}";
            context.Response.ContentType = "text/plain";
            await context.Response.WriteAsync(url, context.RequestAborted);
        }

        private string ComputeHash(string filePath) {
            // compute SHA256 hash of the file for integrity verification
            using var sha256 = System.Security.Cryptography.SHA256.Create();
            using var stream = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read);
            var hashBytes = sha256.ComputeHash(stream);
            return Convert.ToHexString(hashBytes).ToLowerInvariant();
        }

        // handles GET requests: validates id/filename and streams the file back
        private async Task GetAsync(HttpContext context, PathString remaining) {
            // split the remaining path into expected [id, filename] segments
            var parts = (remaining.Value ?? "").Trim('/').Split('/', StringSplitOptions.RemoveEmptyEntries);

            // validate expected format: {id}/{filename} where id is a GUID
            if (parts.Length != 2 || !Guid.TryParse(parts[0], out System.Guid _)) {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }

            // sanitize the filename extracted from the URL
            var filename = GetFilename(Uri.UnescapeDataString(parts[1]));

            // if filename invalid, return 404
            if (filename == null) {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }
            // compose the physical paths for the stored file
            var directory = Path.Combine(mStorageDirectory, parts[0]);
            var filePath = Path.Combine(directory, filename);

            // ensure the file exists and the path does not escape the intended directory
            if (!IsInside(filePath, directory) || !File.Exists(filePath) || new DirectoryInfo(directory).LinkTarget != null || new FileInfo(filePath).LinkTarget != null) {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }
            // determine the response content type for the filename
            if (!mContentTypes.TryGetContentType(filename, out var contentType)) {
                contentType = "application/octet-stream";
            }
            // get file info to set Content-Length
            var info = new FileInfo(filePath);

            context.Response.ContentType = contentType;
            context.Response.ContentLength = info.Length;

            // restrict inline rendering to the explicit preview types
            var inline = InlineContentTypes.Contains(contentType);
            var disposition = new ContentDispositionHeaderValue(inline ? "inline" : "attachment");
            if (!inline) {
                disposition.FileName = filename;
                disposition.FileNameStar = filename;
            }
            context.Response.Headers[HeaderNames.ContentDisposition] = disposition.ToString();
            context.Response.Headers["X-Content-Type-Options"] = "nosniff";

            // open the file and stream it to the response body
            await using var stream = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, FileOptions.Asynchronous | FileOptions.SequentialScan);

            // copy
            await stream.CopyToAsync(context.Response.Body, context.RequestAborted);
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
        private static bool IsInside(string path, string root) {
            // use case-insensitive comparison on Windows
            var comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
            // normalize both paths and ensure root ends with a directory separator
            root = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            path = Path.GetFullPath(path);
            // confirm path starts with the normalized root
            return path.StartsWith(root, comparison);
        }


    }

}
