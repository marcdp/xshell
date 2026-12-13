using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using DProjects.Factories;
using DProjects.Fs;
using DProjects.Fs.Http;
using DProjects.XShell.Configuration;
using DProjects.XShell.Endpoints;
using DProjects.XShell.Services.Auth.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    // Verifies integration of the native filesystem routes with XShell hosting and authorization.
    public sealed class FilesystemEndpointTests {

        // inner classes
        private sealed class TrackedFactory : IFactoryByUrl<IFilesystem> {
            public List<TrackedFilesystem> Created { get; } = [];

            public IFilesystem Create(string url) {
                // Give each activated endpoint an independently owned provider.
                var filesystem = new TrackedFilesystem(url == "mem:readonly");
                Created.Add(filesystem);
                return filesystem;
            }
        }
        private sealed class TrackedFilesystem(bool readOnly) : FilesystemMem(readOnly, false) {
            public int Disposals { get; private set; }

            public override void Dispose() {
                // Count every disposal of this provider by its owner.
                Disposals++;
                base.Dispose();
            }
        }

        // props
        private static CancellationToken Cancellation => TestContext.Current.CancellationToken;

        // methods
        [Theory]
        [InlineData(null, FilesystemHttpEndpoint.Modes.ReadOnly)]
        [InlineData("readOnly", FilesystemHttpEndpoint.Modes.ReadOnly)]
        [InlineData("readWrite", FilesystemHttpEndpoint.Modes.ReadWrite)]
        [InlineData("writeOnly", FilesystemHttpEndpoint.Modes.WriteOnly)]
        [InlineData("WRITEONLY", FilesystemHttpEndpoint.Modes.WriteOnly)]
        public void Prepare_BindsInheritedOptions(string? mode, FilesystemHttpEndpoint.Modes expected) {
            // Exercise configured type resolution, nested options discovery and inherited properties.
            var declaration = new ServerConfiguration.Endpoint {
                Handler = typeof(FilesystemEndpoint).AssemblyQualifiedName!,
                Options = mode == null ? JsonSerializer.SerializeToElement(new { filesystemUrl = "mem:" }) :
                    JsonSerializer.SerializeToElement(new { filesystemUrl = "mem:", mode })
            };
            var registration = Assert.Single(EndpointRegistration.Prepare([declaration], new()));
            var options = Assert.IsType<FilesystemEndpoint.Options>(registration.Options);
            Assert.Equal("mem:", options.FilesystemUrl);
            Assert.Equal(expected, options.Mode);
            Assert.Equal("/", options.FilesystemPath);
            Assert.True(options.AllowIfNotModifiedHeader);
            Assert.False(options.AllowDefaultDocument);
        }
        [Theory]
        [InlineData("mode", "\"readOnly, writeOnly\"")]
        [InlineData("mode", "\"readWrite, writeOnly\"")]
        [InlineData("mode", "\"private-marker\"")]
        [InlineData("mode", "1")]
        [InlineData("mode", "\"1\"")]
        [InlineData("other", "\"private-marker\"")]
        [InlineData("urlPath", "\"\"")]
        [InlineData("allowAnonymous", "true")]
        [InlineData("authorizationPolicy", "\"private-marker\"")]
        public void Prepare_RejectsInvalidFilesystemOptions(string property, string value) {
            // Reject invalid or removed values without exposing private configuration data.
            var options = JsonSerializer.Deserialize<JsonElement>($$"""{"filesystemUrl":"mem:", "{{property}}":{{value}}}""");
            var declaration = new ServerConfiguration.Endpoint { Handler = typeof(FilesystemEndpoint).FullName!, Options = options };
            var exception = Assert.Throws<ServerConfigurationException>(() => EndpointRegistration.Prepare([declaration], new()));
            Assert.Contains($"endpoints[0].options.{property}", exception.Message);
            Assert.DoesNotContain("private-marker", exception.Message);
        }
        [Theory]
        [InlineData("{}")]
        [InlineData("""{"filesystemUrl":""}""")]
        [InlineData("""{"filesystemUrl":" "}""")]
        public void UseXShell_RequiresTheProviderUrlBeforeActivation(string options) {
            // Check the required inherited option even when an embedding host supplies a permissive factory.
            var factory = new TrackedFactory();
            var builder = WebApplication.CreateBuilder();
            builder.Services.AddSingleton<IFactoryByUrl<IFilesystem>>(factory);
            builder.AddXShell(new ServerConfiguration {
                Endpoints = [new() { Handler = typeof(FilesystemEndpoint).FullName!, Options = JsonSerializer.Deserialize<JsonElement>(options) }]
            });
            using var app = builder.Build();
            Assert.Contains("options.filesystemUrl is required", Assert.Throws<ServerConfigurationException>(app.UseXShell).Message);
            Assert.Empty(factory.Created);
        }
        [Fact]
        public async Task ConfiguredFilesystemsHaveIndependentProvidersAndNativeAuthorization() {
            // Mount a protected filesystem within an anonymous filesystem's URL space.
            var factory = new TrackedFactory();
            var builder = WebApplication.CreateBuilder();
            builder.WebHost.UseTestServer();
            builder.Services.AddSingleton<IFactoryByUrl<IFilesystem>>(factory);
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    Authentication = new() { Schemes = new() {
                        ["key"] = new() { Handler = typeof(ApiKeyAuthentication).FullName!, Options = JsonSerializer.SerializeToElement(new {
                            credentials = new { writer = new { secretHash = Convert.ToBase64String(SHA256.HashData("writer-key"u8)) } }
                        }) }
                    } },
                    Authorization = new() { Policies = new() { ["documents"] = new() { Schemes = ["key"] } } }
                },
                Endpoints = [Mount("/filesystems/documents", openApi: true), Mount("/filesystems/documents/private", "documents", openApi: true),
                    Mount("/raw"), Mount("/readonly", filesystemUrl: "mem:readonly")]
            });
            await using (var app = builder.Build()) {
                app.UsePathBase("/gateway");
                app.UseRouting();
                app.UseXShell();
                await app.StartAsync(Cancellation);
                using var client = app.GetTestClient();
                client.BaseAddress = new Uri("https://localhost");
                const string outer = "/gateway/filesystems/documents";
                const string nested = outer + "/private";

                // Verify native authorization is applied consistently to operations and the reserved path.
                foreach (var (method, path) in new[] { (HttpMethod.Get, "/"), (HttpMethod.Put, "/new.txt"),
                    (HttpMethod.Get, "/openapi.json"), (HttpMethod.Put, "/openapi.json") }) {
                    using var denied = await Send(client, method, nested + path);
                    Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
                    Assert.True(denied.Headers.CacheControl?.Private);
                    Assert.True(denied.Headers.CacheControl?.NoStore);
                }
                using var stored = await Send(client, HttpMethod.Put, nested + "/new.txt", authenticated: true);
                Assert.Equal(HttpStatusCode.Created, stored.StatusCode);
                Assert.Equal(nested, Assert.Single(stored.Headers.GetValues(FilesystemHttp.HEADER_FS_PATH_PREFIX)));
                using var storedFile = await Send(client, HttpMethod.Get, nested + "/new.txt", authenticated: true);
                Assert.Equal("contents", await storedFile.Content.ReadAsStringAsync(Cancellation));
                using var independent = await Send(client, HttpMethod.Get, outer + "/new.txt");
                Assert.Equal(HttpStatusCode.NotFound, independent.StatusCode);

                // Each document describes only its declaration and uses the effective service URL.
                foreach (var (path, protectedService) in new[] { (outer, false), (nested, true) }) {
                    using var response = await Send(client, HttpMethod.Get, path + "/openapi.json", protectedService);
                    Assert.Equal(HttpStatusCode.OK, response.StatusCode);
                    using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Cancellation));
                    var root = document.RootElement;
                    Assert.StartsWith("3.0.", root.GetProperty("openapi").GetString());
                    Assert.Equal("Filesystem API", root.GetProperty("info").GetProperty("title").GetString());
                    Assert.Equal("1.0.0", root.GetProperty("info").GetProperty("version").GetString());
                    Assert.Equal(path, Assert.Single(root.GetProperty("servers").EnumerateArray()).GetProperty("url").GetString());
                    var route = Assert.Single(root.GetProperty("paths").EnumerateObject());
                    Assert.Equal("/{filesystemPath}", route.Name);
                    Assert.Equal(["delete", "get", "head", "options", "patch", "put"], route.Value.EnumerateObject().Select(operation => operation.Name).Order());
                    AssertFilesystemOpenApi(root, route.Value);

                    // The host adds policy documentation only to the protected declaration.
                    Assert.Equal(protectedService, root.GetProperty("components").TryGetProperty("securitySchemes", out var schemes));
                    if (protectedService) {
                        var scheme = schemes.GetProperty("key");
                        Assert.Equal("apiKey", scheme.GetProperty("type").GetString());
                        Assert.Equal("header", scheme.GetProperty("in").GetString());
                        Assert.Equal("X-API-Key", scheme.GetProperty("name").GetString());
                    }
                    foreach (var operation in route.Value.EnumerateObject()) {
                        var responses = operation.Value.GetProperty("responses");
                        var unauthorized = responses.GetProperty("401");
                        var description = unauthorized.GetProperty("description").GetString()!;
                        Assert.Contains("filesystem provider denied access", description);
                        Assert.Contains("after the filesystem path is resolved", unauthorized.GetProperty("headers")
                            .GetProperty(FilesystemHttp.HEADER_FS_PATH_PREFIX).GetProperty("description").GetString());
                        Assert.Equal(protectedService, description.Contains("Authentication challenge", StringComparison.Ordinal));
                        Assert.Equal(protectedService, responses.TryGetProperty("403", out _));
                        Assert.Equal(protectedService, operation.Value.TryGetProperty("security", out var security));
                        if (protectedService) {
                            Assert.True(Assert.Single(security.EnumerateArray()).TryGetProperty("key", out _));
                            Assert.Contains("Authorization policies: documents.", operation.Value.GetProperty("description").GetString());
                        }
                    }
                }

                // Reserve the exact document path, and leave the filename available elsewhere.
                foreach (var method in new[] { HttpMethod.Head, HttpMethod.Options, HttpMethod.Put, HttpMethod.Delete, HttpMethod.Patch, HttpMethod.Post }) {
                    using var reserved = await Send(client, method, nested + "/openapi.json", authenticated: true);
                    Assert.Equal(HttpStatusCode.MethodNotAllowed, reserved.StatusCode);
                    Assert.Equal(["GET"], reserved.Content.Headers.Allow);
                    Assert.False(reserved.Headers.Contains(FilesystemHttp.HEADER_FS_PATH_PREFIX));
                }
                using var raw = await Send(client, HttpMethod.Put, "/gateway/raw/openapi.json");
                Assert.Equal(HttpStatusCode.Created, raw.StatusCode);
                Assert.Equal("contents", await client.GetStringAsync("/gateway/raw/openapi.json", Cancellation));
                using var readOnly = await Send(client, HttpMethod.Put, "/gateway/readonly/blocked.txt");
                Assert.Equal(HttpStatusCode.MethodNotAllowed, readOnly.StatusCode);
                Assert.Equal(4, factory.Created.Count);
                Assert.All(factory.Created, provider => Assert.Equal(0, provider.Disposals));
            }
            Assert.All(factory.Created, provider => Assert.Equal(1, provider.Disposals));
        }

        // methods private
        private static void AssertFilesystemOpenApi(JsonElement document, JsonElement route) {
            // Verify that the published document includes the native read parameters and representations.
            var get = route.GetProperty("get");
            var parameters = get.GetProperty("parameters").EnumerateArray().ToArray();
            Assert.Equal(["feature", "mode", "pattern"], parameters.Where(parameter => parameter.GetProperty("in").GetString() == "query")
                .Select(parameter => parameter.GetProperty("name").GetString()).Order());
            var mode = Assert.Single(parameters, parameter => parameter.GetProperty("name").GetString() == "mode").GetProperty("schema");
            Assert.Equal(Enum.GetNames<GetModes>(), mode.GetProperty("enum").EnumerateArray().Select(value => value.GetString()));
            Assert.Equal(["If-Modified-Since", "Range"], parameters.Where(parameter => parameter.GetProperty("in").GetString() == "header")
                .Select(parameter => parameter.GetProperty("name").GetString()).Order());
            var path = Assert.Single(parameters, parameter => parameter.GetProperty("in").GetString() == "path");
            Assert.Equal("filesystemPath", path.GetProperty("name").GetString());
            Assert.True(path.GetProperty("required").GetBoolean());
            var responses = get.GetProperty("responses");
            var content = responses.GetProperty("200").GetProperty("content");
            Assert.Equal(4, content.EnumerateObject().Count());
            Assert.Equal("binary", GetSchema(document, content, "*/*").GetProperty("format").GetString());
            Assert.Equal("string", GetSchema(document, content, FilesystemHttp.MIMETYPE_FS_ENTRIES).GetProperty("type").GetString());
            Assert.Equal("string", GetSchema(document, content, FilesystemHttp.MIMETYPE_FS_METADATA)
                .GetProperty("additionalProperties").GetProperty("type").GetString());
            var entry = GetSchema(document, content, FilesystemHttp.MIMETYPE_FS_ENTRY);
            Assert.Equal("string", entry.GetProperty("properties").GetProperty("path").GetProperty("type").GetString());
            Assert.Equal("int64", entry.GetProperty("properties").GetProperty("length").GetProperty("format").GetString());
            var partial = responses.GetProperty("206");
            Assert.Equal("binary", GetSchema(document, partial.GetProperty("content"), "*/*").GetProperty("format").GetString());
            Assert.True(partial.GetProperty("headers").TryGetProperty("Content-Range", out _));

            // Check protocol headers and write schemas that are supplied by the library's route metadata.
            var delete = route.GetProperty("delete");
            var entryType = Assert.Single(delete.GetProperty("parameters").EnumerateArray(), parameter => parameter.GetProperty("in").GetString() == "header");
            Assert.Equal(FilesystemHttp.HEADER_FS_IF_ENTRY_FILE, entryType.GetProperty("name").GetString());
            var options = route.GetProperty("options").GetProperty("responses").GetProperty("204");
            Assert.True(options.GetProperty("headers").TryGetProperty("Allow", out _));
            var put = route.GetProperty("put");
            var alternatives = put.GetProperty("requestBody").GetProperty("content");
            Assert.Equal(6, alternatives.EnumerateObject().Count());
            Assert.Equal("binary", GetSchema(document, alternatives, "application/octet-stream").GetProperty("format").GetString());
            Assert.Equal("binary", GetSchema(document, alternatives, FilesystemHttp.MIMETYPE_FS_APPEND).GetProperty("format").GetString());
            Assert.Contains("body is ignored", GetSchema(document, alternatives, FilesystemHttp.MIMETYPE_FS_ENTRY_DIRECTORY).GetProperty("description").GetString());
            foreach (var mediaType in new[] { FilesystemHttp.MIMETYPE_FS_COPY, FilesystemHttp.MIMETYPE_FS_MOVE, FilesystemHttp.MIMETYPE_FS_SYNC }) {
                var transfer = GetSchema(document, alternatives, mediaType);
                Assert.Equal("source", Assert.Single(transfer.GetProperty("required").EnumerateArray()).GetString());
                Assert.Equal("string", transfer.GetProperty("properties").GetProperty("source").GetProperty("type").GetString());
            }
            var created = put.GetProperty("responses").GetProperty("201").GetProperty("content");
            Assert.True(JsonElement.DeepEquals(entry, GetSchema(document, created, FilesystemHttp.MIMETYPE_FS_ENTRY)));
            var patch = route.GetProperty("patch").GetProperty("requestBody");
            Assert.True(patch.GetProperty("required").GetBoolean());
            var patchContent = patch.GetProperty("content");
            var patchSchema = GetSchema(document, patchContent, "application/json");
            Assert.True(JsonElement.DeepEquals(patchSchema, GetSchema(document, patchContent, FilesystemHttp.MIMETYPE_FS_ENTRY)));
            var fields = patchSchema.GetProperty("properties");
            Assert.Equal("string", fields.GetProperty("metadata").GetProperty("additionalProperties").GetProperty("type").GetString());
            Assert.Equal("date-time", fields.GetProperty("modified").GetProperty("format").GetString());
        }
        private static JsonElement GetSchema(JsonElement document, JsonElement content, string mediaType) {
            // Resolve a component reference against the document that published it.
            var schema = content.GetProperty(mediaType).GetProperty("schema");
            if (!schema.TryGetProperty("$ref", out var reference)) return schema;
            var target = reference.GetString()!;
            Assert.StartsWith("#/components/schemas/", target);
            return document.GetProperty("components").GetProperty("schemas").GetProperty(target.Split('/')[^1]);
        }
        private static ServerConfiguration.Endpoint Mount(string path, string? authorization = null, bool openApi = false, string filesystemUrl = "mem:") {
            // Use one declaration and options instance per mount.
            return new() { Handler = typeof(FilesystemEndpoint).FullName!, Path = path, Authorization = authorization, OpenApi = openApi,
                Options = JsonSerializer.SerializeToElement(new { filesystemUrl, mode = "readWrite" }) };
        }
        private static async Task<HttpResponseMessage> Send(HttpClient client, HttpMethod method, string path, bool authenticated = false) {
            // Add a credential only for calls to the protected mount that should reach its routes.
            using var request = new HttpRequestMessage(method, path);
            if (authenticated) request.Headers.Add("X-API-Key", "writer-key");
            if (method == HttpMethod.Put) request.Content = new StringContent("contents");
            return await client.SendAsync(request, Cancellation);
        }
    }
}
