using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text;

using DProjects.XShell.Configuration;
using DProjects.XShell.Endpoints;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.AspNetCore.WebUtilities;

namespace DProjects.XShell.Test {

    // Verifies temporary upload validation, download responses, limits, and expiration.
    public sealed class TempEndpointTests {

        // inner classes
        private sealed record UploadFile(string Filename, byte[] Contents);
        private sealed record EndpointResponse(int StatusCode, byte[] Body, string? ContentType, long? ContentLength,
            ContentDispositionHeaderValue? Disposition, string? ContentTypeOptions) {
            public string Text => Encoding.UTF8.GetString(Body);
        }
        private sealed class TempHarness(WebApplication app, TemporaryDirectory workspace) : IAsyncDisposable {
            public static readonly TimeSpan Expiration = TimeSpan.FromHours(1);
            private readonly HttpClient mClient = app.GetTestClient();

            public string Root => workspace.Root;

            public static async Task<TempHarness> StartAsync(long fileSizeLimit = 104857600) {
                // Exercise the configured endpoint through routing and multipart parsing.
                var workspace = new TemporaryDirectory();
                var builder = WebApplication.CreateBuilder();
                builder.WebHost.UseTestServer();
                builder.AddXShell(new ServerConfiguration {
                    Endpoints = [new ServerConfiguration.Endpoint {
                        Path = "/temp",
                        Handler = typeof(TempEndpoint).FullName!,
                        Options = JsonSerializer.SerializeToElement(new { directory = workspace.Root, fileSizeLimit })
                    }]
                });
                var app = builder.Build();
                try {
                    app.UseXShell();
                    await app.StartAsync(TestContext.Current.CancellationToken);
                    return new TempHarness(app, workspace);
                } catch {
                    await app.DisposeAsync();
                    workspace.Dispose();
                    throw;
                }
            }
            public async Task<EndpointResponse> SendAsync(string method, string path, params UploadFile[]? files) {
                // Send a request through the fixture pipeline and capture its response.
                using var request = new HttpRequestMessage(new HttpMethod(method), "/temp" + path);
                if (files is { Length: > 0 }) {
                    var form = new MultipartFormDataContent();
                    foreach (var file in files) form.Add(new ByteArrayContent(file.Contents), "arbitrary-field", file.Filename);
                    request.Content = form;
                } else if (files != null && method == HttpMethods.Post) {
                    var form = new MultipartFormDataContent();
                    form.Add(new StringContent("no file"), "text");
                    request.Content = form;
                }
                using var response = await mClient.SendAsync(request, TestContext.Current.CancellationToken);
                return new EndpointResponse((int)response.StatusCode, await response.Content.ReadAsByteArrayAsync(TestContext.Current.CancellationToken),
                    response.Content.Headers.ContentType?.ToString(), response.Content.Headers.ContentLength,
                    response.Content.Headers.ContentDisposition, response.Headers.TryGetValues("X-Content-Type-Options", out var options) ? options.Single() : null);
            }
            public async ValueTask DisposeAsync() {
                // Complete asynchronous cleanup after the fixture's work has finished.
                mClient.Dispose();
                await app.DisposeAsync();
                workspace.Dispose();
            }
        }
        private sealed class TemporaryDirectory : IDisposable {
            public string Root { get; } = Path.Combine(Path.GetTempPath(), "DProjects.XShell.Test", Guid.NewGuid().ToString("N"));

            public void Dispose() {
                // Delete the fixture's temporary files when it leaves scope.
                if (Directory.Exists(Root)) Directory.Delete(Root, recursive: true);
            }
        }

