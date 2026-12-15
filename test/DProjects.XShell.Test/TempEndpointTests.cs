using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using DProjects.XShell.Endpoints;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.TestHost;
using Microsoft.AspNetCore.WebUtilities;

namespace DProjects.XShell.Test {

    // Exercises the temporary upload protocol through native routing and on-disk recovery.
    public sealed class TempEndpointTests {

        // inner classes
        private sealed record Session(string Id, int PartSize, int PartCount, long Expiration);
        private sealed class ChunkedContent(byte[] bytes) : HttpContent {
            protected override bool TryComputeLength(out long length) {
                // Force the transport to stream without a declared length.
                length = 0;
                return false;
            }
            protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) {
                // Write the fixture bytes using the stream supplied by the transport.
                return stream.WriteAsync(bytes).AsTask();
            }
        }
        private sealed class PausedContent : HttpContent {
            public PausedContent() {
                Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            }
            protected override bool TryComputeLength(out long length) {
                // Stream until the client cancels the undelimited request.
                length = 0;
                return false;
            }
            protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) {
                // Route the required overload through the cancellable stream implementation.
                return SerializeToStreamAsync(stream, context, Token);
            }
            protected override async Task SerializeToStreamAsync(Stream stream, TransportContext? context, CancellationToken cancellationToken) {
                // Leave the server waiting for the rest of the replacement part.
                await stream.WriteAsync(new byte[] { 99 }, cancellationToken);
                await stream.FlushAsync(cancellationToken);
                await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
            }
        }
        private sealed class Harness(WebApplication app, TempEndpoint endpoint, HttpClient client) : IAsyncDisposable {
            public TempEndpoint Endpoint { get; } = endpoint;
            public HttpClient Client { get; } = client;

            public static async Task<Harness> StartAsync(string directory, int partSizeLimit = 8, long fileSizeLimit = 80_000, bool kestrel = false) {
                // Use the real route mappings and optionally let Kestrel enforce native request limits.
                var builder = WebApplication.CreateBuilder();
                if (kestrel) builder.WebHost.UseUrls("http://127.0.0.1:0");
                else builder.WebHost.UseTestServer();
                var app = builder.Build();
                app.UseRouting();
                app.Use(async (context, next) => {
                    // Capture the limit at middleware entry, before endpoint code can read the body.
                    var limit = context.Features.Get<IHttpMaxRequestBodySizeFeature>()?.MaxRequestBodySize;
                    if (limit.HasValue) context.Response.Headers["X-Fixture-Limit"] = limit.Value.ToString();
                    await next(context);
                });
                var endpoint = new TempEndpoint(new() { Directory = directory, FileSizeLimit = fileSizeLimit, PartSizeLimit = partSizeLimit }, app.Environment);
                endpoint.Map(app.MapGroup("/temp"));
                app.MapPost("/unrelated", async (HttpRequest request, CancellationToken cancellationToken) => {
                    // Leave the unrelated route subject to Kestrel's default size limit.
                    await request.Body.CopyToAsync(Stream.Null, cancellationToken);
                    return Results.NoContent();
                });
                try {
                    await app.StartAsync(Token);
                    return new Harness(app, endpoint, kestrel ? new HttpClient { BaseAddress = new Uri(app.Urls.Single()) } : app.GetTestClient());
                } catch {
                    await app.DisposeAsync();
                    endpoint.Dispose();
                    throw;
                }
            }
            public Task<HttpResponseMessage> InitializeAsync(long size, int partSize, string filename = "report.txt") {
                // Send an initialization request with the client proposal.
                return SendAsync(HttpMethod.Post, "/uploads", content: JsonContent.Create(new { filename, size, partSize }));
            }
            public async Task<Session> SessionAsync(long size, int partSize, string filename = "report.txt") {
                // Require a valid capability response for the test's subsequent requests.
                using var response = await InitializeAsync(size, partSize, filename);
                Assert.Equal(HttpStatusCode.Created, response.StatusCode);
                Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
                var session = Assert.IsType<Session>(await response.Content.ReadFromJsonAsync<Session>(Token));
                Assert.Matches("^[a-f0-9]{64}$", session.Id);
                return session;
            }
            public Task<HttpResponseMessage> PartAsync(Session session, int number, byte[] bytes, bool chunked = false) {
                // Set only the raw request content and the upload capability.
                HttpContent content = chunked ? new ChunkedContent(bytes) : new ByteArrayContent(bytes);
                content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
                return SendAsync(HttpMethod.Put, "/uploads/parts/" + number, session.Id, content);
            }
            public Task<HttpResponseMessage> CompleteAsync(Session session) {
                // Complete the private session with no request body.
                return SendAsync(HttpMethod.Post, "/uploads/complete", session.Id);
            }
            public async Task<HttpResponseMessage> SendAsync(HttpMethod method, string path, string? id = null, HttpContent? content = null, string[]? ids = null) {
                // Use the capability header exactly as supplied, including malformed fixture values.
                using var request = new HttpRequestMessage(method, "/temp" + path) { Content = content };
                if (id != null) request.Headers.TryAddWithoutValidation("X-Upload-Id", id);
                if (ids != null) request.Headers.TryAddWithoutValidation("X-Upload-Id", ids);
                return await Client.SendAsync(request, Token);
            }
            public async ValueTask DisposeAsync() {
                // Stop the host before disposing storage synchronization.
                Client.Dispose();
                await app.DisposeAsync();
                Endpoint.Dispose();
            }
        }
        private sealed class Storage : IDisposable {
            public string Root { get; } = Directory.CreateTempSubdirectory("xshell-temp-").FullName;

            public string SessionPath(Session session) {
                // Access the private directory to simulate interruption and inspect cleanup.
                return Path.Combine(Root, ".uploads", session.Id);
            }
            public void Dispose() {
                // Remove the test's isolated storage after all host operations finish.
                Directory.Delete(Root, recursive: true);
            }
        }

        // fields
        private static readonly TimeSpan Retention = TimeSpan.FromHours(1);

        // props
        private static CancellationToken Token => TestContext.Current.CancellationToken;

        // methods
        [Theory]
        [InlineData("", "/")]
        [InlineData("/", "/")]
        [InlineData("/uploads", "/uploads")]
        [InlineData("/demo/documents/temp", "/demo/documents/temp")]
        public void GetXShellConfiguration_PublishesOnlyTheNamedProviderAndMount(string path, string expected) {
            // Publish the browser-facing native Temp fragment without exposing storage or capability settings.
            var options = new TempEndpoint.Options { Name = "documents", Directory = "private-marker", FileSizeLimit = 1024, PartSizeLimit = 128 };
            var actual = JsonSerializer.SerializeToElement(TempEndpoint.GetXShellConfiguration(path, options));
            var provider = actual.GetProperty("services").GetProperty("temp").GetProperty("options").GetProperty("providers").GetProperty("documents");
            Assert.Equal(["implementation", "options"], provider.EnumerateObject().Select(property => property.Name));
            Assert.Equal("esm:x-temp:/providers/temp-http.js", provider.GetProperty("implementation").GetString());
            var url = Assert.Single(provider.GetProperty("options").EnumerateObject());
            Assert.Equal("url", url.Name);
            Assert.Equal(expected, url.Value.GetString());
            Assert.DoesNotContain("private-marker", actual.GetRawText());
        }
        [Theory]
        [InlineData(2, 2, 4)]
        [InlineData(8, 8, 1)]
        [InlineData(9, 8, 1)]
        public async Task InitializeNegotiatesPartSize(int preferred, int size, int count) {
            // Verify proposals below, at and above the configured limit.
            using var storage = new Storage();
            await using var harness = await Harness.StartAsync(storage.Root);
            var session = await harness.SessionAsync(8, preferred);
            Assert.Equal((size, count), (session.PartSize, session.PartCount));
            Assert.True(session.Expiration > DateTimeOffset.UtcNow.ToUnixTimeSeconds());
            Assert.Equal(["manifest.json"], Directory.GetFiles(storage.SessionPath(session)).Select(Path.GetFileName));
        }
        [Fact]
        public async Task InitializeValidatesJsonFilenameAndBothSizeLimits() {
            // Reject invalid proposals before creating storage or allocating space for declared bytes.
            using var storage = new Storage();
            await using var harness = await Harness.StartAsync(storage.Root, fileSizeLimit: 80_000);
            foreach (var request in new[] {
                JsonContent.Create(new { filename = "..", size = 1, partSize = 1 }),
                JsonContent.Create(new { filename = "ok", size = -1, partSize = 1 }),
                JsonContent.Create(new { filename = "ok", size = 1, partSize = 0 }),
                JsonContent.Create(new { filename = "ok", size = 1 }),
                JsonContent.Create(new { filename = "ok", size = "1", partSize = 1 }),
                JsonContent.Create(new { filename = "ok", size = 10_001, partSize = 1 })
            }) {
                using var invalid = await harness.SendAsync(HttpMethod.Post, "/uploads", content: request);
                Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
            }
            using var oversized = await harness.InitializeAsync(80_001, 8);
            Assert.Equal(HttpStatusCode.RequestEntityTooLarge, oversized.StatusCode);
            using var unsupported = await harness.SendAsync(HttpMethod.Post, "/uploads", content: new StringContent("{}"));
            Assert.Equal(HttpStatusCode.UnsupportedMediaType, unsupported.StatusCode);
            using var malformed = await harness.SendAsync(HttpMethod.Post, "/uploads", content: new StringContent("{", Encoding.UTF8, "application/json"));
            Assert.Equal(HttpStatusCode.BadRequest, malformed.StatusCode);
            using var bodyLimit = await harness.SendAsync(HttpMethod.Post, "/uploads", content: new StringContent(new string(' ', 8193), Encoding.UTF8, "application/json"));
            Assert.Equal(HttpStatusCode.RequestEntityTooLarge, bodyLimit.StatusCode);
            Assert.Empty(Directory.GetDirectories(Path.Combine(storage.Root, ".uploads")));
            Assert.Equal(10_000, (await harness.SessionAsync(80_000, 8)).PartCount);
        }
        [Theory]
        [InlineData(0, 0, "my report.txt", "my%20report.txt")]
        [InlineData(8, 1, "literal%20name.txt", "literal%2520name.txt")]
        [InlineData(19, 3, @"C:\fakepath\report.txt", "report.txt")]
        public async Task CompletionPublishesExactBytesHashAndExistingUriFormat(int size, int partCount, string filename, string escaped) {
            // Use one finalization path for an empty file, an exact-sized part and several parts.
            using var storage = new Storage();
            await using var harness = await Harness.StartAsync(storage.Root);
            var data = Enumerable.Range(0, size).Select(i => (byte)(i * 19)).ToArray();
            var session = await harness.SessionAsync(size, 8, filename);
            Assert.Equal(partCount, session.PartCount);
            for (var index = partCount; index > 0; index--) {
                using var part = await harness.PartAsync(session, index, data[((index - 1) * 8)..Math.Min(index * 8, size)]);
                Assert.Equal(HttpStatusCode.NoContent, part.StatusCode);
            }
            var before = DateTimeOffset.UtcNow.Add(Retention).ToUnixTimeSeconds();
            using var complete = await harness.CompleteAsync(session);
            Assert.Equal(HttpStatusCode.Created, complete.StatusCode);
            Assert.Null(complete.Headers.Location);
            Assert.Equal("text/plain", complete.Content.Headers.ContentType?.MediaType);
            var result = await complete.Content.ReadAsStringAsync(Token);
            Assert.DoesNotContain(session.Id, result);
            var uri = new Uri(result);
            Assert.EndsWith("/" + escaped, uri.AbsolutePath);
            var query = QueryHelpers.ParseQuery(uri.Query);
            Assert.Equal(size.ToString(), query["size"]);
            Assert.Equal("text/plain", query["type"]);
            Assert.Equal(Convert.ToHexStringLower(SHA256.HashData(data)), query["hash"]);
            Assert.InRange(long.Parse(query["expiration"].ToString()), before, DateTimeOffset.UtcNow.Add(Retention).ToUnixTimeSeconds());

            using var replay = await harness.CompleteAsync(session);
            Assert.Equal(result, await replay.Content.ReadAsStringAsync(Token));
            using var download = await harness.SendAsync(HttpMethod.Get, uri.AbsolutePath);
            Assert.Equal(HttpStatusCode.OK, download.StatusCode);
            Assert.Equal(data, await download.Content.ReadAsByteArrayAsync(Token));
            Assert.Equal(size, download.Content.Headers.ContentLength);
            Assert.Equal("inline", download.Content.Headers.ContentDisposition?.DispositionType);
            Assert.Equal("nosniff", download.Headers.GetValues("X-Content-Type-Options").Single());
            Assert.Equal(["manifest.json"], Directory.GetFiles(storage.SessionPath(session)).Select(Path.GetFileName));
            using var status = await harness.SendAsync(HttpMethod.Get, "/uploads", session.Id);
            var metadata = JsonNode.Parse(await status.Content.ReadAsStringAsync(Token))!.AsObject();
            Assert.Equal(filename, metadata["filename"]!.GetValue<string>());
            Assert.Equal("completed", metadata["state"]!.GetValue<string>());
            Assert.Equal(size, metadata["acceptedBytes"]!.GetValue<int>());
            using var cancel = await harness.SendAsync(HttpMethod.Delete, "/uploads", session.Id);
            Assert.Equal(HttpStatusCode.Conflict, cancel.StatusCode);
        }
        [Fact]
        public async Task PartsEnforceActualLengthAndPreserveAnAcceptedPartWhenReplacementFails() {
            // Upload without Content-Length and attempt undersized, oversized and valid replacements.
            using var storage = new Storage();
            await using var harness = await Harness.StartAsync(storage.Root);
            var session = await harness.SessionAsync(5, 3);
            using var missing = await harness.CompleteAsync(session);
            Assert.Equal(HttpStatusCode.Conflict, missing.StatusCode);
            foreach (var index in new[] { -1, 0, 3 }) {
                using var invalid = await harness.PartAsync(session, index, [1]);
                Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
            }
            using var part = await harness.PartAsync(session, 1, [1, 2, 3], chunked: true);
            Assert.Equal(HttpStatusCode.NoContent, part.StatusCode);
            using var replacement = await harness.PartAsync(session, 1, [4, 5, 6]);
            Assert.Equal(HttpStatusCode.NoContent, replacement.StatusCode);
            using var shortPart = await harness.PartAsync(session, 1, [8, 9], chunked: true);
            Assert.Equal(HttpStatusCode.BadRequest, shortPart.StatusCode);
            using var longPart = await harness.PartAsync(session, 1, [8, 9, 10, 11], chunked: true);
            Assert.Equal(HttpStatusCode.RequestEntityTooLarge, longPart.StatusCode);
            Assert.False(File.Exists(Path.Combine(storage.SessionPath(session), "part.tmp")));
            using var status = await harness.SendAsync(HttpMethod.Get, "/uploads", session.Id);
            var pending = JsonNode.Parse(await status.Content.ReadAsStringAsync(Token))!;
            Assert.Equal("pending", pending["state"]!.GetValue<string>());
            Assert.Equal(3, pending["acceptedBytes"]!.GetValue<int>());
            Assert.Equal(1, Assert.Single(pending["acceptedParts"]!.AsArray())!.GetValue<int>());
            using var wrongType = await harness.SendAsync(HttpMethod.Put, "/uploads/parts/2", session.Id, new StringContent("ab"));
            Assert.Equal(HttpStatusCode.UnsupportedMediaType, wrongType.StatusCode);
            using var last = await harness.PartAsync(session, 2, [7, 8]);
            Assert.Equal(HttpStatusCode.NoContent, last.StatusCode);
            using var complete = await harness.CompleteAsync(session);
            using var download = await harness.SendAsync(HttpMethod.Get, new Uri(await complete.Content.ReadAsStringAsync(Token)).AbsolutePath);
            Assert.Equal(new byte[] { 4, 5, 6, 7, 8 }, await download.Content.ReadAsByteArrayAsync(Token));
        }
        [Fact]
        public async Task CapabilitiesAreValidatedIsolatedAndRemovedByCancellation() {
            // Reject malformed and duplicate headers and never serve the private storage tree.
            using var storage = new Storage();
            await using var harness = await Harness.StartAsync(storage.Root);
            var first = await harness.SessionAsync(1, 1);
            var second = await harness.SessionAsync(1, 1);
            Assert.NotEqual(first.Id, second.Id);
            foreach (var id in new[] { null, "wrong", first.Id.ToUpperInvariant(), first.Id + "," + second.Id }) {
                using var invalid = await harness.SendAsync(HttpMethod.Get, "/uploads", id);
                Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
                Assert.Equal("no-store", invalid.Headers.CacheControl?.ToString());
            }
            using var duplicate = await harness.SendAsync(HttpMethod.Get, "/uploads", ids: [first.Id, second.Id]);
            Assert.Equal(HttpStatusCode.BadRequest, duplicate.StatusCode);
            using var unknown = await harness.SendAsync(HttpMethod.Get, "/uploads", new string('0', 64));
            Assert.Equal(HttpStatusCode.NotFound, unknown.StatusCode);
            using var firstPart = await harness.PartAsync(first, 1, [42]);
            Assert.Equal(HttpStatusCode.NoContent, firstPart.StatusCode);
            using var otherComplete = await harness.CompleteAsync(second);
            Assert.Equal(HttpStatusCode.Conflict, otherComplete.StatusCode);
            foreach (var path in new[] { $"/{first.Id}/report.txt", $"/.uploads/{first.Id}/manifest.json", $"/.uploads/{first.Id}/000001.part" }) {
                using var hidden = await harness.SendAsync(HttpMethod.Get, path);
                Assert.Equal(HttpStatusCode.NotFound, hidden.StatusCode);
            }
            using var canceled = await harness.SendAsync(HttpMethod.Delete, "/uploads", first.Id);
            Assert.Equal(HttpStatusCode.NoContent, canceled.StatusCode);
            using var cancelAgain = await harness.SendAsync(HttpMethod.Delete, "/uploads", first.Id);
            Assert.Equal(HttpStatusCode.NotFound, cancelAgain.StatusCode);
            Assert.False(Directory.Exists(storage.SessionPath(first)));
            Assert.True(Directory.Exists(storage.SessionPath(second)));
        }
        [Fact]
        public async Task RestartRecoversBothSidesOfThePublicationCommit() {
            // Recover a prepared publication and a published receipt left with parts after an interruption.
            using var storage = new Storage();
            Session prepared, published;
            string committed;
            string preparedPath;
            await using (var harness = await Harness.StartAsync(storage.Root)) {
                prepared = await harness.SessionAsync(5, 5);
                published = await harness.SessionAsync(2, 2, "committed.txt");
                using var first = await harness.PartAsync(prepared, 1, [1, 2, 3, 4, 5]);
                using var second = await harness.PartAsync(published, 1, [6, 7]);
                using var firstComplete = await harness.CompleteAsync(prepared);
                using var secondComplete = await harness.CompleteAsync(published);
                preparedPath = new Uri(await firstComplete.Content.ReadAsStringAsync(Token)).AbsolutePath;
                committed = await secondComplete.Content.ReadAsStringAsync(Token);
            }
            var preparedDirectory = storage.SessionPath(prepared);
            var finalId = preparedPath.Split('/')[1];
            Directory.Move(Path.Combine(storage.Root, finalId), Path.Combine(preparedDirectory, "publish.tmp"));
            File.WriteAllBytes(Path.Combine(preparedDirectory, "000001.part"), [1, 2, 3, 4, 5]);
            File.WriteAllBytes(Path.Combine(preparedDirectory, "part.tmp"), [1]);
            File.WriteAllText(Path.Combine(preparedDirectory, "manifest.tmp"), "interrupted");
            File.WriteAllBytes(Path.Combine(storage.SessionPath(published), "000001.part"), [6, 7]);

            await using var restarted = await Harness.StartAsync(storage.Root, partSizeLimit: 2, fileSizeLimit: 20_000, kestrel: true);
            using var invisible = await restarted.SendAsync(HttpMethod.Get, preparedPath);
            Assert.Equal(HttpStatusCode.NotFound, invisible.StatusCode);
            Assert.Equal(["000001.part", "manifest.json"], Directory.GetFiles(preparedDirectory).Select(Path.GetFileName).Order());
            using var preservedPart = await restarted.PartAsync(prepared, 1, [1, 2, 3, 4, 5]);
            Assert.Equal(HttpStatusCode.NoContent, preservedPart.StatusCode);
            Assert.Equal("4101", preservedPart.Headers.GetValues("X-Fixture-Limit").Single());
            Assert.Equal(2, (await restarted.SessionAsync(5, 5)).PartSize);
            using var recovered = await restarted.CompleteAsync(prepared);
            Assert.Equal(HttpStatusCode.Created, recovered.StatusCode);
            using var retried = await restarted.CompleteAsync(published);
            Assert.Equal(committed, await retried.Content.ReadAsStringAsync(Token));
            Assert.Equal(["manifest.json"], Directory.GetFiles(storage.SessionPath(published)).Select(Path.GetFileName));
        }
        [Fact]
        public async Task ExpirationCleansSessionsAndPublishedFilesWhilePreservingLegacyDownloads() {
            // Enforce the session deadline and sweep both storage layouts and abandoned writes.
            using var storage = new Storage();
            await using var harness = await Harness.StartAsync(storage.Root);
            var oldId = Guid.NewGuid().ToString("N");
            var directory = Directory.CreateDirectory(Path.Combine(storage.Root, oldId));
            File.WriteAllText(Path.Combine(directory.FullName, "legacy.svg"), "legacy");
            using var legacy = await harness.SendAsync(HttpMethod.Get, $"/{oldId}/legacy.svg");
            Assert.Equal("attachment", legacy.Content.Headers.ContentDisposition?.DispositionType);
            Assert.Equal("legacy.svg", legacy.Content.Headers.ContentDisposition?.FileNameStar);
            Assert.Equal("legacy", await legacy.Content.ReadAsStringAsync(Token));
            var expired = await harness.SessionAsync(3, 3);
            var stage = Path.Combine(storage.SessionPath(expired), "manifest.json");
            var node = JsonNode.Parse(File.ReadAllText(stage))!;
            node["expiresAt"] = DateTimeOffset.UtcNow.AddMinutes(-1);
            File.WriteAllText(stage, node.ToJsonString());
            File.WriteAllText(Path.Combine(storage.SessionPath(expired), "part.tmp"), "abandoned");
            using var expiredPut = await harness.PartAsync(expired, 1, [1, 2, 3]);
            Assert.Equal(HttpStatusCode.NotFound, expiredPut.StatusCode);
            var completed = await harness.SessionAsync(0, 3);
            using var done = await harness.CompleteAsync(completed);
            var url = new Uri(await done.Content.ReadAsStringAsync(Token));
            harness.Endpoint.RemoveExpiredFiles(DateTime.UtcNow);
            Assert.False(Directory.Exists(storage.SessionPath(expired)));
            Assert.True(Directory.Exists(storage.SessionPath(completed)));
            using var privateMetadata = await harness.SendAsync(HttpMethod.Get, $"/{url.AbsolutePath.Split('/')[1]}/expiration");
            Assert.Equal(HttpStatusCode.NotFound, privateMetadata.StatusCode);
            harness.Endpoint.RemoveExpiredFiles(DateTime.UtcNow.AddHours(2));
            Assert.False(Directory.Exists(storage.SessionPath(completed)));
            Assert.False(Directory.Exists(directory.FullName));
            using var download = await harness.SendAsync(HttpMethod.Get, url.AbsolutePath);
            Assert.Equal(HttpStatusCode.NotFound, download.StatusCode);
        }
        [Fact]
        public async Task ConcurrentCompletionAndCancellationCannotSplitPublication() {
            // Race two completions and cancellation. All observable outcomes agree with one ordering.
            using var storage = new Storage();
            await using var harness = await Harness.StartAsync(storage.Root);
            var session = await harness.SessionAsync(5, 5);
            using var part = await harness.PartAsync(session, 1, [1, 2, 3, 4, 5]);
            var tasks = new[] { harness.CompleteAsync(session), harness.CompleteAsync(session), harness.SendAsync(HttpMethod.Delete, "/uploads", session.Id) };
            var responses = await Task.WhenAll(tasks);
            using var first = responses[0];
            using var second = responses[1];
            using var cancel = responses[2];
            Assert.Equal(first.StatusCode, second.StatusCode);
            if (cancel.StatusCode == HttpStatusCode.NoContent) {
                Assert.Equal(HttpStatusCode.NotFound, first.StatusCode);
                Assert.Single(Directory.GetDirectories(storage.Root));
            } else {
                Assert.Equal(HttpStatusCode.Conflict, cancel.StatusCode);
                Assert.Equal(HttpStatusCode.Created, first.StatusCode);
                Assert.Equal(await first.Content.ReadAsStringAsync(Token), await second.Content.ReadAsStringAsync(Token));
            }
        }
        [Fact]
        public async Task AbortedReplacementLeavesThePreviousPartAvailable() {
            // Interrupt an in-flight replacement and verify the original part can still be published.
            using var storage = new Storage();
            await using var harness = await Harness.StartAsync(storage.Root, kestrel: true);
            var session = await harness.SessionAsync(5, 5);
            var bytes = new byte[] { 1, 2, 3, 4, 5 };
            using var accepted = await harness.PartAsync(session, 1, bytes);
            Assert.Equal(HttpStatusCode.NoContent, accepted.StatusCode);

            using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(Token);
            using var request = new HttpRequestMessage(HttpMethod.Put, "/temp/uploads/parts/1") { Content = new PausedContent() };
            request.Headers.Add("X-Upload-Id", session.Id);
            var replacement = harness.Client.SendAsync(request, cancellation.Token);
            var staging = Path.Combine(storage.SessionPath(session), "part.tmp");
            try {
                for (var attempt = 0; attempt < 200 && !File.Exists(staging); attempt++) await Task.Delay(10, Token);
                Assert.True(File.Exists(staging));
                harness.Endpoint.RemoveExpiredFiles(DateTime.UtcNow);
                Assert.True(File.Exists(staging));
            } finally {
                await cancellation.CancelAsync();
            }
            await Assert.ThrowsAnyAsync<OperationCanceledException>(async () => await replacement);
            using var complete = await harness.CompleteAsync(session);
            Assert.Equal(HttpStatusCode.Created, complete.StatusCode);
            Assert.False(File.Exists(staging));
            using var download = await harness.SendAsync(HttpMethod.Get, new Uri(await complete.Content.ReadAsStringAsync(Token)).AbsolutePath);
            Assert.Equal(bytes, await download.Content.ReadAsByteArrayAsync(Token));
        }
        [Fact]
        public async Task ActiveSessionAndStagingReservationsAreBoundedAcrossRestarts() {
            // Reserve capacity without preallocating client-declared file sizes.
            const int mib = 1024 * 1024;
            using var storage = new Storage();
            Session reserved;
            await using (var harness = await Harness.StartAsync(storage.Root, 4 * mib, 1024 * mib)) {
                reserved = await harness.SessionAsync(700 * mib, 4 * mib);
                Assert.Single(Directory.GetFiles(storage.SessionPath(reserved)));
            }
            await using var restarted = await Harness.StartAsync(storage.Root, 4 * mib, 1024 * mib);
            using var overBudget = await restarted.InitializeAsync(400 * mib, 4 * mib);
            Assert.Equal(HttpStatusCode.ServiceUnavailable, overBudget.StatusCode);
            using var canceled = await restarted.SendAsync(HttpMethod.Delete, "/uploads", reserved.Id);
            Assert.Equal(HttpStatusCode.NoContent, canceled.StatusCode);
            await restarted.SessionAsync(400 * mib, 4 * mib);
            for (var index = 1; index < 128; index++) await restarted.SessionAsync(0, 1);
            using var tooMany = await restarted.InitializeAsync(0, 1);
            Assert.Equal(HttpStatusCode.ServiceUnavailable, tooMany.StatusCode);
        }
        [Fact]
        public async Task KestrelLimitsArePerOperationAndLargeFilesAreStreamed() {
            // Send a part above the default Kestrel ceiling, then verify the same body is rejected elsewhere.
            const int partSize = 32 * 1024 * 1024;
            using var storage = new Storage();
            await using var harness = await Harness.StartAsync(storage.Root, partSize, partSize + 1, kestrel: true);
            var session = await harness.SessionAsync(partSize + 1, partSize);
            var data = new byte[partSize];
            data[0] = 17;
            data[^1] = 31;
            using var accepted = await harness.PartAsync(session, 1, data, chunked: true);
            Assert.Equal(HttpStatusCode.NoContent, accepted.StatusCode);
            Assert.Equal("34078720", accepted.Headers.GetValues("X-Fixture-Limit").Single());
            using var last = await harness.PartAsync(session, 2, [42], chunked: true);
            Assert.Equal(HttpStatusCode.NoContent, last.StatusCode);
            using var complete = await harness.CompleteAsync(session);
            Assert.Equal(HttpStatusCode.Created, complete.StatusCode);
            Assert.Equal("0", complete.Headers.GetValues("X-Fixture-Limit").Single());
            var uri = new Uri(await complete.Content.ReadAsStringAsync(Token));
            using var download = await harness.Client.GetAsync("/temp" + uri.AbsolutePath, HttpCompletionOption.ResponseHeadersRead, Token);
            Assert.Equal(partSize + 1, download.Content.Headers.ContentLength);
            using var uploaded = await download.Content.ReadAsStreamAsync(Token);
            using var expected = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            expected.AppendData(data);
            expected.AppendData([42]);
            Assert.Equal(expected.GetHashAndReset(), await SHA256.HashDataAsync(uploaded, Token));
            using var unrelated = await harness.Client.PostAsync("/unrelated", new ByteArrayContent(data), Token);
            Assert.Equal(HttpStatusCode.RequestEntityTooLarge, unrelated.StatusCode);
        }
        [Fact]
        public async Task LegacyUploadAndInvalidDownloadRoutesRemainUnavailable() {
            // Preserve download fallback behavior while rejecting the former upload operation.
            using var storage = new Storage();
            await using var harness = await Harness.StartAsync(storage.Root, partSizeLimit: 8, fileSizeLimit: 2);
            using var legacy = new MultipartFormDataContent();
            legacy.Add(new ByteArrayContent([1]), "file", "report.txt");
            using var oldUpload = await harness.SendAsync(HttpMethod.Post, "", content: legacy);
            Assert.Equal(HttpStatusCode.MethodNotAllowed, oldUpload.StatusCode);
            var id = Guid.NewGuid().ToString("N");
            Directory.CreateDirectory(Path.Combine(storage.Root, id));
            File.WriteAllText(Path.Combine(storage.Root, "secret.txt"), "outside");
            foreach (var path in new[] { "", "/missing", $"/{id}/%2E%2E%2Fsecret.txt", $"/{id}/missing/extra" }) {
                using var missing = await harness.SendAsync(HttpMethod.Get, path);
                Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
            }
            using var head = await harness.SendAsync(HttpMethod.Head, $"/{id}/missing");
            Assert.Equal(HttpStatusCode.MethodNotAllowed, head.StatusCode);
            Assert.Equal(8, (await harness.SessionAsync(2, 8)).PartSize);
            File.WriteAllBytes(Path.Combine(storage.Root, id, "sample.unknown-extension"), [1, 2]);
            using var unknown = await harness.SendAsync(HttpMethod.Get, $"/{id}/sample.unknown-extension");
            Assert.Equal("application/octet-stream", unknown.Content.Headers.ContentType?.MediaType);
        }
        [Theory]
        [InlineData("", 1, 1, 1)]
        [InlineData("https://example.test/data", 1, 1, 1)]
        [InlineData("valid", 0, 1, 1)]
        [InlineData("valid", 1, 0, 1)]
        [InlineData("valid", 1, 1, 0)]
        [InlineData("valid", 1, 10001, 1)]
        [InlineData("valid", 1, long.MaxValue, int.MaxValue)]
        public void InvalidStorageOptionsAreRejected(string path, int expirationHours, long sizeLimit, int partSizeLimit) {
            // Reject invalid paths, nonpositive limits and impossible maximum-file negotiations at startup.
            using var storage = new Storage();
            var environment = new Microsoft.Extensions.Hosting.Internal.HostingEnvironment { ContentRootPath = storage.Root };
            Assert.ThrowsAny<ArgumentException>(() => new TempEndpoint(
                new TempEndpoint.Options { Directory = path, ExpirationTime = TimeSpan.FromHours(expirationHours), FileSizeLimit = sizeLimit, PartSizeLimit = partSizeLimit }, environment));
        }
    }
}
