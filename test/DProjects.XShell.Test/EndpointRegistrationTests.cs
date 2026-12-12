using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Endpoints;
using DProjects.XShell.Middlewares;
using DProjects.XShell.Services.Auth.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    public sealed class EndpointRegistrationTests {

        private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

        // methods
        [Fact]
        public async Task ExternalDeclarationsHaveIndependentOptionsAndAreDisposedByTheHost() {
            var builder = CreateBuilder();
            var disposals = new List<string>();
            builder.Services.AddSingleton(disposals);
            builder.AddXShell(new ServerConfiguration {
                Endpoints = [
                    Endpoint<ProbeEndpoint>("/first", new { value = "one" }),
                    Endpoint<ProbeEndpoint>("/second", new { value = "two" })
                ],
                Middlewares = [new() { Path = "/legacy", Handler = typeof(PublishingMiddleware).AssemblyQualifiedName! }, Spa()]
            });

            await using (var app = builder.Build()) {
                app.UseXShell();
                await app.StartAsync(Cancellation);
                using var client = app.GetTestClient();
                Assert.Equal("one:True", await client.GetStringAsync("/first/probe", Cancellation));
                Assert.Equal("two:True", await client.GetStringAsync("/second/probe", Cancellation));
                var bootstrap = await client.GetStringAsync("/friendly/route", Cancellation);
                Assert.Contains("name=\"xshell:services.probe.options.one\" content=\"&quot;/first&quot;\"", bootstrap);
                Assert.Contains("name=\"xshell:services.probe.options.two\" content=\"&quot;/second&quot;\"", bootstrap);
                Assert.Contains("name=\"xshell:services.temp.options.url\" content=\"&quot;/legacy&quot;\"", bootstrap);

                using var legacy = await client.GetAsync("/legacy", Cancellation);
                Assert.Equal(HttpStatusCode.NoContent, legacy.StatusCode);
                using var document = await client.GetAsync("/openapi/v1.json", Cancellation);
                Assert.Equal("text/html", document.Content.Headers.ContentType?.MediaType);
                Assert.Empty(disposals);
            }
            Assert.Equal(["one", "two"], disposals.Order(StringComparer.Ordinal));
        }

        [Fact]
        public void MiddlewareAndEndpointPublicationsShareConflictDetection() {
            var builder = CreateBuilder();
            var exception = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration {
                Endpoints = [Endpoint<TempEndpoint>("/temp", new { directory = "private-directory" })],
                Middlewares = [new() { Path = "/legacy", Handler = typeof(PublishingMiddleware).AssemblyQualifiedName! }]
            }));

            Assert.Contains("endpoints[0].GetClientConfiguration: Conflicting contribution at 'services.temp.options.url' from middlewares[0]", exception.Message);
        }

        [Fact]
        public async Task ProtectedTempRejectsPublicAliasesOfItsStorage() {
            var builder = CreateBuilder();
            var directory = Directory.CreateTempSubdirectory("xshell-temp-alias-");
            try {
                builder.AddXShell(new ServerConfiguration {
                    Auth = Auth(),
                    Endpoints = [Endpoint<TempEndpoint>("/uploads", new { directory = directory.FullName }, "uploads")],
                    Middlewares = [new() {
                        Path = "/public", Handler = typeof(StaticFilesMiddleware).FullName!,
                        Options = JsonSerializer.SerializeToElement(new { directory = directory.FullName })
                    }]
                });
                await using var app = builder.Build();
                Assert.Contains("Overlapping middleware resource directories", Assert.Throws<ServerConfigurationException>(app.UseXShell).Message);
            } finally {
                directory.Delete(recursive: true);
            }
        }

        [Fact]
        public async Task ConfiguredTempUsesNativeAuthorizationAndDocumentsTheHttpContract() {
            var directory = Directory.CreateTempSubdirectory("xshell-temp-openapi-");
            try {
                var builder = CreateBuilder();
                builder.Services.AddSingleton(new List<string>());
                builder.AddXShell(new ServerConfiguration {
                    Server = new() { OpenApi = true },
                    Auth = Auth(),
                    Endpoints = [
                        Endpoint<TempEndpoint>("/demo/uploads", new { directory = directory.FullName }, "uploads"),
                        Endpoint<ProbeEndpoint>("/unprotected", new { value = "public" })
                    ],
                    Middlewares = [Spa()]
                });
                await using var app = builder.Build();
                app.UseXShell();
                await app.StartAsync(Cancellation);
                using var client = app.GetTestClient();
                client.BaseAddress = new Uri("https://localhost");

                // Native authorization challenges anonymous uploads and forbids a key without the required role.
                using var anonymous = await Request(client, HttpMethod.Post, "/demo/uploads");
                using var forbidden = await Request(client, HttpMethod.Post, "/demo/uploads", "reader-key");
                Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
                Assert.Equal(HttpStatusCode.Forbidden, forbidden.StatusCode);
                AssertPrivate(anonymous);
                AssertPrivate(forbidden);
                Assert.Empty(directory.GetFileSystemInfos());

                using var upload = await Request(client, HttpMethod.Post, "/demo/uploads/", "writer-key");
                Assert.Equal(HttpStatusCode.Created, upload.StatusCode);
                Assert.Null(upload.Headers.Location);
                var id = new Uri(await upload.Content.ReadAsStringAsync(Cancellation));
                using var deniedDownload = await Request(client, HttpMethod.Get, "/demo/uploads" + id.AbsolutePath);
                using var download = await Request(client, HttpMethod.Get, "/demo/uploads" + id.AbsolutePath, "writer-key");
                Assert.Equal(HttpStatusCode.Unauthorized, deniedDownload.StatusCode);
                Assert.Equal(HttpStatusCode.OK, download.StatusCode);
                AssertPrivate(download);
                Assert.Equal("temporary contents", await download.Content.ReadAsStringAsync(Cancellation));
                using var deniedFallback = await Request(client, HttpMethod.Get, "/demo/uploads/missing");
                Assert.Equal(HttpStatusCode.Unauthorized, deniedFallback.StatusCode);

                // Inspect the native document for both mounted Temp operations and the public endpoint.
                using var document = await client.GetAsync("/openapi/v1.json", Cancellation);
                Assert.Equal(HttpStatusCode.OK, document.StatusCode);
                var json = await document.Content.ReadAsStringAsync(Cancellation);
                Assert.DoesNotContain("secretHash", json);
                Assert.DoesNotContain("xshell-temp-openapi-", json);
                using var parsed = JsonDocument.Parse(json);
                var root = parsed.RootElement;
                var paths = root.GetProperty("paths");
                Assert.Equal(3, paths.EnumerateObject().Count());
                var post = paths.GetProperty("/demo/uploads").GetProperty("post");
                var get = paths.GetProperty("/demo/uploads/{id}/{filename}").GetProperty("get");
                var body = post.GetProperty("requestBody");
                Assert.True(body.GetProperty("required").GetBoolean());
                var file = body.GetProperty("content").GetProperty("multipart/form-data").GetProperty("schema").GetProperty("properties").GetProperty("file");
                Assert.Equal("binary", file.GetProperty("format").GetString());
                Assert.Equal("string", post.GetProperty("responses").GetProperty("201").GetProperty("content")
                    .GetProperty("text/plain").GetProperty("schema").GetProperty("type").GetString());
                Assert.Equal("binary", get.GetProperty("responses").GetProperty("200").GetProperty("content")
                    .GetProperty("application/octet-stream").GetProperty("schema").GetProperty("format").GetString());
                Assert.Equal(["filename", "id"], get.GetProperty("parameters").EnumerateArray().Select(parameter => {
                    Assert.Equal("path", parameter.GetProperty("in").GetString());
                    Assert.True(parameter.GetProperty("required").GetBoolean());
                    return parameter.GetProperty("name").GetString();
                }).Order(StringComparer.Ordinal));
                Assert.Equal(["201", "400", "401", "403", "413", "415"], post.GetProperty("responses").EnumerateObject().Select(response => response.Name).Order());
                Assert.Equal(["200", "401", "403", "404"], get.GetProperty("responses").EnumerateObject().Select(response => response.Name).Order());
                Assert.Contains("uploads", post.GetProperty("description").GetString());
                foreach (var operation in new[] { get, post }) {
                    Assert.True(Assert.Single(operation.GetProperty("security").EnumerateArray()).TryGetProperty("key", out _));
                }
                var scheme = root.GetProperty("components").GetProperty("securitySchemes").GetProperty("key");
                Assert.Equal("apiKey", scheme.GetProperty("type").GetString());
                Assert.Equal("header", scheme.GetProperty("in").GetString());
                Assert.Equal("X-Temp-Key", scheme.GetProperty("name").GetString());
                Assert.False(paths.GetProperty("/unprotected/probe").GetProperty("get").TryGetProperty("security", out _));
            } finally {
                directory.Delete(recursive: true);
            }
        }

        // methods (private)
        private static void AssertPrivate(HttpResponseMessage response) {
            Assert.True(response.Headers.CacheControl?.Private);
            Assert.True(response.Headers.CacheControl?.NoStore);
        }

        private static WebApplicationBuilder CreateBuilder() {
            var builder = WebApplication.CreateBuilder();
            builder.WebHost.UseTestServer();
            return builder;
        }

        private static ServerConfiguration.Endpoint Endpoint<T>(string path, object options, string? authorization = null) where T : IEndpoint => new() {
            Path = path, Handler = typeof(T).AssemblyQualifiedName!, Options = JsonSerializer.SerializeToElement(options), Authorization = authorization
        };

        private static ServerConfiguration.Middleware Spa() => new() {
            Handler = typeof(XShellWebMiddleware).FullName!,
            Options = JsonSerializer.SerializeToElement(new { module = "module:x-demo:0.9.0", repositories = new[] { "/repository/index.json" } })
        };

        private static ServerConfiguration.AuthOptions Auth() => new() {
            Authentication = new() {
                Schemes = new() {
                    ["key"] = new() {
                        Handler = typeof(ApiKeyAuthentication).FullName!,
                        Options = JsonSerializer.SerializeToElement(new {
                            headerName = "X-Temp-Key",
                            credentials = new {
                                writer = new { secretHash = Hash("writer-key"), claims = new[] { new { type = "role", value = "writer" } } },
                                reader = new { secretHash = Hash("reader-key") }
                            }
                        })
                    }
                }
            },
            Authorization = new() { Policies = new() { ["uploads"] = new() { Schemes = ["key"], Roles = ["writer"] } } }
        };

        private static string Hash(string key) => Convert.ToBase64String(SHA256.HashData(Encoding.UTF8.GetBytes(key)));

        private static async Task<HttpResponseMessage> Request(HttpClient client, HttpMethod method, string path, string? key = null) {
            using var request = new HttpRequestMessage(method, path);
            if (key != null) request.Headers.Add("X-Temp-Key", key);
            if (method == HttpMethod.Post) {
                var multipart = new MultipartFormDataContent();
                multipart.Add(new StringContent("temporary contents"), "upload", "report.txt");
                request.Content = multipart;
            }
            return await client.SendAsync(request, Cancellation);
        }

        // External endpoint and middleware fixtures exercise configured type resolution and the contribution convention.
        public sealed class ProbeEndpoint(ProbeEndpoint.Options options, List<string> disposals) : IEndpoint, IDisposable {
            public sealed class Options {
                public required string Value { get; init; }
                internal bool Published { get; set; }
            }

            public static Dictionary<string, object?> GetClientConfiguration(string path, Options options) {
                options.Published = true;
                return new() { [$"services.probe.options.{options.Value}"] = path };
            }

            public void Map(IEndpointRouteBuilder endpoints) => endpoints.MapGet("/probe", () => $"{options.Value}:{options.Published}");
            public void Dispose() => disposals.Add(options.Value);
        }

        public sealed class PublishingMiddleware {
            public PublishingMiddleware(RequestDelegate _) { }
            public static Dictionary<string, object?> GetClientConfiguration(string path) => new() { ["services.temp.options.url"] = path };
            public Task InvokeAsync(HttpContext context) {
                context.Response.StatusCode = StatusCodes.Status204NoContent;
                return Task.CompletedTask;
            }
        }
    }
}