        // methods
        [Theory]
        [InlineData("")]
        [InlineData("/")]
        public async Task Upload_StoresExactBytesInOneGuidDirectoryAndReturnsTempUrl(string path) {
            // Verify that upload stores exact bytes in one GUID directory and returns temp URL.
            await using var harness = await TempHarness.StartAsync();
            byte[] contents = [0, 1, 127, 128, 255];

            var response = await harness.SendAsync(HttpMethods.Post, path, new UploadFile("report.txt", contents));

            Assert.Equal(StatusCodes.Status201Created, response.StatusCode);
            Assert.Equal("text/plain", response.ContentType);
            Assert.StartsWith("temp:/", response.Text);
            var directory = Assert.Single(Directory.GetDirectories(harness.Root));
            Assert.True(Guid.TryParse(Path.GetFileName(directory), out _));
            Assert.Equal(["report.txt"], Directory.GetFiles(directory).Select(Path.GetFileName));
            Assert.Equal(contents, File.ReadAllBytes(Path.Combine(directory, "report.txt")));
        }
        [Fact]
        public async Task UploadUrl_ReportsSizeMimeHashAndFutureExpiration() {
            // Verify that upload URL reports size mime hash and future expiration.
            await using var harness = await TempHarness.StartAsync();
            byte[] contents = [0, 1, 127, 128, 255];
            var before = DateTimeOffset.UtcNow.Add(TempHarness.Expiration).ToUnixTimeSeconds();

            var response = await harness.SendAsync(HttpMethods.Post, "", new UploadFile("report.txt", contents));

            var after = DateTimeOffset.UtcNow.Add(TempHarness.Expiration).ToUnixTimeSeconds();
            var url = new Uri(response.Text);
            var query = QueryHelpers.ParseQuery(url.Query);
            Assert.Equal(contents.Length.ToString(), query["size"].ToString());
            Assert.Equal("text/plain", query["type"].ToString());
            Assert.Equal(Convert.ToHexString(SHA256.HashData(contents)).ToLowerInvariant(), query["hash"].ToString());
            Assert.Matches("^[0-9a-f]{64}$", query["hash"].ToString());
            Assert.True(long.TryParse(query["expiration"], out var expiration));
            Assert.InRange(expiration, before, after);
        }
        [Theory]
        [InlineData("my report.txt", "my%20report.txt")]
        [InlineData("literal%20name.txt", "literal%2520name.txt")]
        public async Task Upload_EscapesFilenameAndReturnedUrlCanBeDownloaded(string filename, string escaped) {
            // Verify that upload escapes filename and returned URL can be downloaded.
            await using var harness = await TempHarness.StartAsync();
            byte[] contents = Encoding.UTF8.GetBytes("file with spaces");

            var upload = await harness.SendAsync(HttpMethods.Post, "", new UploadFile(filename, contents));
            var url = new Uri(upload.Text);
            var download = await harness.SendAsync(HttpMethods.Get, url.AbsolutePath);

            Assert.Equal(StatusCodes.Status201Created, upload.StatusCode);
            Assert.Contains(escaped, upload.Text);
            Assert.Equal([filename], Directory.GetFiles(Assert.Single(Directory.GetDirectories(harness.Root))).Select(Path.GetFileName));
            Assert.Equal(StatusCodes.Status200OK, download.StatusCode);
            Assert.Equal(contents, download.Body);
        }
        [Fact]
        public async Task Upload_EnforcesConfiguredFileSizeLimit() {
            // Verify that upload enforces configured file size limit.
            await using var harness = await TempHarness.StartAsync(fileSizeLimit: 2);

            var rejected = await harness.SendAsync(HttpMethods.Post, "", new UploadFile("large.txt", [1, 2, 3]));
            Assert.Equal(StatusCodes.Status413PayloadTooLarge, rejected.StatusCode);
            Assert.Empty(Directory.GetFileSystemEntries(harness.Root));

            var accepted = await harness.SendAsync(HttpMethods.Post, "", new UploadFile("small.txt", [1, 2]));
            Assert.Equal(StatusCodes.Status201Created, accepted.StatusCode);
        }
        [Theory]
        [InlineData(@"C:\fakepath\report.txt")]
        [InlineData("folder/report.txt")]
        public async Task Upload_StripsClientPathSegments(string clientFilename) {
            // Verify that upload strips client path segments.
            await using var harness = await TempHarness.StartAsync();

            var response = await harness.SendAsync(HttpMethods.Post, "", new UploadFile(clientFilename, [1, 2, 3]));

            Assert.Equal(StatusCodes.Status201Created, response.StatusCode);
            Assert.Equal("report.txt", Path.GetFileName(new Uri(response.Text).AbsolutePath));
            var directory = Assert.Single(Directory.GetDirectories(harness.Root));
            Assert.Equal(["report.txt"], Directory.GetFiles(directory, "*", SearchOption.AllDirectories).Select(Path.GetFileName));
            Assert.Empty(Directory.GetDirectories(directory, "*", SearchOption.AllDirectories));
        }
        [Fact]
        public async Task NonFormPost_Returns415WithoutCreatingUpload() {
            // Verify that non form post returns 415 without creating upload.
            await using var harness = await TempHarness.StartAsync();

            var response = await harness.SendAsync(HttpMethods.Post, "", (UploadFile[]?)null);

            Assert.Equal(StatusCodes.Status415UnsupportedMediaType, response.StatusCode);
            Assert.Empty(Directory.GetFileSystemEntries(harness.Root));
        }
        [Fact]
        public async Task FormWithNoFiles_Returns400WithoutCreatingUpload() {
            // Verify that form with no files returns 400 without creating upload.
            await using var harness = await TempHarness.StartAsync();

            var response = await harness.SendAsync(HttpMethods.Post, "", []);

            Assert.Equal(StatusCodes.Status400BadRequest, response.StatusCode);
            Assert.Empty(Directory.GetFileSystemEntries(harness.Root));
        }
        [Fact]
        public async Task FormWithMultipleFiles_Returns400WithoutCreatingUpload() {
            // Verify that form with multiple files returns 400 without creating upload.
            await using var harness = await TempHarness.StartAsync();

            var response = await harness.SendAsync(HttpMethods.Post, "", new UploadFile("one.txt", [1]), new UploadFile("two.txt", [2]));

            Assert.Equal(StatusCodes.Status400BadRequest, response.StatusCode);
            Assert.Empty(Directory.GetFileSystemEntries(harness.Root));
        }
        [Theory]
        [InlineData(".")]
        [InlineData("..")]
        public async Task InvalidFilename_Returns400WithoutCreatingUpload(string filename) {
            // Verify that invalid filename returns 400 without creating upload.
            await using var harness = await TempHarness.StartAsync();

            var response = await harness.SendAsync(HttpMethods.Post, "", new UploadFile(filename, [1]));

            Assert.Equal(StatusCodes.Status400BadRequest, response.StatusCode);
            Assert.Empty(Directory.GetFileSystemEntries(harness.Root));
        }
        [Fact]
        public async Task Get_ReturnsUploadedBytesLengthAndContentType() {
            // Verify that get returns uploaded bytes length and content type.
            await using var harness = await TempHarness.StartAsync();
            byte[] contents = [0, 1, 127, 128, 255];
            var upload = await harness.SendAsync(HttpMethods.Post, "", new UploadFile("file.txt", contents));

            var response = await harness.SendAsync(HttpMethods.Get, new Uri(upload.Text).AbsolutePath);

            Assert.Equal(StatusCodes.Status201Created, upload.StatusCode);
            Assert.Equal(StatusCodes.Status200OK, response.StatusCode);
            Assert.Equal(contents, response.Body);
            Assert.Equal(contents.LongLength, response.ContentLength);
            Assert.StartsWith("text/plain", response.ContentType);
            Assert.Equal("inline", response.Disposition?.DispositionType);
            Assert.Equal("nosniff", response.ContentTypeOptions);
        }
        [Fact]
        public async Task Get_UnknownExtensionUsesOctetStream() {
            // Verify that get unknown extension uses octet stream.
            await using var harness = await TempHarness.StartAsync();
            var upload = await harness.SendAsync(HttpMethods.Post, "", new UploadFile("file.xshellunknown", [1, 2]));

            var response = await harness.SendAsync(HttpMethods.Get, new Uri(upload.Text).AbsolutePath);

            Assert.Equal(StatusCodes.Status200OK, response.StatusCode);
            Assert.Equal("application/octet-stream", response.ContentType);
            Assert.Equal("attachment", response.Disposition?.DispositionType);
            Assert.Equal("file.xshellunknown", response.Disposition?.FileNameStar);
            Assert.Equal("nosniff", response.ContentTypeOptions);
        }
        [Fact]
        public async Task Get_InvalidGuidReturns404() {
            // Verify that GET invalid GUID returns 404.
            await using var harness = await TempHarness.StartAsync();

            var response = await harness.SendAsync(HttpMethods.Get, "/not-a-guid/file.txt");

            Assert.Equal(StatusCodes.Status404NotFound, response.StatusCode);
        }
        [Fact]
        public async Task Get_MissingFileReturns404() {
            // Verify that GET missing file returns 404.
            await using var harness = await TempHarness.StartAsync();

            var response = await harness.SendAsync(HttpMethods.Get, "/" + Guid.NewGuid().ToString("N") + "/missing.txt");

            Assert.Equal(StatusCodes.Status404NotFound, response.StatusCode);
        }
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task Get_MalformedPathReturns404(bool extraSegment) {
            // Verify that GET malformed path returns 404.
            await using var harness = await TempHarness.StartAsync();
            var path = "/" + Guid.NewGuid().ToString("N") + (extraSegment ? "/file/extra" : "");

            var response = await harness.SendAsync(HttpMethods.Get, path);

            Assert.Equal(StatusCodes.Status404NotFound, response.StatusCode);
        }
        [Theory]
        [InlineData("../secret.txt")]
        [InlineData("%2E%2E%2Fsecret.txt")]
        [InlineData("%2E%2E%5Csecret.txt")]
        public async Task Get_TraversalCannotReadOutsideGuidDirectory(string filename) {
            // Verify that GET traversal cannot read outside GUID directory.
            await using var harness = await TempHarness.StartAsync();
            var id = Guid.NewGuid().ToString("N");
            Directory.CreateDirectory(Path.Combine(harness.Root, id));
            File.WriteAllText(Path.Combine(harness.Root, "secret.txt"), "outside secret");
            File.WriteAllText(Path.Combine(harness.Root, id, "allowed.txt"), "allowed");

            var response = await harness.SendAsync(HttpMethods.Get, "/" + id + "/" + filename);

            Assert.Equal(StatusCodes.Status404NotFound, response.StatusCode);
            Assert.DoesNotContain("outside secret", response.Text);
        }
        [Fact]
        public async Task GetAtTempRoot_Returns404() {
            // Verify that GET at temp root returns 404.
            await using var harness = await TempHarness.StartAsync();

            var response = await harness.SendAsync(HttpMethods.Get, "");

            Assert.Equal(StatusCodes.Status404NotFound, response.StatusCode);
            Assert.Empty(Directory.GetFileSystemEntries(harness.Root));
        }
        [Fact]
        public async Task PostBelowTempRoot_Returns405() {
            // Verify that post below temp root returns 405.
            await using var harness = await TempHarness.StartAsync();

            var response = await harness.SendAsync(HttpMethods.Post, "/something", new UploadFile("file.txt", [1]));

            Assert.Equal(StatusCodes.Status405MethodNotAllowed, response.StatusCode);
            Assert.Empty(Directory.GetFileSystemEntries(harness.Root));
        }
        [Theory]
        [InlineData("PUT")]
        [InlineData("HEAD")]
        [InlineData("DELETE")]
        public async Task UnsupportedMethodInsideTempRoot_Returns405(string method) {
            // Verify that unsupported method inside temp root returns 405.
            await using var harness = await TempHarness.StartAsync();

            var response = await harness.SendAsync(method, "/" + Guid.NewGuid().ToString("N") + "/file.txt");

            Assert.Equal(StatusCodes.Status405MethodNotAllowed, response.StatusCode);
        }
        [Fact]
        public void ProgrammaticHosting_ResolvesRelativePathAgainstContentRootAndExpiresUploads() {
            // Verify that programmatic hosting resolves relative path against content root and expires uploads.
            using var workspace = new TemporaryDirectory();
            var options = new TempEndpoint.Options { Directory = "./uploads" };
            using var endpoint = new TempEndpoint(options,
                new Microsoft.Extensions.Hosting.Internal.HostingEnvironment { ContentRootPath = workspace.Root });
            var root = Path.Combine(workspace.Root, "uploads");
            var upload = Directory.CreateDirectory(Path.Combine(root, Guid.NewGuid().ToString("N")));
            var other = Directory.CreateDirectory(Path.Combine(root, "unrelated"));

            Assert.Equal(104857600, options.FileSizeLimit);
            Assert.Equal(TimeSpan.FromHours(1), options.ExpirationTime);
            endpoint.RemoveExpiredFiles(upload.CreationTimeUtc.AddMinutes(59));
            Assert.True(Directory.Exists(upload.FullName));
            endpoint.RemoveExpiredFiles(upload.CreationTimeUtc.AddMinutes(61));
            Assert.False(Directory.Exists(upload.FullName));
            Assert.True(Directory.Exists(other.FullName));
        }
        [Theory]
        [InlineData("", 1, 1)]
        [InlineData("https://example.test/data", 1, 1)]
        [InlineData("valid", 0, 1)]
        [InlineData("valid", 1, 0)]
        public void InvalidStorageOptions_AreRejected(string path, int expirationHours, long sizeLimit) {
            // Verify that invalid storage options are rejected.
            using var workspace = new TemporaryDirectory();
            var environment = new Microsoft.Extensions.Hosting.Internal.HostingEnvironment { ContentRootPath = workspace.Root };
            Assert.ThrowsAny<ArgumentException>(() => new TempEndpoint(
                new TempEndpoint.Options { Directory = path, ExpirationTime = TimeSpan.FromHours(expirationHours), FileSizeLimit = sizeLimit }, environment));
        }
        [Fact]
        public void FileInPlaceOfStorageDirectory_IsRejected() {
            // Verify that file in place of storage directory is rejected.
            using var workspace = new TemporaryDirectory();
            Directory.CreateDirectory(workspace.Root);
            var path = Path.Combine(workspace.Root, "file");
            File.WriteAllText(path, "");
            var environment = new Microsoft.Extensions.Hosting.Internal.HostingEnvironment { ContentRootPath = workspace.Root };
            Assert.ThrowsAny<IOException>(() => new TempEndpoint(new TempEndpoint.Options { Directory = path }, environment));
        }
    }
}
