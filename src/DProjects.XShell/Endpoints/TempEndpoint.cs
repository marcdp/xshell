using System.Buffers;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using DProjects.Utils;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.OpenApi;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.Hosting;
using Microsoft.Net.Http.Headers;
using Microsoft.OpenApi;

namespace DProjects.XShell.Endpoints {

    // Persists temporary upload sessions and publishes completed files for download.
    [OpenApiMetadata("Temporary Files API", TempEndpoint.ProtocolVersion, Description = "Upload temporary files in raw binary parts, complete them, and download the published files.")]
    public sealed class TempEndpoint : IEndpoint, IDisposable {

        // inner classes
        public sealed class Options {
            public string Name { get; init; } = "default";
            public string Directory { get; init; } = "";
            public TimeSpan ExpirationTime { get; init; } = TimeSpan.FromHours(1);
            public long FileSizeLimit { get; init; } = 1 * 1024 * 1024 * 1024;
            public int PartSizeLimit { get; init; } = 4 * 1024 * 1024;
        }
        private sealed record CapabilitiesResponse(string ProtocolVersion, long FileSizeLimit, int PartSizeLimit, double ExpirationTime, int MaxParts);
        private sealed record InitializeRequest {
            public required string Filename { get; init; }
            public required long Size { get; init; }
            public required int PartSize { get; init; }
        }
        private sealed record InitializeResponse(string Id, int PartSize, int PartCount, long Expiration);
        private sealed record StatusResponse(string Filename, long Size, int PartSize, int PartCount, List<int> AcceptedParts,
            long AcceptedBytes, long Expiration, string State);
        private sealed record Publication(string Id, string Hash, DateTimeOffset ExpiresAt);
        private sealed record Manifest(string Filename, string OriginalFilename, long Size, int PartSize, int PartCount, DateTimeOffset ExpiresAt, Publication? Result = null);

