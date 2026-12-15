using System.Net;
using System.Net.Http.Json;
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

    // Exercises endpoint activation, native authorization, and the OpenAPI documents scoped to endpoint declarations.
    public sealed class EndpointRegistrationTests {

        // inner classes
        // External endpoint and middleware fixtures exercise configured type resolution and the contribution convention.
        [OpenApiMetadata("Probe API", "2.4.0", Description = "Read a probe value.")]
        public sealed class ProbeEndpoint(ProbeEndpoint.Options options, List<string> disposals) : IEndpoint, IDisposable {
            public sealed class Options {
                public required string Value { get; init; }
                public string Route { get; init; } = "/probe";
                internal bool Published { get; set; }
            }

            public static Dictionary<string, object?> GetXShellConfiguration(string path, Options options) {
                // Publish the fixture's structured configuration so the test can inspect the resulting snapshot.
                options.Published = true;
                return new() { ["services"] = new { probe = new { options = new Dictionary<string, string> { [options.Value] = path } } } };
            }
            public void Map(IEndpointRouteBuilder endpoints) {
                // Map the fixture route and expose the options used for activation.
                endpoints.MapGet(options.Route, () => $"{options.Value}:{options.Published}");
            }
            public void Dispose() {
                // Record fixture disposal so the test can check the host's ownership.
                disposals.Add(options.Value);
            }
        }

        public sealed class PublishingMiddleware {
            public PublishingMiddleware(RequestDelegate _) { }

            public static Dictionary<string, object?> GetXShellConfiguration(string path) {
                // Publish the fixture's structured configuration so the test can inspect the resulting snapshot.
                return new() { ["services"] = new { temp = new { options = new { providers = new { @default = new { options = new { url = path } } } } } } };
            }
            public Task InvokeAsync(HttpContext context) {
                // Return an empty fixture response after middleware activation.
                context.Response.StatusCode = StatusCodes.Status204NoContent;
                return Task.CompletedTask;
            }
        }

        public sealed class PayloadEndpoint : IEndpoint {
            public sealed record Payload(string Value);

            public void Map(IEndpointRouteBuilder endpoints) {
                // Expose the fixture payload for inspection by the OpenAPI tests.
                endpoints.MapGet("/probe", () => new Payload("public"));
            }
        }

        // props
        private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

        // methods
        [Fact]
        public async Task ExternalDeclarationsHaveIndependentOptionsAndAreDisposedByTheHost() {
            // Verify that external declarations have independent options and are disposed by the host.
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
                using var index = BootstrapFilesBuilderTests.ReadEmbeddedConfiguration(await client.GetStringAsync("/index.js", Cancellation));
                var services = index.RootElement.GetProperty("xshell").GetProperty("services");
                var probe = services.GetProperty("probe").GetProperty("options");
                Assert.Equal("/first", probe.GetProperty("one").GetString());
                Assert.Equal("/second", probe.GetProperty("two").GetString());
                var provider = services.GetProperty("temp").GetProperty("options").GetProperty("providers").GetProperty("default");
                Assert.Equal("/legacy", provider.GetProperty("options").GetProperty("url").GetString());

                using var legacy = await client.GetAsync("/legacy", Cancellation);
                Assert.Equal(HttpStatusCode.NoContent, legacy.StatusCode);
                using var document = await client.GetAsync("/first/openapi.json", Cancellation);
                Assert.Equal("text/html", document.Content.Headers.ContentType?.MediaType);
                Assert.Empty(disposals);
            }
            Assert.Equal(["one", "two"], disposals.Order(StringComparer.Ordinal));
        }
        [Theory]
        [InlineData("", "", "/")]
        [InlineData("/", "/gateway", "/gateway")]
        [InlineData("/api/outer", "/gateway", "/gateway/api/outer")]
        public async Task DocumentsAreScopedToTheirDeclaration(string mount, string pathBase, string serverUrl) {
            // Verify that documents are scoped to their declaration.
            var builder = CreateBuilder();
            builder.Services.AddSingleton(new List<string>());
            var prefix = mount.TrimEnd('/');
            builder.AddXShell(new ServerConfiguration {
                Endpoints = [
                    Endpoint<ProbeEndpoint>(mount, new { value = "outer", route = "/outer" }, openApi: true),
                    Endpoint<ProbeEndpoint>(prefix + "/nested", new { value = "nested", route = "/inner" }, openApi: true),
                    Endpoint<ProbeEndpoint>(mount, new { value = "disabled", route = "/disabled" })
                ],
                Middlewares = [new() { Path = prefix + "/openapi.json", Handler = typeof(PublishingMiddleware).AssemblyQualifiedName! }]
            });
            await using var app = builder.Build();
            if (pathBase.Length != 0) app.UsePathBase(pathBase);
            app.UseRouting();
            app.MapGet(prefix + "/unrelated", () => "embedding host");
            app.UseXShell();
            await app.StartAsync(Cancellation);
            using var client = app.GetTestClient();

            var outer = pathBase + prefix;
            using var document = JsonDocument.Parse(await client.GetStringAsync(outer + "/openapi.json", Cancellation));
            Assert.Equal(serverUrl, document.RootElement.GetProperty("servers")[0].GetProperty("url").GetString());
            Assert.Equal("/outer", Assert.Single(document.RootElement.GetProperty("paths").EnumerateObject()).Name);
            using var nested = JsonDocument.Parse(await client.GetStringAsync(outer + "/nested/openapi.json", Cancellation));
            Assert.Equal(outer + "/nested", nested.RootElement.GetProperty("servers")[0].GetProperty("url").GetString());
            Assert.Equal("/inner", Assert.Single(nested.RootElement.GetProperty("paths").EnumerateObject()).Name);
            foreach (var root in new[] { document.RootElement, nested.RootElement }) {
                var info = root.GetProperty("info");
                Assert.Equal("Probe API", info.GetProperty("title").GetString());
                Assert.Equal("Read a probe value.", info.GetProperty("description").GetString());
                Assert.Equal("2.4.0", info.GetProperty("version").GetString());
                Assert.StartsWith("3.0.", root.GetProperty("openapi").GetString());
            }
            using var oldGlobal = await client.GetAsync(pathBase + "/openapi/v1.json", Cancellation);
            Assert.Equal(HttpStatusCode.NotFound, oldGlobal.StatusCode);
        }
        [Fact]
        public async Task NestedEndpointServicesEnforceTheirOwnPoliciesForOperationsAndDocuments() {
            // Mount a reader-accessible service below a Me service that requires the writer role.
            const string outer = "/api/me";
            const string nested = outer + "/nested";
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = Auth(),
                Endpoints = [
                    Endpoint<MeEndpoint>(outer, new { }, "uploads", openApi: true),
                    Endpoint<PayloadEndpoint>(nested, new { }, "signed-in", openApi: true)
                ]
            });
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(Cancellation);
            using var client = app.GetTestClient();
            client.BaseAddress = new Uri("https://localhost");

            // Both services challenge anonymous requests, and only the outer service forbids the reader.
            foreach (var (target, readerStatus) in new[] {
                (outer, HttpStatusCode.Forbidden), (outer + "/openapi.json", HttpStatusCode.Forbidden),
                (nested + "/probe", HttpStatusCode.OK), (nested + "/openapi.json", HttpStatusCode.OK)
            }) {
                using var anonymous = await Request(client, HttpMethod.Get, target);
                using var reader = await Request(client, HttpMethod.Get, target, "reader-key");
                using var writer = await Request(client, HttpMethod.Get, target, "writer-key");
                Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
                Assert.Equal(readerStatus, reader.StatusCode);
                Assert.Equal(HttpStatusCode.OK, writer.StatusCode);
                AssertPrivate(anonymous);
                AssertPrivate(reader);
                AssertPrivate(writer);
            }
        }
        [Fact]
        public async Task SelectedDocumentSkipsConfiguredHandlersAndRetainsSecurityAndHostMiddleware() {
            // Verify that selected document skips configured handlers and retains security and host middleware.
            const string path = "/docs/openapi.json";
            const string origin = "https://client.example";
            var directory = Directory.CreateTempSubdirectory("xshell-openapi-routing-");
            try {
                await File.WriteAllTextAsync(Path.Combine(directory.FullName, "openapi.json"), """{"source":"static file"}""", Cancellation);
                await File.WriteAllTextAsync(Path.Combine(directory.FullName, "manual.txt"), "static file", Cancellation);
                var builder = CreateBuilder();
                builder.AddXShell(new ServerConfiguration {
                    Server = new() { TrustedProxies = ["192.0.2.10"] },
                    Auth = Auth(),
                    Cors = new() { Origins = [origin], Methods = ["GET"], Headers = ["X-Temp-Key"] },
                    Endpoints = [Endpoint<PayloadEndpoint>("/docs", new { }, "signed-in", openApi: true)],
                    Middlewares = [
                        new() {
                            Path = "/docs", Handler = typeof(StaticFilesMiddleware).FullName!, Authorization = "uploads",
                            Options = JsonSerializer.SerializeToElement(new { directory = directory.FullName })
                        },
                        Spa()
                    ]
                });
                await using var app = builder.Build();
                app.Use(async (context, next) => {
                    // Set the immediate connection peer for the forwarding tests.
                    if (IPAddress.TryParse(context.Request.Headers["X-Test-Peer"], out var peer)) context.Connection.RemoteIpAddress = peer;
                    context.Response.Headers["X-Host-Before"] = "passed";
                    await next(context);
                });
                app.UseXShell();
                app.Use(async (context, next) => {
                    context.Response.Headers["X-Host-After"] = "passed";
                    // A host middleware can still end the request before native endpoint dispatch.
                    if (context.Request.Query.ContainsKey("stop")) context.Response.StatusCode = StatusCodes.Status418ImATeapot;
                    else await next(context);
                });
                await app.StartAsync(Cancellation);
                using var client = app.GetTestClient();
                client.BaseAddress = new Uri("https://localhost");

                // Preflight passes through CORS and the selected document still enforces the static mount's writer policy.
                using var preflight = new HttpRequestMessage(HttpMethod.Options, path);
                preflight.Headers.Add("Origin", origin);
                preflight.Headers.Add("Access-Control-Request-Method", "GET");
                preflight.Headers.Add("Access-Control-Request-Headers", "X-Temp-Key");
                using var preflightResponse = await client.SendAsync(preflight, Cancellation);
                Assert.Equal(HttpStatusCode.NoContent, preflightResponse.StatusCode);
                Assert.Contains("X-Temp-Key", Assert.Single(preflightResponse.Headers.GetValues("Access-Control-Allow-Headers")));
                using var reader = await Request(client, HttpMethod.Get, path, "reader-key");
                Assert.Equal(HttpStatusCode.Forbidden, reader.StatusCode);

                // Trusted forwarding enables HTTPS authentication and host middleware runs on both sides of XShell.
                using var untrusted = await ForwardedRequest("192.0.2.11");
                Assert.Equal(HttpStatusCode.Unauthorized, untrusted.StatusCode);
                using var document = await ForwardedRequest("192.0.2.10");
                Assert.Equal(HttpStatusCode.OK, document.StatusCode);
                Assert.Equal(origin, Assert.Single(document.Headers.GetValues("Access-Control-Allow-Origin")));
                Assert.Equal("passed", Assert.Single(document.Headers.GetValues("X-Host-Before")));
                Assert.Equal("passed", Assert.Single(document.Headers.GetValues("X-Host-After")));
                using var json = JsonDocument.Parse(await document.Content.ReadAsStringAsync(Cancellation));
                Assert.Equal("/probe", Assert.Single(json.RootElement.GetProperty("paths").EnumerateObject()).Name);

                using var stopped = await Request(client, HttpMethod.Get, path + "?stop", "writer-key");
                Assert.Equal(418, (int)stopped.StatusCode);
                using var asset = await Request(client, HttpMethod.Get, "/docs/manual.txt", "writer-key");
                Assert.Equal("static file", await asset.Content.ReadAsStringAsync(Cancellation));

                async Task<HttpResponseMessage> ForwardedRequest(string peer) {
                    // Send the request through the test host with the headers and body needed by the endpoint fixture.
                    using var request = new HttpRequestMessage(HttpMethod.Get, "http://localhost" + path);
                    request.Headers.Add("Origin", origin);
                    request.Headers.Add("X-Test-Peer", peer);
                    request.Headers.Add("X-Forwarded-For", "192.0.2.20");
                    request.Headers.Add("X-Forwarded-Proto", "https");
                    request.Headers.Add("X-Temp-Key", "writer-key");
                    return await client.SendAsync(request, Cancellation);
                }
            } finally {
                directory.Delete(recursive: true);
            }
        }
        [Theory]
        [InlineData("document")]
        [InlineData("operation")]
        [InlineData("host")]
        public async Task ReservedDocumentRouteConflictsFailAtStartup(string conflict) {
            // Verify that reserved document route conflicts fail at startup.
            var builder = CreateBuilder();
            builder.Services.AddSingleton(new List<string>());
            var first = Endpoint<ProbeEndpoint>("/probe", new { value = "first" }, openApi: true);
            var declarations = conflict switch {
                "document" => new[] { first, Endpoint<ProbeEndpoint>("/PROBE", new { value = "second", route = "/second" }, openApi: true) },
                "operation" => new[] { Endpoint<ProbeEndpoint>("/probe", new { value = "first", route = "/openapi.json/" }, openApi: true) },
                _ => new[] { first }
            };
            builder.AddXShell(new ServerConfiguration { Endpoints = declarations });
            await using var app = builder.Build();
            app.UseXShell();
            if (conflict == "host") app.MapPost("/probe/openapi.json", () => "embedding host");

            var error = await Assert.ThrowsAsync<ServerConfigurationException>(() => app.StartAsync(Cancellation));
            Assert.Contains("endpoints[0].openApi: The reserved document route", error.Message);
        }
        [Fact]
        public void MiddlewareAndEndpointPublicationsShareConflictDetection() {
            // Verify that middleware and endpoint publications share conflict detection.
            var builder = CreateBuilder();
            var exception = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration {
                Endpoints = [Endpoint<TempEndpoint>("/temp", new { directory = "private-directory" })],
                Middlewares = [new() { Path = "/legacy", Handler = typeof(PublishingMiddleware).AssemblyQualifiedName! }]
            }));

            Assert.Contains("endpoints[0].GetXShellConfiguration: Conflicting contribution at 'services.temp.options.providers.default.options.url' from middlewares[0]", exception.Message);
        }
        [Fact]
        public async Task ProtectedTempRejectsPublicAliasesOfItsStorage() {
            // Verify that protected temp rejects public aliases of its storage.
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
            // Verify that configured temp uses native authorization and documents the HTTP contract.
            var directory = Directory.CreateTempSubdirectory("xshell-temp-openapi-");
            try {
                var builder = CreateBuilder();
                builder.AddXShell(new ServerConfiguration {
                    Auth = Auth(),
                    Endpoints = [
                        Endpoint<TempEndpoint>("/demo/uploads", new { directory = directory.FullName }, "uploads", openApi: true),
                        Endpoint<PayloadEndpoint>("/unprotected", new { }, openApi: true)
                    ],
                    Middlewares = [Spa()]
                });
                await using var app = builder.Build();
                app.UseXShell();
                await app.StartAsync(Cancellation);
                using var client = app.GetTestClient();
                client.BaseAddress = new Uri("https://localhost");

                // Secure capability discovery with the endpoint policy and keep it independent of upload sessions.
                const string capabilitiesPath = "/demo/uploads/capabilities";
                using var anonymousCapabilities = await Request(client, HttpMethod.Get, capabilitiesPath);
                using var forbiddenCapabilities = await Request(client, HttpMethod.Get, capabilitiesPath, "reader-key");
                using var capabilitiesResponse = await Request(client, HttpMethod.Get, capabilitiesPath, "writer-key");
                Assert.Equal(HttpStatusCode.Unauthorized, anonymousCapabilities.StatusCode);
                Assert.Equal(HttpStatusCode.Forbidden, forbiddenCapabilities.StatusCode);
                Assert.Equal(HttpStatusCode.OK, capabilitiesResponse.StatusCode);
                AssertPrivate(anonymousCapabilities);
                AssertPrivate(forbiddenCapabilities);
                AssertPrivate(capabilitiesResponse);
                using var capabilities = JsonDocument.Parse(await capabilitiesResponse.Content.ReadAsStringAsync(Cancellation));
                Assert.Equal("2.0.0", capabilities.RootElement.GetProperty("protocolVersion").GetString());
                Assert.Equal(1L << 30, capabilities.RootElement.GetProperty("fileSizeLimit").GetInt64());

                // Native authorization challenges anonymous uploads and forbids a key without the required role.
                const string uploads = "/demo/uploads/uploads";
                using var anonymous = await Request(client, HttpMethod.Post, uploads);
                using var forbidden = await Request(client, HttpMethod.Post, uploads, "reader-key");
                Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
                Assert.Equal(HttpStatusCode.Forbidden, forbidden.StatusCode);
                AssertPrivate(anonymous);
                AssertPrivate(forbidden);
                Assert.Empty(Directory.GetFileSystemEntries(Path.Combine(directory.FullName, ".uploads")));

                var bytes = Encoding.UTF8.GetBytes("temporary contents");
                using var initialized = await Request(client, HttpMethod.Post, uploads, "writer-key",
                    content: JsonContent.Create(new { filename = "report.txt", size = bytes.Length, partSize = bytes.Length }));
                Assert.Equal(HttpStatusCode.Created, initialized.StatusCode);
                AssertPrivate(initialized);
                using var session = JsonDocument.Parse(await initialized.Content.ReadAsStringAsync(Cancellation));
                var capability = session.RootElement.GetProperty("id").GetString();
                foreach (var (method, path) in new[] {
                    (HttpMethod.Get, uploads), (HttpMethod.Put, uploads + "/parts/1"),
                    (HttpMethod.Post, uploads + "/complete"), (HttpMethod.Delete, uploads)
                }) {
                    using var denied = await Request(client, method, path, "reader-key", capability);
                    Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
                    AssertPrivate(denied);
                }
                var part = new ByteArrayContent(bytes);
                part.Headers.ContentType = new("application/octet-stream");
                using var accepted = await Request(client, HttpMethod.Put, uploads + "/parts/1", "writer-key", capability, part);
                Assert.Equal(HttpStatusCode.NoContent, accepted.StatusCode);
                using var upload = await Request(client, HttpMethod.Post, uploads + "/complete", "writer-key", capability);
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

                // Require the Temp policy for the document and ignore a caller-supplied document name.
                const string documentPath = "/demo/uploads/openapi.json?documentName=xshell-service-1";
                using var anonymousDocument = await Request(client, HttpMethod.Get, documentPath);
                using var forbiddenDocument = await Request(client, HttpMethod.Get, documentPath, "reader-key");
                Assert.Equal(HttpStatusCode.Unauthorized, anonymousDocument.StatusCode);
                Assert.Equal(HttpStatusCode.Forbidden, forbiddenDocument.StatusCode);
                AssertPrivate(anonymousDocument);
                using var document = await Request(client, HttpMethod.Get, documentPath, "writer-key");
                Assert.Equal(HttpStatusCode.OK, document.StatusCode);
                AssertPrivate(document);
                var json = await document.Content.ReadAsStringAsync(Cancellation);
                Assert.DoesNotContain(Hash("writer-key"), json);
                Assert.DoesNotContain(Hash("reader-key"), json);
                Assert.DoesNotContain("xshell-temp-openapi-", json);
                using var parsed = JsonDocument.Parse(json);
                var root = parsed.RootElement;
                var paths = root.GetProperty("paths");
                Assert.Equal("/demo/uploads", root.GetProperty("servers")[0].GetProperty("url").GetString());
                var info = root.GetProperty("info");
                Assert.Equal("Temporary Files API", info.GetProperty("title").GetString());
                Assert.Contains("Upload temporary files", info.GetProperty("description").GetString());
                Assert.Equal("2.0.0", info.GetProperty("version").GetString());
                Assert.Equal(5, paths.EnumerateObject().Count());
                Assert.False(paths.TryGetProperty("/", out _));
                var sessionPath = paths.GetProperty("/uploads");
                var post = sessionPath.GetProperty("post");
                var status = sessionPath.GetProperty("get");
                var cancel = sessionPath.GetProperty("delete");
                var put = paths.GetProperty("/uploads/parts/{number}").GetProperty("put");
                var complete = paths.GetProperty("/uploads/complete").GetProperty("post");
                var get = paths.GetProperty("/{id}/{filename}").GetProperty("get");
                var discovery = paths.GetProperty("/capabilities").GetProperty("get");
                Assert.False(discovery.TryGetProperty("parameters", out _));
                var discoverySchema = discovery.GetProperty("responses").GetProperty("200").GetProperty("content").GetProperty("application/json").GetProperty("schema");
                if (discoverySchema.TryGetProperty("$ref", out var schemaReference)) {
                    var schemaName = schemaReference.GetString()!.Split('/').Last();
                    discoverySchema = root.GetProperty("components").GetProperty("schemas").GetProperty(schemaName);
                }
                Assert.Equal(["expirationTime", "fileSizeLimit", "maxParts", "partSizeLimit", "protocolVersion"],
                    discoverySchema.GetProperty("properties").EnumerateObject().Select(property => property.Name).Order());
                var body = post.GetProperty("requestBody");
                Assert.True(body.GetProperty("required").GetBoolean());
                Assert.True(body.GetProperty("content").GetProperty("application/json").TryGetProperty("schema", out _));
                Assert.True(post.GetProperty("responses").GetProperty("201").GetProperty("content").GetProperty("application/json").TryGetProperty("schema", out _));
                Assert.True(status.GetProperty("responses").GetProperty("200").GetProperty("content").GetProperty("application/json").TryGetProperty("schema", out _));
                var binary = put.GetProperty("requestBody").GetProperty("content").GetProperty("application/octet-stream").GetProperty("schema");
                Assert.Equal("binary", binary.GetProperty("format").GetString());
                Assert.Contains(put.GetProperty("parameters").EnumerateArray(), parameter => parameter.GetProperty("name").GetString() == "number" &&
                    parameter.GetProperty("schema").GetProperty("type").GetString() == "integer");
                Assert.Equal("string", complete.GetProperty("responses").GetProperty("201").GetProperty("content")
                    .GetProperty("text/plain").GetProperty("schema").GetProperty("type").GetString());
                Assert.Equal("binary", get.GetProperty("responses").GetProperty("200").GetProperty("content")
                    .GetProperty("application/octet-stream").GetProperty("schema").GetProperty("format").GetString());
                Assert.Equal(["filename", "id"], get.GetProperty("parameters").EnumerateArray().Select(parameter => {
                    Assert.Equal("path", parameter.GetProperty("in").GetString());
                    Assert.True(parameter.GetProperty("required").GetBoolean());
                    return parameter.GetProperty("name").GetString();
                }).Order(StringComparer.Ordinal));
                Assert.Equal(["201", "400", "401", "403", "413", "415", "503"], post.GetProperty("responses").EnumerateObject().Select(response => response.Name).Order());
                Assert.Equal(["200", "401", "403", "404"], get.GetProperty("responses").EnumerateObject().Select(response => response.Name).Order());
                foreach (var operation in new[] { status, cancel, put, complete }) {
                    var header = Assert.Single(operation.GetProperty("parameters").EnumerateArray(), parameter =>
                        parameter.GetProperty("name").GetString() == "X-Upload-Id");
                    Assert.Equal("header", header.GetProperty("in").GetString());
                    Assert.True(header.GetProperty("required").GetBoolean());
                }
                foreach (var operation in new[] { discovery, get, post, status, cancel, put, complete }) {
                    Assert.True(Assert.Single(operation.GetProperty("security").EnumerateArray()).TryGetProperty("key", out _));
                }
                var scheme = root.GetProperty("components").GetProperty("securitySchemes").GetProperty("key");
                Assert.Equal("apiKey", scheme.GetProperty("type").GetString());
                Assert.Equal("header", scheme.GetProperty("in").GetString());
                Assert.Equal("X-Temp-Key", scheme.GetProperty("name").GetString());
                using var publicDocument = JsonDocument.Parse(await client.GetStringAsync("/unprotected/openapi.json", Cancellation));
                var publicInfo = publicDocument.RootElement.GetProperty("info");
                Assert.Equal(nameof(PayloadEndpoint), publicInfo.GetProperty("title").GetString());
                Assert.Equal("1.0.0", publicInfo.GetProperty("version").GetString());
                Assert.False(publicInfo.TryGetProperty("description", out _));
                Assert.Equal("/probe", Assert.Single(publicDocument.RootElement.GetProperty("paths").EnumerateObject()).Name);
                var publicComponents = publicDocument.RootElement.GetProperty("components");
                Assert.False(publicComponents.TryGetProperty("securitySchemes", out _));
                var reference = publicDocument.RootElement.GetProperty("paths").GetProperty("/probe").GetProperty("get")
                    .GetProperty("responses").GetProperty("200").GetProperty("content").GetProperty("application/json")
                    .GetProperty("schema").GetProperty("$ref").GetString()!;
                Assert.StartsWith("#/components/schemas/", reference);
                Assert.True(publicComponents.GetProperty("schemas").TryGetProperty(reference.Split('/')[^1], out _));
            } finally {
                directory.Delete(recursive: true);
            }
        }
        [Theory]
        [InlineData("same")]
        [InlineData("nested")]
        [InlineData("linked")]
        public async Task TempEndpointsRejectOverlappingStorageWithoutAuthorizationOrConfigurationContext(string overlap) {
            // Validate physical roots before either endpoint starts cleanup or creates private upload storage.
            var workspace = Directory.CreateTempSubdirectory("xshell-temp-isolation-");
            try {
                var first = workspace.CreateSubdirectory("first").FullName;
                var second = overlap == "nested" ? Path.Combine(first, "nested") : first;
                if (overlap == "linked") {
                    second = Path.Combine(workspace.FullName, "alias");
                    try {
                        Directory.CreateSymbolicLink(second, first);
                    } catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or PlatformNotSupportedException) {
                        Assert.Skip("Directory symbolic links are unavailable.");
                    }
                }
                var builder = CreateBuilder();
                builder.AddXShell(new ServerConfiguration {
                    Endpoints = [
                        Endpoint<TempEndpoint>("/first", new { name = "first", directory = first }),
                        Endpoint<TempEndpoint>("/second", new { name = "second", directory = second })
                    ]
                });
                await using var app = builder.Build();
                Assert.Contains("non-overlapping", Assert.Throws<ServerConfigurationException>(app.UseXShell).Message);
                Assert.False(Directory.Exists(Path.Combine(first, ".uploads")));
            } finally {
                workspace.Delete(recursive: true);
            }
        }
        [Fact]
        public async Task TempRejectsIdenticalPublicationNamesAndPublicSessionMounts() {
            // Reject identical publications and public access to private upload data on an unprotected host.
            var workspace = Directory.CreateTempSubdirectory("xshell-temp-publication-");
            try {
                var first = Path.Combine(workspace.FullName, "first");
                var second = Path.Combine(workspace.FullName, "second");
                var duplicates = CreateBuilder();
                duplicates.AddXShell(new ServerConfiguration {
                    Endpoints = [Endpoint<TempEndpoint>("/temp", new { directory = first }), Endpoint<TempEndpoint>("/temp", new { directory = second })]
                });
                await using var duplicateApp = duplicates.Build();
                Assert.Contains("Duplicate Temp provider publication name", Assert.Throws<ServerConfigurationException>(duplicateApp.UseXShell).Message);

                foreach (var provider in new[] { "static", "file", "os" }) {
                    var exposed = CreateBuilder();
                    var temp = Endpoint<TempEndpoint>("/temp", new { directory = first });
                    var filesystemUrl = provider == "os" ? "os:" : new Uri(workspace.FullName).AbsoluteUri;
                    exposed.AddXShell(new ServerConfiguration {
                        Endpoints = provider == "static" ? [temp] : [temp, Endpoint<FilesystemEndpoint>("/public", new { filesystemUrl })],
                        Middlewares = provider != "static" ? [] : [new() {
                            Path = "/public", Handler = typeof(StaticFilesMiddleware).FullName!,
                            Options = JsonSerializer.SerializeToElement(new { directory = workspace.FullName })
                        }]
                    });
                    await using var exposedApp = exposed.Build();
                    Assert.Contains("private Temp upload storage", Assert.Throws<ServerConfigurationException>(exposedApp.UseXShell).Message);
                }
            } finally {
                workspace.Delete(recursive: true);
            }
        }

        // methods private
        private static void AssertPrivate(HttpResponseMessage response) {
            // Verify that the protected response is marked private.
            Assert.True(response.Headers.CacheControl?.Private);
            Assert.True(response.Headers.CacheControl?.NoStore);
        }
        private static WebApplicationBuilder CreateBuilder() {
            // Prepare a host builder with the options used by the test.
            var builder = WebApplication.CreateBuilder();
            builder.WebHost.UseTestServer();
            return builder;
        }
        private static ServerConfiguration.Endpoint Endpoint<T>(string path, object options, string? authorization = null, bool openApi = false) where T : IEndpoint {
            // Build an endpoint declaration with the fixture's handler, mount, and metadata options.
            return new() {
                Path = path, Handler = typeof(T).AssemblyQualifiedName!, Options = JsonSerializer.SerializeToElement(options), Authorization = authorization, OpenApi = openApi
            };
        }
        private static ServerConfiguration.Middleware Spa() {
            // Configure the application fallback used by the endpoint precedence cases.
            return new() {
                Handler = typeof(AppMiddleware).FullName!,
                Options = JsonSerializer.SerializeToElement(new { root = "module:x-demo:0.9.0", repositories = new[] { "/repository/index.json" } })
            };
        }
        private static ServerConfiguration.AuthOptions Auth() {
            // Set up the authenticated scheme and policy required by the endpoint tests.
            return new() {
                Authentication = new() {
                    Schemes = new() {
                        ["key"] = new() {
                            Handler = typeof(ApiKeyAuthentication).FullName!,
                            Options = JsonSerializer.SerializeToElement(new {
                                headerName = "X-Temp-Key",
                                credentials = new {
                                    writer = new { hash = Hash("writer-key"), claims = new[] { new { type = "role", value = "writer" } } },
                                    reader = new { hash = Hash("reader-key") }
                                }
                            })
                        }
                    }
                },
                Authorization = new() { Policies = new() {
                    ["uploads"] = new() { Schemes = ["key"], Roles = ["writer"] },
                    ["signed-in"] = new() { Schemes = ["key"] }
                } }
            };
        }
        private static string Hash(string key) {
            // Compute the fixture key verifier in the format expected by authentication registration.
            return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(key)));
        }
        private static async Task<HttpResponseMessage> Request(HttpClient client, HttpMethod method, string path, string? key = null,
            string? capability = null, HttpContent? content = null) {
            // Send the request through the test host with the headers and body needed by the endpoint fixture.
            using var request = new HttpRequestMessage(method, path) { Content = content };
            if (key != null) request.Headers.Add("X-Temp-Key", key);
            if (capability != null) request.Headers.Add("X-Upload-Id", capability);
            return await client.SendAsync(request, Cancellation);
        }
    }
}