        // fields
        private const string ProtocolVersion = "2.0.0";
        internal const string UploadDirectoryName = ".uploads";
        private const string UploadHeader = "X-Upload-Id";
        private const string JsonType = "application/json";
        private const string BinaryType = "application/octet-stream";
        private const string ManifestName = "manifest.json";
        private const string ContentDirectory = "content";
        private const string ExpirationName = "expiration";
        private const int JsonLimit = 8192;
        private const int MaxParts = 10000;
        private const int MaxPendingSessions = 128;
        private const int MaxSessions = 1024;
        private const int BufferSize = 65536;
        private static readonly Regex ProviderName = new(@"\A[A-Za-z0-9_-]{1,128}\z", RegexOptions.CultureInvariant);
        private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web) { NumberHandling = JsonNumberHandling.Strict };
        private static readonly HashSet<string> InlineContentTypes = new(StringComparer.OrdinalIgnoreCase) {"image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "text/plain", "application/pdf"};
        private readonly Options mOptions;
        private readonly string mStorageDirectory;
        private readonly string mUploadDirectory;
        private readonly long mStagingBudget;
        private readonly int mRequestPartLimit;
        private readonly object mInitialization = new();
        private readonly SemaphoreSlim mOperations = new(32);
        private readonly SemaphoreSlim mPublication = new(1);
        private readonly SemaphoreSlim[] mSessionLocks = Enumerable.Range(0, 64).Select(_ => new SemaphoreSlim(1)).ToArray();
        private readonly FileExtensionContentTypeProvider mContentTypes = new();
        private readonly Timer mTimer;
        private readonly CancellationTokenRegistration mShutdown;

        // ctor
        public TempEndpoint(Options options, IHostEnvironment environment, ServerConfigurationContext? configuration = null,
            IHostApplicationLifetime? lifetime = null) {
            ValidateName(options.Name);
            mOptions = options;
            if (options.ExpirationTime <= TimeSpan.Zero || options.ExpirationTime > TimeSpan.FromDays(3650))
                throw new ArgumentOutOfRangeException(nameof(options.ExpirationTime));
            if (options.PartSizeLimit <= 0) throw new ArgumentOutOfRangeException(nameof(options.PartSizeLimit));
            if (options.FileSizeLimit <= 0 || CountParts(options.FileSizeLimit, options.PartSizeLimit) > MaxParts)
                throw new ArgumentOutOfRangeException(nameof(options.FileSizeLimit));
            mStagingBudget = Math.Max(options.FileSizeLimit, 1024L * 1024 * 1024);

            // Resolve storage relative to the configuration and protect the private configuration file.
            var path = PhysicalPaths.ResolvePhysicalDirectory(options.Directory, configuration?.DirectoryPath ?? environment.ContentRootPath);
            var directory = Directory.CreateDirectory(path);
            mStorageDirectory = PhysicalPaths.ResolveLinks(directory);
            if (configuration != null && (PhysicalPaths.IsInside(configuration.SelectedPath, path) ||
                PhysicalPaths.IsInside(configuration.FilePath, mStorageDirectory))) {
                throw new ServerConfigurationException("Temporary storage must not contain the private server configuration file.");
            }
            using (new FileStream(Path.Combine(mStorageDirectory, Guid.NewGuid().ToString("N") + ".probe"), FileMode.CreateNew,
                FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose)) { }
            mUploadDirectory = Path.Combine(mStorageDirectory, UploadDirectoryName);
            if (IsLink(new DirectoryInfo(mUploadDirectory))) throw new IOException("Temporary upload storage must be a physical directory.");
            Directory.CreateDirectory(mUploadDirectory);

            // Recover existing sessions before mapping routes and honor prior negotiations after reconfiguration.
            RemoveExpiredFiles(DateTime.UtcNow);
            mRequestPartLimit = options.PartSizeLimit;
            try {
                foreach (var session in EnumerateSessions()) {
                    var manifest = ReadManifest(session.FullName);
                    if (manifest != null && manifest.ExpiresAt > DateTimeOffset.UtcNow && !IsPublished(manifest))
                        mRequestPartLimit = Math.Max(mRequestPartLimit, manifest.PartSize);
                }
            } catch (Exception error) when (error is IOException or UnauthorizedAccessException) {
                throw new IOException("Unable to recover temporary upload storage.");
            }
            var interval = TimeSpan.FromMinutes(5);
            mTimer = new Timer(_ => RemoveExpiredFiles(DateTime.UtcNow), null, interval, interval);
            mShutdown = lifetime?.ApplicationStopping.Register(() => mTimer.Change(Timeout.Infinite, Timeout.Infinite)) ?? default;
        }

        // methods
        public void Dispose() {
            // Stop cleanup before releasing the synchronization resources owned by the endpoint.
            mShutdown.Dispose();
            mTimer.DisposeAsync().AsTask().GetAwaiter().GetResult();
            mOperations.Dispose();
            mPublication.Dispose();
            foreach (var gate in mSessionLocks) gate.Dispose();
        }
        internal void RemoveExpiredFiles(DateTime now) {
            // Serialize final-directory cleanup with publication and leave busy sessions for the next sweep.
            try {
                if (IsLink(new DirectoryInfo(mUploadDirectory))) return;
            } catch (IOException) {
                return;
            } catch (UnauthorizedAccessException) {
                return;
            }
            if (mPublication.Wait(0)) {
                try {
                    var retired = Path.Combine(mUploadDirectory, ".expired");
                    DeleteDirectory(retired);
                    foreach (var directory in new DirectoryInfo(mStorageDirectory).EnumerateDirectories()) {
                        if (!Guid.TryParse(directory.Name, out _) || IsLink(directory)) continue;
                        try {
                            if (ReadFinalExpiration(directory) >= now) continue;
                            Directory.Move(directory.FullName, retired);
                        } catch (IOException) { } catch (UnauthorizedAccessException) { }
                        // Remove the moved directory only after it has left the download namespace.
                        DeleteDirectory(retired);
                    }
                } catch (IOException) { } catch (UnauthorizedAccessException) { } finally {
                    mPublication.Release();
                }
            }

            // Recover or remove private sessions without racing writes or initialization.
            lock (mInitialization) {
                try {
                    foreach (var directory in EnumerateSessions()) {
                        var gate = SessionLock(directory.Name);
                        if (!gate.Wait(0)) continue;
                        try {
                            var manifest = ReadManifest(directory.FullName);
                            if (manifest == null || (manifest.Result?.ExpiresAt ?? manifest.ExpiresAt).UtcDateTime < now) {
                                DeleteSession(directory.FullName);
                            } else if (IsPublished(manifest)) {
                                ClearSessionFiles(directory.FullName);
                            } else {
                                ClearStaging(directory.FullName);
                                if (manifest.Result != null) {
                                    if (manifest.ExpiresAt.UtcDateTime < now) DeleteSession(directory.FullName);
                                    else WriteManifest(directory.FullName, manifest with { Result = null });
                                }
                            }
                        } catch (IOException) { } catch (UnauthorizedAccessException) { } finally {
                            gate.Release();
                        }
                    }
                } catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
        }
        public static Dictionary<string, object?> GetXShellConfiguration(string path, Options options) {
            // Publish only the named HTTP provider registration and its mount.
            ValidateName(options.Name);
            var providers = new Dictionary<string, object> {
                [options.Name] = new { implementation = "esm:x-temp:/providers/temp-http.js", options = new { url = string.IsNullOrEmpty(path) ? "/" : path } }
            };
            return new() { ["services"] = new { temp = new { options = new { providers } } } };
        }
        public void Map(IEndpointRouteBuilder endpoints) {
            // Advertise configured limits independently of upload sessions.
            endpoints.MapGet("/capabilities", GetCapabilities)
                .WithMetadata(new RequestSizeLimitAttribute(0))
                .WithSummary("Read temporary upload capabilities")
                .WithDescription("Return the upload protocol version and configured limits. Proxies and the service authorization policy may impose stricter limits.")
                .Produces<CapabilitiesResponse>();

            // Use native routing metadata so limits apply before authentication or body reads.
            endpoints.MapPost("/uploads", InitializeAsync)
                .WithMetadata(new RequestSizeLimitAttribute(JsonLimit))
                .WithSummary("Initialize a temporary upload")
                .WithDescription($"Declare a file of up to {mOptions.FileSizeLimit} bytes and request a part size. The server caps new parts at " +
                    $"{mOptions.PartSizeLimit} bytes and allows at most {MaxParts} parts. Sessions expire after {mOptions.ExpirationTime:c}. An ambiguous response may leave a session to expire.")
                .Produces<InitializeResponse>(201).Produces(400).Produces(413).Produces(415).Produces(503)
                .AddOpenApiOperationTransformer(DescribeInitialization);
            endpoints.MapGet("/uploads", StatusAsync)
                .WithMetadata(new RequestSizeLimitAttribute(0))
                .WithSummary("Read upload status")
                .WithDescription("List accepted parts and bytes for recovery after interrupted requests. States are pending and completed.")
                .Produces<StatusResponse>().Produces(400).Produces(404).Produces(413).Produces(503)
                .AddOpenApiOperationTransformer(DescribeCapability);
            // Kestrel charges HTTP/1.1 chunk framing to its native limit. The handler enforces the exact decoded length.
            var framingAllowance = Math.Max(4096, mRequestPartLimit / 64);
            endpoints.MapPut("/uploads/parts/{number}", PutPartAsync)
                .WithMetadata(new RequestSizeLimitAttribute((long)mRequestPartLimit + framingAllowance))
                .WithSummary("Upload or replace a part")
                .WithDescription("Send raw bytes for a one-based part number. Each part must have the negotiated length, except the final part, which holds the remainder. A valid retry replaces the part atomically.")
                .Produces(204).Produces(400).Produces(404).Produces(409).Produces(413).Produces(415).Produces(503)
                .AddOpenApiOperationTransformer(DescribePart);
            endpoints.MapPost("/uploads/complete", CompleteAsync)
                .WithMetadata(new RequestSizeLimitAttribute(0))
                .WithSummary("Complete a temporary upload")
                .WithDescription("Publish the file once all expected parts are present. Retry with the same capability to obtain the original temp:/ URI during finalized file retention.")
                .Produces<string>(201, "text/plain").Produces(400).Produces(404).Produces(409).Produces(413).Produces(503)
                .AddOpenApiOperationTransformer(DescribeCapability);
            endpoints.MapDelete("/uploads", CancelAsync)
                .WithMetadata(new RequestSizeLimitAttribute(0))
                .WithSummary("Cancel a pending upload")
                .WithDescription("Remove the pending session and parts. An absent session returns 404, and a published upload cannot be canceled.")
                .Produces(204).Produces(400).Produces(404).Produces(409).Produces(413).Produces(503)
                .AddOpenApiOperationTransformer(DescribeCapability);
            endpoints.MapGet("/{id}/{filename}", Download)
                .WithSummary("Download a temporary file")
                .Produces(200, contentType: BinaryType).Produces(404)
                .AddOpenApiOperationTransformer(DescribeBinaryDownload);

            // Keep the mount's 404 and 405 responses ahead of the SPA fallback.
            endpoints.MapGet("/{**path}", () => TypedResults.NotFound()).WithOrder(int.MaxValue - 1).ExcludeFromDescription();
            endpoints.MapFallback("/{**path}", () => TypedResults.StatusCode(405)).ExcludeFromDescription();
        }

        // methods private
        private static void ValidateName(string name) {
            // Require one safe segment for client configuration publication.
            if (name == null || name is "__proto__" or "prototype" or "constructor" || !ProviderName.IsMatch(name))
                throw new ServerConfigurationException("Expected a valid Temp provider name using letters, digits, underscores or hyphens.");
        }
        private Ok<CapabilitiesResponse> GetCapabilities(HttpResponse response) {
            // Keep configuration out of intermediary caches. The HTTP provider maintains its own bounded cache.
            response.Headers.CacheControl = "no-store";
            return TypedResults.Ok(new CapabilitiesResponse(ProtocolVersion, mOptions.FileSizeLimit, mOptions.PartSizeLimit,
                mOptions.ExpirationTime.TotalSeconds, MaxParts));
        }
        private Task<IResult> InitializeAsync(HttpRequest request, CancellationToken cancellationToken) {
            // Validate a bounded JSON request before reserving storage.
            return RunAsync(request, async () => {
                if (!request.HasJsonContentType()) return TypedResults.StatusCode(415);
                if (request.ContentLength > JsonLimit) return TypedResults.StatusCode(413);
                using var buffer = new MemoryStream();
                if (await CopyBytesAsync(request.Body, buffer, JsonLimit, null, cancellationToken) > JsonLimit)
                    return TypedResults.StatusCode(413);
                var input = JsonSerializer.Deserialize<InitializeRequest>(buffer.GetBuffer().AsSpan(0, (int)buffer.Length), JsonOptions);
                var filename = GetFilename(input?.Filename);
                if (input == null || filename == null || Encoding.UTF8.GetByteCount(input.Filename) > 1024 || input.Size < 0 || input.PartSize <= 0)
                    return TypedResults.BadRequest();
                if (input.Size > mOptions.FileSizeLimit) return TypedResults.StatusCode(413);

                // Negotiate part size and persist the session before returning the capability.
                var partSize = Math.Min(input.PartSize, mOptions.PartSizeLimit);
                var partCount = CountParts(input.Size, partSize);
                if (partCount > MaxParts) return TypedResults.BadRequest();
                lock (mInitialization) {
                    cancellationToken.ThrowIfCancellationRequested();
                    if (!CanReserve(input.Size)) return TypedResults.StatusCode(503);
                    string id, directory;
                    do {
                        id = RandomNumberGenerator.GetHexString(64, lowercase: true);
                        directory = Path.Combine(mUploadDirectory, id);
                    } while (Directory.Exists(directory) || File.Exists(directory) || IsLink(new DirectoryInfo(directory)));
                    var manifest = new Manifest(filename, input.Filename, input.Size, partSize, (int)partCount, DateTimeOffset.UtcNow.Add(mOptions.ExpirationTime));
                    Directory.CreateDirectory(directory);
                    try {
                        WriteManifest(directory, manifest);
                    } catch {
                        DeleteSession(directory);
                        throw;
                    }
                    return TypedResults.Json(new InitializeResponse(id, partSize, (int)partCount, manifest.ExpiresAt.ToUnixTimeSeconds()), statusCode: 201);
                }
            });
        }
        private Task<IResult> StatusAsync(HttpRequest request, CancellationToken cancellationToken) {
            // A completed session reports all its parts without retaining their files.
            return WithSessionAsync(request, false, (directory, manifest) => {
                var result = manifest.Result;
                var parts = result == null ? GetAcceptedParts(directory, manifest) : Enumerable.Range(1, manifest.PartCount).ToList();
                var bytes = result == null ? parts.Sum(number => PartLength(manifest, number)) : manifest.Size;
                var status = new StatusResponse(manifest.OriginalFilename, manifest.Size, manifest.PartSize, manifest.PartCount, parts, bytes,
                    (result?.ExpiresAt ?? manifest.ExpiresAt).ToUnixTimeSeconds(), result == null ? "pending" : "completed");
                return Task.FromResult<IResult>(TypedResults.Ok(status));
            }, cancellationToken);
        }
        private Task<IResult> PutPartAsync(string number, HttpRequest request, CancellationToken cancellationToken) {
            // Check the expected bounds before streaming into a private staging file.
            return WithSessionAsync(request, true, async (directory, manifest) => {
                if (manifest.Result != null) return TypedResults.Conflict();
                if (!int.TryParse(number, NumberStyles.None, CultureInfo.InvariantCulture, out var index) || index < 1 || index > manifest.PartCount)
                    return TypedResults.BadRequest();
                if (!MediaTypeHeaderValue.TryParse(request.ContentType, out var type) ||
                    !type.MediaType.Equals(BinaryType, StringComparison.OrdinalIgnoreCase)) return TypedResults.StatusCode(415);
                var expected = PartLength(manifest, index);
                if (request.ContentLength > expected) return TypedResults.StatusCode(413);
                if (request.ContentLength < expected) return TypedResults.BadRequest();
                var staging = Path.Combine(directory, "part.tmp");
                File.Delete(staging);
                try {
                    long length;
                    await using (var output = OpenOutput(staging)) {
                        length = await CopyBytesAsync(request.Body, output, expected, null, cancellationToken);
                        if (length == expected) output.Flush(flushToDisk: true);
                    }
                    if (length > expected) return TypedResults.StatusCode(413);
                    if (length != expected) return TypedResults.BadRequest();

                    // The old part remains available until a complete replacement is ready.
                    cancellationToken.ThrowIfCancellationRequested();
                    if (manifest.ExpiresAt <= DateTimeOffset.UtcNow) return TypedResults.NotFound();
                    File.Move(staging, PartPath(directory, index), overwrite: true);
                    return TypedResults.NoContent();
                } finally {
                    File.Delete(staging);
                }
            }, cancellationToken);
        }
        private Task<IResult> CompleteAsync(HttpRequest request, CancellationToken cancellationToken) {
            // Hold the session lock throughout consolidation and cap active copies across sessions.
            return WithSessionAsync(request, false, async (directory, manifest) => {
                if (manifest.Result != null) return CompletionResponse(manifest, manifest.Result);
                if (GetAcceptedParts(directory, manifest).Count != manifest.PartCount) return TypedResults.Conflict();
                await mPublication.WaitAsync(cancellationToken);
                var staging = Path.Combine(directory, "publish.tmp");
                try {
                    if (manifest.ExpiresAt <= DateTimeOffset.UtcNow) return TypedResults.NotFound();
                    DeleteDirectory(staging);
                    var content = Directory.CreateDirectory(Path.Combine(staging, ContentDirectory)).FullName;
                    using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
                    long total = 0;
                    await using (var output = OpenOutput(Path.Combine(content, manifest.Filename))) {
                        for (var number = 1; number <= manifest.PartCount; number++) {
                            var expected = PartLength(manifest, number);
                            await using var part = OpenInput(PartPath(directory, number));
                            var length = await CopyBytesAsync(part, output, expected, hash, cancellationToken);
                            if (length != expected) return TypedResults.Conflict();
                            total += length;
                        }
                        if (total != manifest.Size) return TypedResults.Conflict();
                        output.Flush(flushToDisk: true);
                    }

                    // Persist the receipt before the move. The final directory is the publication commit marker.
                    cancellationToken.ThrowIfCancellationRequested();
                    if (manifest.ExpiresAt <= DateTimeOffset.UtcNow) return TypedResults.NotFound();
                    string id, destination;
                    do {
                        id = Guid.NewGuid().ToString("N");
                        destination = Path.Combine(mStorageDirectory, id);
                    } while (Directory.Exists(destination) || File.Exists(destination) || IsLink(new DirectoryInfo(destination)));
                    var result = new Publication(id, Convert.ToHexStringLower(hash.GetHashAndReset()),
                        DateTimeOffset.UtcNow.Add(mOptions.ExpirationTime));
                    WriteDurable(Path.Combine(staging, ExpirationName), JsonSerializer.SerializeToUtf8Bytes(result.ExpiresAt, JsonOptions));
                    WriteManifest(directory, manifest with { Result = result });
                    Directory.Move(staging, destination);

                    // A cleanup error after publication leaves a valid receipt for the next sweep.
                    try { ClearSessionFiles(directory); } catch (IOException) { } catch (UnauthorizedAccessException) { }
                    return CompletionResponse(manifest, result);
                } finally {
                    try { DeleteDirectory(staging); } finally { mPublication.Release(); }
                }
            }, cancellationToken);
        }
        private Task<IResult> CancelAsync(HttpRequest request, CancellationToken cancellationToken) {
            // Remove pending session data only, leaving published files and receipts intact.
            return WithSessionAsync(request, false, (directory, manifest) => {
                if (manifest.Result != null) return Task.FromResult<IResult>(TypedResults.Conflict());
                DeleteSession(directory);
                return Task.FromResult<IResult>(TypedResults.NoContent());
            }, cancellationToken);
        }
        private async Task<IResult> RunAsync(HttpRequest request, Func<Task<IResult>> operation) {
            // Keep capability responses out of caches and prevent storage exception paths from reaching diagnostics.
            request.HttpContext.Response.Headers.CacheControl = "no-store";
            if (!mOperations.Wait(0)) return TypedResults.StatusCode(503);
            try {
                if (IsLink(new DirectoryInfo(mUploadDirectory))) return TypedResults.StatusCode(503);
                return await operation();
            } catch (Microsoft.AspNetCore.Http.BadHttpRequestException error) {
                return TypedResults.StatusCode(error.StatusCode);
            } catch (JsonException) {
                return TypedResults.BadRequest();
            } catch (IOException) {
                return TypedResults.StatusCode(503);
            } catch (UnauthorizedAccessException) {
                return TypedResults.StatusCode(503);
            } finally {
                mOperations.Release();
            }
        }
        private Task<IResult> WithSessionAsync(HttpRequest request, bool hasBody, Func<string, Manifest, Task<IResult>> operation,
            CancellationToken cancellationToken) {
            // Validate one capability and serialize operations on its private directory.
            return RunAsync(request, async () => {
                var ids = request.Headers[UploadHeader];
                if (ids.Count != 1 || !IsHexId(ids[0])) return TypedResults.BadRequest();
                if (!hasBody && (request.ContentLength > 0 || await request.Body.ReadAsync(new byte[1], cancellationToken) != 0))
                    return TypedResults.StatusCode(413);
                var id = ids[0]!;
                var gate = SessionLock(id);
                await gate.WaitAsync(cancellationToken);
                try {
                    var directory = Path.Combine(mUploadDirectory, id);
                    var manifest = ReadManifest(directory);
                    if (manifest == null || manifest.Result?.ExpiresAt <= DateTimeOffset.UtcNow) return TypedResults.NotFound();

                    // A prepared receipt is usable only if the publication move committed.
                    if (manifest.Result != null && !IsPublished(manifest)) manifest = manifest with { Result = null };
                    if ((manifest.Result?.ExpiresAt ?? manifest.ExpiresAt) <= DateTimeOffset.UtcNow) return TypedResults.NotFound();
                    return await operation(directory, manifest);
                } finally {
                    gate.Release();
                }
            });
        }
        private bool CanReserve(long size) {
            // Read reservations from disk. Concurrent writes and cleanup can only reduce an existing reservation.
            var pending = 0;
            var count = 0;
            var remaining = mStagingBudget;
            foreach (var directory in EnumerateSessions()) {
                if (++count >= MaxSessions) return false;
                var manifest = ReadManifest(directory.FullName);
                if (manifest == null) {
                    if (!directory.Exists) continue;
                    return false;
                }
                var published = IsPublished(manifest);
                if (!published && ++pending >= MaxPendingSessions) return false;
                if (published && directory.Exists && !directory.EnumerateFileSystemInfos().Any(entry => entry.Name != ManifestName)) continue;
                if (manifest.Size > remaining) return false;
                remaining -= manifest.Size;
            }
            return size <= remaining;
        }
        private IEnumerable<DirectoryInfo> EnumerateSessions() {
            // Ignore foreign names and linked directories in the private storage root.
            if (IsLink(new DirectoryInfo(mUploadDirectory))) return [];
            return new DirectoryInfo(mUploadDirectory).EnumerateDirectories().Where(directory => IsHexId(directory.Name) && !IsLink(directory));
        }
        private SemaphoreSlim SessionLock(string id) {
            // Keep a fixed set of locks even for deleted or unknown capabilities.
            return mSessionLocks[(int)((uint)StringComparer.Ordinal.GetHashCode(id) % (uint)mSessionLocks.Length)];
        }
        private static Manifest? ReadManifest(string directory) {
            // Validate persisted invariants before touching payload paths.
            var file = new FileInfo(Path.Combine(directory, ManifestName));
            try {
                if (IsLink(new DirectoryInfo(directory)) || !file.Exists || IsLink(file) || file.Length > JsonLimit) return null;
                using var input = new FileStream(file.FullName, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
                var manifest = JsonSerializer.Deserialize<Manifest>(input, JsonOptions);
                if (manifest == null || manifest.Filename == null || GetFilename(manifest.Filename) != manifest.Filename ||
                    manifest.Size < 0 || manifest.PartSize <= 0 || manifest.PartCount != CountParts(manifest.Size, manifest.PartSize) ||
                    manifest.PartCount > MaxParts) return null;
                if (manifest.Result is { } result && (!Guid.TryParseExact(result.Id, "N", out _) || !IsHexId(result.Hash))) return null;
                return manifest;
            } catch (JsonException) {
                return null;
            } catch (FileNotFoundException) {
                return null;
            } catch (DirectoryNotFoundException) {
                return null;
            }
        }
        private static void WriteManifest(string directory, Manifest manifest) {
            // Replace the previous manifest only after writing and flushing its successor.
            var staging = Path.Combine(directory, "manifest.tmp");
            File.Delete(staging);
            WriteDurable(staging, JsonSerializer.SerializeToUtf8Bytes(manifest, JsonOptions));
            File.Move(staging, Path.Combine(directory, ManifestName), overwrite: true);
        }
        private static void WriteDurable(string path, byte[] bytes) {
            // Flush small commit records before publishing them with a rename.
            using var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
            stream.Write(bytes);
            stream.Flush(flushToDisk: true);
        }
        private bool IsPublished(Manifest manifest) {
            // The final directory exists only after the atomic move and contains no capability data.
            if (manifest.Result == null) return false;
            var directory = new DirectoryInfo(Path.Combine(mStorageDirectory, manifest.Result.Id));
            return directory.Exists && !IsLink(directory);
        }
        private static IResult CompletionResponse(Manifest manifest, Publication result) {
            // Return the same logical URI for the original completion and all its retries.
            var url = FormattableString.Invariant($"temp:/{result.Id}/{Uri.EscapeDataString(manifest.Filename)}?size={manifest.Size}&type={MimeTypeUtils.GetMimeType(manifest.Filename)}&hash={result.Hash}&expiration={result.ExpiresAt.ToUnixTimeSeconds()}");
            return TypedResults.Text(url, "text/plain", statusCode: 201);
        }
        private DateTime ReadFinalExpiration(DirectoryInfo directory) {
            // Use the committed timestamp for new files and the original policy for legacy directories.
            if (!Directory.Exists(Path.Combine(directory.FullName, ContentDirectory))) return directory.CreationTimeUtc.Add(mOptions.ExpirationTime);
            var file = new FileInfo(Path.Combine(directory.FullName, ExpirationName));
            if (!file.Exists || IsLink(file) || file.Length > 128) return directory.CreationTimeUtc.Add(mOptions.ExpirationTime);
            try {
                return JsonSerializer.Deserialize<DateTimeOffset>(File.ReadAllBytes(file.FullName), JsonOptions).UtcDateTime;
            } catch (JsonException) {
                return directory.CreationTimeUtc.Add(mOptions.ExpirationTime);
            }
        }
        private Results<FileStreamHttpResult, NotFound> Download(string id, string filename, HttpResponse response) {
            // Both the legacy layout and the published content directory accept only regular files.
            var basename = GetFilename(filename);
            if (!Guid.TryParse(id, out _) || basename == null) return TypedResults.NotFound();
            var directory = new DirectoryInfo(Path.Combine(mStorageDirectory, id));
            if (!directory.Exists || IsLink(directory)) return TypedResults.NotFound();
            var content = new DirectoryInfo(Path.Combine(directory.FullName, ContentDirectory));
            if (IsLink(content)) return TypedResults.NotFound();
            var root = content.Exists ? content.FullName : directory.FullName;
            var file = new FileInfo(Path.Combine(root, basename));
            if (!PhysicalPaths.IsStrictlyInside(file.FullName, root) || !file.Exists || IsLink(file)) return TypedResults.NotFound();

            // Open before setting headers in case expiration removed the file since validation.
            FileStream stream;
            try {
                stream = OpenInput(file.FullName);
            } catch (FileNotFoundException) {
                return TypedResults.NotFound();
            } catch (DirectoryNotFoundException) {
                return TypedResults.NotFound();
            }
            if (!mContentTypes.TryGetContentType(basename, out var contentType)) contentType = BinaryType;
            var inline = InlineContentTypes.Contains(contentType);
            var disposition = new ContentDispositionHeaderValue(inline ? "inline" : "attachment");
            if (!inline) {
                disposition.FileName = basename;
                disposition.FileNameStar = basename;
            }
            response.Headers[HeaderNames.ContentDisposition] = disposition.ToString();
            response.Headers["X-Content-Type-Options"] = "nosniff";
            return TypedResults.File(stream, contentType);
        }
        private static List<int> GetAcceptedParts(string directory, Manifest manifest) {
            // A part is accepted only if its regular file exists at the expected length.
            var parts = new List<int>();
            foreach (var file in new DirectoryInfo(directory).EnumerateFiles("*.part")) {
                if (file.Name.Length != 11 || !file.Name.EndsWith(".part", StringComparison.Ordinal) ||
                    !int.TryParse(file.Name.AsSpan(0, 6), NumberStyles.None, CultureInfo.InvariantCulture, out var number) ||
                    number < 1 || number > manifest.PartCount || IsLink(file) || file.Length != PartLength(manifest, number)) continue;
                parts.Add(number);
            }
            parts.Sort();
            return parts;
        }
        private static long CountParts(long size, int partSize) {
            // Compute a ceiling without overflowing even for a declared Int64-sized file.
            return size == 0 ? 0 : 1 + (size - 1) / partSize;
        }
        private static long PartLength(Manifest manifest, int number) {
            // The last part contains exactly the remaining bytes, including a full part at an exact boundary.
            return number < manifest.PartCount ? manifest.PartSize : manifest.Size - (long)(number - 1) * manifest.PartSize;
        }
        private static string PartPath(string directory, int number) {
            // Use fixed-width numbers for the private part filenames.
            return Path.Combine(directory, number.ToString("D6", CultureInfo.InvariantCulture) + ".part");
        }
        private static async Task<long> CopyBytesAsync(Stream input, Stream output, long limit, IncrementalHash? hash, CancellationToken cancellationToken) {
            // Read one byte past the limit to detect oversize data without writing it to storage.
            var buffer = ArrayPool<byte>.Shared.Rent(BufferSize);
            try {
                long total = 0;
                while (true) {
                    var length = await input.ReadAsync(buffer.AsMemory(0, (int)Math.Min(BufferSize, limit - total + 1)), cancellationToken);
                    if (length == 0) return total;
                    total += length;
                    if (total > limit) return total;
                    await output.WriteAsync(buffer.AsMemory(0, length), cancellationToken);
                    hash?.AppendData(buffer, 0, length);
                }
            } finally {
                ArrayPool<byte>.Shared.Return(buffer, clearArray: true);
            }
        }
        private static FileStream OpenInput(string path) {
            // Allow cleanup to unlink a file while an open download finishes.
            return new(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete, BufferSize, FileOptions.Asynchronous | FileOptions.SequentialScan);
        }
        private static FileStream OpenOutput(string path) {
            // Stage a new file without overwriting existing bytes.
            return new(path, FileMode.CreateNew, FileAccess.Write, FileShare.None, BufferSize, FileOptions.Asynchronous | FileOptions.SequentialScan);
        }
        private static void ClearStaging(string directory) {
            // Remove interrupted writes while preserving accepted parts and the current manifest.
            File.Delete(Path.Combine(directory, "part.tmp"));
            File.Delete(Path.Combine(directory, "manifest.tmp"));
            DeleteDirectory(Path.Combine(directory, "publish.tmp"));
        }
        private static void DeleteDirectory(string path) {
            // Remove owned staging directories without following links.
            var directory = new DirectoryInfo(path);
            if (directory.Exists || IsLink(directory)) directory.Delete(recursive: !IsLink(directory));
        }
        private static void ClearSessionFiles(string directory) {
            // Keep the manifest until all other files are removed so disk reservations remain accurate.
            foreach (var entry in new DirectoryInfo(directory).EnumerateFileSystemInfos()) {
                if (entry.Name == ManifestName) continue;
                if (entry is DirectoryInfo child) child.Delete(recursive: !IsLink(child));
                else entry.Delete();
            }
        }
        private static void DeleteSession(string directory) {
            // Remove the capability record after all its staged files have been deleted.
            ClearSessionFiles(directory);
            File.Delete(Path.Combine(directory, ManifestName));
            Directory.Delete(directory);
        }
        private static bool IsLink(FileSystemInfo entry) {
            // Reject symbolic links and Windows directory junctions.
            return entry.LinkTarget != null || (entry.Exists && entry.Attributes.HasFlag(FileAttributes.ReparsePoint));
        }
        private static bool IsHexId(string? id) {
            // Require exactly 32 bytes encoded as canonical lowercase hexadecimal.
            return id is { Length: 64 } && id.All(character => character is >= '0' and <= '9' or >= 'a' and <= 'f');
        }
        private static string? GetFilename(string? filename) {
            // Apply the original basename convention and reject names the filesystem cannot safely store.
            if (string.IsNullOrWhiteSpace(filename)) return null;
            filename = filename.Replace('\\', '/');
            filename = filename[(filename.LastIndexOf('/') + 1)..];
            if (string.IsNullOrWhiteSpace(filename) || filename is "." or ".." || filename.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                return null;
            if (!OperatingSystem.IsWindows()) return Encoding.UTF8.GetByteCount(filename) <= 255 ? filename : null;
            if (filename.Length > 255 || filename[^1] is ' ' or '.') return null;
            var device = filename.Split('.', 2)[0].TrimEnd().ToUpperInvariant();
            if (device is "CON" or "PRN" or "AUX" or "NUL" || (device.Length == 4 && (device.StartsWith("COM") || device.StartsWith("LPT")) &&
                "0123456789¹²³".Contains(device[3]))) return null;
            return filename;
        }
        private static async Task DescribeInitialization(OpenApiOperation operation, OpenApiOperationTransformerContext context, CancellationToken cancellationToken) {
            // Describe the bounded manually-read JSON without adding a media-type routing constraint.
            var schema = await context.GetOrCreateSchemaAsync(typeof(InitializeRequest), cancellationToken: cancellationToken);
            DescribeBody(operation, JsonType, schema);
        }
        private static Task DescribePart(OpenApiOperation operation, OpenApiOperationTransformerContext context, CancellationToken cancellationToken) {
            // Document raw bytes and one-based integer numbering.
            DescribeBody(operation, BinaryType, BinarySchema());
            if (operation.Parameters?.FirstOrDefault(parameter => parameter.Name == "number") is OpenApiParameter number) {
                number.Description = "One-based part number in the initialized session.";
                number.Schema = new OpenApiSchema { Type = JsonSchemaType.Integer, Format = "int32", Minimum = "1" };
            }
            return DescribeCapability(operation, context, cancellationToken);
        }
        private static Task DescribeCapability(OpenApiOperation operation, OpenApiOperationTransformerContext context, CancellationToken cancellationToken) {
            // Describe the capability as a header alongside the service's native security requirements.
            (operation.Parameters ??= []).Add(new OpenApiParameter {
                Name = UploadHeader, In = ParameterLocation.Header, Required = true,
                Description = "Sensitive upload session capability. Possession and the service policy grant session access. Use HTTPS.",
                Schema = new OpenApiSchema { Type = JsonSchemaType.String, Pattern = "^[0-9a-f]{64}$" }
            });
            return Task.CompletedTask;
        }
        private static void DescribeBody(OpenApiOperation operation, string contentType, IOpenApiSchema schema) {
            // Attach the request representation to the service's OpenAPI operation.
            operation.RequestBody = new OpenApiRequestBody {
                Required = true,
                Content = new Dictionary<string, OpenApiMediaType> { [contentType] = new() { Schema = schema } }
            };
        }
        private static Task DescribeBinaryDownload(OpenApiOperation operation, OpenApiOperationTransformerContext context, CancellationToken cancellationToken) {
            // Describe the stream regardless of the media type selected from the filename.
            if (operation.Responses?.TryGetValue("200", out var result) == true && result is OpenApiResponse response) {
                response.Content = new Dictionary<string, OpenApiMediaType> {
                    [BinaryType] = new() { Schema = BinarySchema() },
                    ["*/*"] = new() { Schema = BinarySchema() }
                };
            }
            return Task.CompletedTask;
        }
        private static OpenApiSchema BinarySchema() {
            // Describe bytes as a binary payload in API Explorer.
            return new() { Type = JsonSchemaType.String, Format = "binary" };
        }
    }
}
