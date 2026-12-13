using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

using DProjects.XShell.Configuration;
using DProjects.XShell.Middlewares;
using DProjects.XShell.Services;
using Microsoft.AspNetCore.Builder;

using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;

namespace DProjects.XShell.Test {

    // Exercises static serving, development resource compilation, and live repository and descriptor inventories.
    public sealed class DevRepositoryMiddlewareTests {

        // inner classes
        private sealed record InventoryEntry(string Path, long Size, string Hash);
        private sealed record MiddlewareResponse(int StatusCode, byte[] Body, string? ContentType, IHeaderDictionary Headers, int NextCalls) {
            public string Text => Encoding.UTF8.GetString(Body);
        }
        private sealed class TemporaryDirectory : IDisposable {
            public string Root { get; } = Path.Combine(Path.GetTempPath(), "DProjects.XShell.Test", Guid.NewGuid().ToString("N"));

            public string PathFor(string name) {
                // Resolve a fixture path within the temporary workspace.
                return Path.Combine(Root, name.Replace('/', Path.DirectorySeparatorChar));
            }
            public void Write(string name, string contents) {
                // Write the write to the temporary fixture workspace.
                Write(name, Encoding.UTF8.GetBytes(contents));
            }
            public void Write(string name, byte[] contents) {
                // Write the write to the temporary fixture workspace.
                var path = PathFor(name);
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                File.WriteAllBytes(path, contents);
            }
            public void Dispose() {
                // Delete the fixture's temporary files when it leaves scope.
                if (Directory.Exists(Root)) Directory.Delete(Root, recursive: true);
            }
        }

        // fields
        private const string ModuleDescriptor = """
            { "type": "module", "id": "demo", "version": "0.9.0", "defaults": { "page": { "renderEngine": "x" } } }
            """;
        private const string VersionedDescriptor = """
            { "type": "module", "id": "demo", "version": "0.9.0", "defaults": { "page": { "renderEngine": "x" } } }
            """;

        // methods
        [Fact]
        public async Task DeclarativeHandlers_CoexistAndPreservePublicPaths() {
            // Host a development repository and an uncompiled static tree under the same application.
            using var workspace = new TemporaryDirectory();
            workspace.Write("development/demo/index.jsonc", VersionedDescriptor);
            workspace.Write("development/demo/folder/index.html", "development document");
            workspace.Write("development-other/extra/index.jsonc", """{"type": "module", "id": "extra", "version":"1.0.0"}""");
            workspace.Write("static/site.js", "/* served as authored */");
            workspace.Write("static/folder/index.html", "static document");
            workspace.Write("static-other/index.json", """{"type":"repository","modules":{}}""");
            workspace.Write("static-other/demo/index.jsonc", VersionedDescriptor);
            byte[] package = [0, 1, 128, 255];
            workspace.Write("static-other/demo/package.zip", package);
            workspace.Write("development/demo/asset.zip", package);
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { ContentRootPath = workspace.Root, EnvironmentName = "Production" });
            builder.WebHost.UseTestServer();
            await using var app = builder.Build();
            app.UsePathBase("/gateway");
            var registrations = MiddlewareRegistration.Prepare([
                Declaration(typeof(DevRepositoryMiddleware), "/repositories/dev", "development"),
                Declaration(typeof(StaticFilesMiddleware), "/repositories/static", "static"),
                Declaration(typeof(DevRepositoryMiddleware), "/repositories/other", "development-other"),
                Declaration(typeof(StaticFilesMiddleware), "/repository", "static-other")
            ]).Registrations;
            for (var index = 0; index < registrations.Length; index++) registrations[index].Register(app, index);
            app.Run(context => context.Response.WriteAsync(context.Request.PathBase + context.Request.Path + context.Request.QueryString));
            var token = TestContext.Current.CancellationToken;
            await app.StartAsync(token);
            using var client = app.GetTestClient();

            // Verify that only the development mount builds a catalog and translates versioned paths.
            using var catalog = await client.GetAsync("/gateway/repositories/dev/index.json", token);
            Assert.Contains("\"demo\"", await catalog.Content.ReadAsStringAsync(token));
            Assert.Contains("\"extra\"", await client.GetStringAsync("/gateway/repositories/other/index.json", token));
            Assert.Equal("/gateway/repositories/static/index.json", await client.GetStringAsync("/gateway/repositories/static/index.json", token));
            using var script = await client.GetAsync("/gateway/repositories/static/site.js", token);
            Assert.Equal("/* served as authored */", await script.Content.ReadAsStringAsync(token));
            Assert.Null(script.Headers.CacheControl);
            Assert.Equal("""{"type":"repository","modules":{}}""", await client.GetStringAsync("/gateway/repository/index.json", token));
            Assert.Equal(VersionedDescriptor, await client.GetStringAsync("/gateway/repository/demo/index.jsonc", token));
            const string packagePath = "/gateway/repository/demo/package.zip";
            using var archive = await client.GetAsync(packagePath, token);
            Assert.Equal(package, await archive.Content.ReadAsByteArrayAsync(token));
            using var head = new HttpRequestMessage(HttpMethod.Head, packagePath);
            using var headResponse = await client.SendAsync(head, token);
            Assert.Equal(package.Length, headResponse.Content.Headers.ContentLength);
            Assert.Empty(await headResponse.Content.ReadAsByteArrayAsync(token));
            using var conditional = new HttpRequestMessage(HttpMethod.Get, packagePath);
            conditional.Headers.IfNoneMatch.Add(Assert.IsType<System.Net.Http.Headers.EntityTagHeaderValue>(archive.Headers.ETag));
            using var unchanged = await client.SendAsync(conditional, token);
            Assert.Equal(304, (int)unchanged.StatusCode);
            using var range = new HttpRequestMessage(HttpMethod.Get, "/gateway/repositories/dev/demo/0.9.0.dev/asset.zip");
            range.Headers.Range = new System.Net.Http.Headers.RangeHeaderValue(1, 2);
            using var partial = await client.SendAsync(range, token);
            Assert.Equal(206, (int)partial.StatusCode);
            Assert.Equal(package[1..3], await partial.Content.ReadAsByteArrayAsync(token));
            Assert.True(partial.Headers.CacheControl?.NoStore);
            using var unsupported = await client.PostAsync(packagePath, null, token);
            Assert.Equal(packagePath, await unsupported.Content.ReadAsStringAsync(token));
            const string missing = "/gateway/repositories/dev/demo/0.9.0.dev/missing.png?view=1";
            Assert.Equal(missing, await client.GetStringAsync(missing, token));
            Assert.Equal("/gateway/repositories/dev-other/index.json", await client.GetStringAsync("/gateway/repositories/dev-other/index.json", token));

            // Preserve the public URL and query for default documents on both mounts.
            foreach (var (path, content) in new[] {
                ("/gateway/repositories/static/folder", "static document"),
                ("/gateway/repositories/dev/demo/0.9.0.dev/folder", "development document")
            }) {
                using var redirected = await client.GetAsync(path + "?view=1", token);
                Assert.Equal(301, (int)redirected.StatusCode);
                Assert.Equal(path + "/?view=1", redirected.Headers.Location?.PathAndQuery);
                Assert.Equal(content, await client.GetStringAsync(path + "/?view=1", token));
            }
        }
        [Fact]
        public async Task StaticRootMount_ServesExistingFiles() {
            // Verify that static root mount serves existing files.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/index.json", "authored catalog");
            var response = await SendStaticAsync(workspace.PathFor("resources"), "/index.json", requestBasePath: "/");
            Assert.Equal(200, response.StatusCode);
            Assert.Equal("authored catalog", response.Text);
        }
        [Fact]
        public async Task TranslatedMiss_RestoresPathWhenDownstreamThrows() {
            // Verify that translated miss restores path when downstream throws.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", VersionedDescriptor);
            await Assert.ThrowsAsync<InvalidOperationException>(() => SendAsync(workspace.PathFor("resources"),
                "/_repositories/demo/0.9.0.dev/missing.png", failDownstream: true));
        }
        [Fact]
        public async Task ExistingStaticResource_IsServedWithoutCallingNext() {
            // Verify that existing static resource is served without calling next.
            using var workspace = new TemporaryDirectory();
            byte[] contents = [0, 1, 127, 128, 255];
            workspace.Write("resources/module/file.txt", contents);

            var response = await SendStaticAsync(workspace.PathFor("resources"), "/_resources/module/file.txt");

            Assert.Equal(StatusCodes.Status200OK, response.StatusCode);
            Assert.Equal(contents, response.Body);
            Assert.Equal(0, response.NextCalls);
        }
        [Fact]
        public async Task RequestOutsideResourcePath_FallsThroughOnce() {
            // Verify that request outside resource path falls through once.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/module/file.txt", "resource");

            var response = await SendStaticAsync(workspace.PathFor("resources"), "/other/file.txt");

            Assert.Equal(1, response.NextCalls);
            Assert.Equal(StatusCodes.Status204NoContent, response.StatusCode);
            Assert.Empty(response.Body);
            Assert.Null(response.ContentType);
        }
        [Theory]
        [InlineData("index.jsonc", "application/json")]
        [InlineData("readme.md", "text/markdown")]
        public async Task XShellStaticExtensions_UseExpectedContentType(string fileName, string contentType) {
            // Verify that XShell static extensions use expected content type.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/" + fileName, "content");

            var response = await SendStaticAsync(workspace.PathFor("resources"), "/_resources/" + fileName);

            Assert.Equal(StatusCodes.Status200OK, response.StatusCode);
            Assert.StartsWith(contentType, response.ContentType, StringComparison.OrdinalIgnoreCase);
            Assert.Equal(0, response.NextCalls);
        }
        [Fact]
        public async Task StaticResource_UsesNoCacheHeadersOnlyInDevelopment() {
            // Verify that static resource uses no cache headers only in development.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/file.txt", "content");

            var development = await SendAsync(workspace.PathFor("resources"), "/_repositories/file.txt");
            var production = await SendStaticAsync(workspace.PathFor("resources"), "/_resources/file.txt");

            Assert.Equal(StatusCodes.Status200OK, development.StatusCode);
            AssertNoCache(development);
            Assert.Equal(StatusCodes.Status200OK, production.StatusCode);
            Assert.False(production.Headers.ContainsKey("Cache-Control"));
            Assert.False(production.Headers.ContainsKey("Pragma"));
            Assert.False(production.Headers.ContainsKey("Expires"));
        }
        [Fact]
        public async Task DevelopmentModuleDescriptor_IsCanonicalJsonWithCurrentLocalInventory() {
            // Verify that development module descriptor is canonical JSON with current local inventory.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", """
                // authored configuration
                { "type": "module", "id": "demo", "version": "0.9.0", "files": [{ "path": "/stale.js", "size": 1, "hash": "stale" }] }
                """);
            workspace.Write("resources/demo/a.txt", "alpha");
            workspace.Write("resources/demo/nested/b.txt", "beta");
            workspace.Write("resources/demo/pages/index.js", "export default { meta: { title: \"Home\", description: \"Current metadata\" } };");

            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/index.json");

            Assert.Equal(StatusCodes.Status200OK, response.StatusCode);
            Assert.StartsWith("application/json", response.ContentType, StringComparison.OrdinalIgnoreCase);
            Assert.Equal(0, response.NextCalls);
            AssertNoCache(response);
            using var descriptor = JsonDocument.Parse(response.Text);
            var actual = ReadInventory(descriptor.RootElement.GetProperty("files"));
            Assert.Equal(["/a.txt", "/nested/b.txt", "/pages/index.js"], actual.Select(file => file.Path));
            Assert.False(descriptor.RootElement.TryGetProperty("modules", out _));
            var a = Assert.Single(actual, file => file.Path == "/a.txt");
            Assert.Equal(Encoding.UTF8.GetByteCount("alpha"), a.Size);
            Assert.Equal(Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes("alpha"))).ToLowerInvariant(), a.Hash);
            var page = descriptor.RootElement.GetProperty("files").EnumerateArray()
                .Single(file => file.GetProperty("path").GetString() == "/pages/index.js").GetProperty("resource");
            Assert.Equal("page", page.GetProperty("type").GetString());
            Assert.Equal("Home", page.GetProperty("title").GetString());
            Assert.Equal("Current metadata", page.GetProperty("description").GetString());
            Assert.Contains("/stale.js", File.ReadAllText(workspace.PathFor("resources/demo/index.jsonc")));

            workspace.Write("resources/demo/pages/index.js", "export default { meta: { title: \"Updated home\" } };");
            var updatedResponse = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/index.json");
            using var updatedDescriptor = JsonDocument.Parse(updatedResponse.Text);
            var updatedPage = updatedDescriptor.RootElement.GetProperty("files").EnumerateArray()
                .Single(file => file.GetProperty("path").GetString() == "/pages/index.js").GetProperty("resource");
            Assert.Equal("Updated home", updatedPage.GetProperty("title").GetString());
        }
        [Fact]
        public async Task DevelopmentModuleDescriptor_PreservesAreaRouteDeclarations() {
            // Verify that development module descriptor preserves area route declarations.
            using var workspace = new TemporaryDirectory();
            // Serve an authored module contribution through the same manifest endpoint used by bootstrap.
            workspace.Write("resources/demo/index.jsonc", """
                {
                    "type": "module", "id": "demo", "version": "0.9.0",
                    "xshell": {
                        "services": {
                            "areas": { "options": { "definitions": { "shop": { "routes": {
                                "/orders/{id}": "./pages/order.js?mode=edit#summary"
                            } } } } }
                        }
                    }
                }
                """);

            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/index.json");

            Assert.Equal(StatusCodes.Status200OK, response.StatusCode);
            using var descriptor = JsonDocument.Parse(response.Body);
            var routes = descriptor.RootElement.GetProperty("xshell").GetProperty("services").GetProperty("areas")
                .GetProperty("options").GetProperty("definitions").GetProperty("shop").GetProperty("routes");
            Assert.Equal("./pages/order.js?mode=edit#summary", routes.GetProperty("/orders/{id}").GetString());
        }
        [Fact]
        public async Task DevelopmentModuleIndexJson_IsDiscovered() {
            // Verify that development module manifest JSON is discovered.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.json", ModuleDescriptor);

            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/index.json");

            Assert.Equal(StatusCodes.Status200OK, response.StatusCode);
            using var manifest = JsonDocument.Parse(response.Text);
            Assert.Equal("demo", manifest.RootElement.GetProperty("id").GetString());
            foreach (var legacy in new[] { "manifest.json", "manifest.jsonc", "index.jsonc" }) {
                var old = await SendAsync(workspace.PathFor("resources"), $"/_repositories/demo/0.9.0.dev/{legacy}");
                Assert.Equal(StatusCodes.Status404NotFound, old.StatusCode);
            }
        }
        [Fact]
        public async Task LegacyModuleFilename_IsNotDiscoveredForCompilation() {
            // Verify that legacy module filename is not discovered for compilation.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/module.jsonc", ModuleDescriptor);
            workspace.Write("resources/demo/component.html", "<template><p>Legacy</p></template>");

            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/component.js");

            Assert.Equal(StatusCodes.Status204NoContent, response.StatusCode);
            Assert.Equal(1, response.NextCalls);
        }
        [Fact]
        public async Task DevelopmentDescriptor_HeadHasGetHeadersWithoutBody() {
            // Verify that development descriptor HEAD has GET headers without body.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", ModuleDescriptor);
            workspace.Write("resources/demo/a.txt", "alpha");

            var get = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/index.json");
            var head = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/index.json", method: HttpMethods.Head);

            Assert.Equal(StatusCodes.Status200OK, head.StatusCode);
            Assert.Empty(head.Body);
            Assert.Equal(get.Body.Length, head.Headers.ContentLength);
            Assert.Equal(get.ContentType, head.ContentType);
            AssertNoCache(head);
            Assert.Equal(0, head.NextCalls);
        }
        [Fact]
        public async Task DevelopmentXShellDescriptor_PreservesMetadataAndEmbedsFrameworkInventory() {
            // Verify that development XShell descriptor preserves metadata and embeds framework inventory.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/xshell/index.jsonc", """
                { "type": "module", "id": "xshell", "version": "0.9.0",
                    "label": "XShell", "description": "Core runtime.", "tags": ["framework", "runtime"], "icon": "x-xshell",
                    "package": { "publish": ["/bootstrap.js"] },
                    "assets": { "basePath": "app:/_assets" },
                    "resolver": { "esm": { "xshell": { "src": "/xshell.js" } } },
                    "services": { "temp": { "implementation": "/services/temp.js" } },
                    "ui": { "components": {} },
                    "hash": "stale", "builtAt": "2000-01-01T00:00:00Z",
                    "files": [{ "path": "/stale.js" }]
                }
                """);
            workspace.Write("resources/xshell/bootstrap.js", "bootstrap");
            workspace.Write("resources/xshell/sw.js", "worker");
            workspace.Write("resources/xshell/contracts/runtime.json", "{ \"label\": \"Runtime\" }");

            const string mount = "/_repositories/xshell-dev";
            var response = await SendAsync(workspace.PathFor("resources"), mount + "/xshell/0.9.0.dev/index.json", requestBasePath: mount);

            using var descriptor = JsonDocument.Parse(response.Text);
            var framework = descriptor.RootElement;
            // Keep authored metadata alongside the regenerated file inventory.
            Assert.Equal(StatusCodes.Status200OK, response.StatusCode);
            Assert.False(framework.TryGetProperty("xshell", out _));
            Assert.False(framework.TryGetProperty("hash", out _));
            Assert.False(framework.TryGetProperty("builtAt", out _));
            Assert.Equal("app:/_assets", framework.GetProperty("assets").GetProperty("basePath").GetString());
            Assert.Equal("/xshell.js", framework.GetProperty("resolver").GetProperty("esm").GetProperty("xshell").GetProperty("src").GetString());
            Assert.Equal("/services/temp.js", framework.GetProperty("services").GetProperty("temp").GetProperty("implementation").GetString());
            Assert.Equal(JsonValueKind.Object, framework.GetProperty("ui").GetProperty("components").ValueKind);
            Assert.Equal("/bootstrap.js", framework.GetProperty("package").GetProperty("publish")[0].GetString());
            Assert.Equal("XShell", framework.GetProperty("label").GetString());
            Assert.Equal("Core runtime.", framework.GetProperty("description").GetString());
            Assert.Equal(["framework", "runtime"], framework.GetProperty("tags").EnumerateArray().Select(tag => tag.GetString()));
            Assert.Equal("x-xshell", framework.GetProperty("icon").GetString());
            var files = ReadInventory(framework.GetProperty("files"));
            Assert.Equal(["/bootstrap.js", "/contracts/runtime.json", "/sw.js"], files.Select(file => file.Path));
            var contract = framework.GetProperty("files").EnumerateArray()
                .Single(file => file.GetProperty("path").GetString() == "/contracts/runtime.json").GetProperty("resource");
            Assert.Equal("contract", contract.GetProperty("type").GetString());
            Assert.Equal("Runtime", contract.GetProperty("label").GetString());
        }
        [Fact]
        public async Task DevelopmentNestedIndex_IsServedAsAResource() {
            // A nested index belongs to the module's resources and is not enriched as a module index.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", VersionedDescriptor);
            const string data = """{ "value": 42 }""";
            var names = new[] { "index.json", "index.jsonc", "manifest.json", "manifest.jsonc" };
            foreach (var name in names) {
                workspace.Write($"resources/demo/data/{name}", data);
                var response = await SendAsync(workspace.PathFor("resources"), $"/_repositories/demo/0.9.0.dev/data/{name}");
                Assert.Equal(StatusCodes.Status200OK, response.StatusCode);
                Assert.Equal(data, response.Text);
            }
            var index = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/0.9.0.dev/index.json");
            using var document = JsonDocument.Parse(index.Body);
            var inventory = document.RootElement.GetProperty("files").EnumerateArray().Select(file => file.GetProperty("path").GetString()).ToArray();
            foreach (var name in names) Assert.Contains($"/data/{name}", inventory);
            workspace.Write("resources/demo/module.zip", "Production archive");
            var archive = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/0.9.0.dev/module.zip");
            Assert.Equal(StatusCodes.Status404NotFound, archive.StatusCode);
            foreach (var name in names.Append("module.zip")) {
                var response = await SendAsync(workspace.PathFor("resources"), $"/_repositories/demo/0.9.0.dev/{name.ToUpperInvariant()}/data.txt");
                Assert.Equal(StatusCodes.Status404NotFound, response.StatusCode);
                Assert.Equal(0, response.NextCalls);
            }
        }
        [Fact]
        public async Task DevelopmentNestedXShellJavaScript_BypassesModuleCompilation() {
            // Verify that development nested XShell JavaScript bypasses module compilation.
            using var workspace = new TemporaryDirectory();
            const string source = "export const framework = true;";
            workspace.Write("resources/DProjects.XShell/xshell/index.jsonc", "{ \"type\": \"module\", \"xshell\": {} }");
            workspace.Write("resources/DProjects.XShell/xshell/bootstrap.js", source);

            var response = await SendAsync(workspace.PathFor("resources"),
                "/_repositories/DProjects.XShell/xshell/bootstrap.js");

            Assert.True(response.StatusCode == StatusCodes.Status200OK, response.Text);
            Assert.Equal(source, response.Text);
        }
        [Fact]
        public async Task DevelopmentDescriptor_AmbiguousSourceRepresentationsAreRejected() {
            // Verify that development descriptor ambiguous source representations are rejected.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.json", ModuleDescriptor);
            workspace.Write("resources/demo/index.jsonc", ModuleDescriptor);

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                SendAsync(workspace.PathFor("resources"), "/_repositories/demo/index.json"));

            Assert.Contains("both index.json and index.jsonc", exception.Message);
        }
        [Fact]
        public async Task DevelopmentModuleDescriptor_RequiresExactlyOneLocalDefinition() {
            // Verify that development module descriptor requires exactly one local definition.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", "{ \"type\": \"module\", \"modules\": { \"a\": {}, \"b\": {} } }");

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                SendAsync(workspace.PathFor("resources"), "/_repositories/demo/index.json"));

            Assert.Contains("cannot define top-level modules", exception.Message);
        }
        [Fact]
        public async Task DevelopmentHtmlSfc_IsCompiledAtJavaScriptPathWithoutAuthoredDefaults() {
            // Verify that development HTML SFC is compiled at JavaScript path without authored defaults.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", """{ "type": "module", "id": "demo", "version": "0.9.0" }""");
            workspace.Write("resources/demo/pages/page.html", "<template><p>Hello</p></template>");

            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/pages/page.js");

            Assert.Equal(StatusCodes.Status200OK, response.StatusCode);
            Assert.StartsWith("application/javascript", response.ContentType, StringComparison.OrdinalIgnoreCase);
            Assert.Contains("template: `<p>Hello</p>`", response.Text);
            Assert.Contains("templateRenderer:", response.Text);
            AssertNoCache(response);
            Assert.Equal(0, response.NextCalls);
        }
        [Fact]
        public async Task DevelopmentRootJavaScript_DoesNotUsePageRenderEngine() {
            // Verify that development root JavaScript does not use page render engine.
            using var workspace = new TemporaryDirectory();
            const string source = "export default { value: 1 };";
            workspace.Write("resources/demo/index.jsonc", ModuleDescriptor);
            workspace.Write("resources/demo/module.js", source);

            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/module.js");

            Assert.Equal(StatusCodes.Status200OK, response.StatusCode);
            Assert.Equal(source, response.Text);
            AssertNoCache(response);
            Assert.Equal(0, response.NextCalls);
        }
        [Fact]
        public async Task DevelopmentHtmlSfc_HeadCompilesAtJavaScriptPathWithoutBody() {
            // Verify that development HTML SFC HEAD compiles at JavaScript path without body.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", ModuleDescriptor);
            workspace.Write("resources/demo/component.html", "<template><p>Héllo</p></template>");

            var root = workspace.PathFor("resources");
            var get = await SendAsync(root, "/_repositories/demo/component.js");
            var head = await SendAsync(root, "/_repositories/demo/component.js", method: HttpMethods.Head);

            Assert.Equal(StatusCodes.Status200OK, get.StatusCode);
            Assert.Contains("Héllo", get.Text);
            Assert.StartsWith("application/javascript", get.ContentType, StringComparison.OrdinalIgnoreCase);
            AssertCompiledHeadMatchesGet(get, head);
        }
        [Fact]
        public async Task DevelopmentHtmlSfc_IsNotServedAtAuthoredPath() {
            // Verify that development HTML SFC is not served at authored path.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", ModuleDescriptor);
            workspace.Write("resources/demo/component.html", "<template><p>Hello</p></template>");

            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/component.html");

            Assert.Equal(StatusCodes.Status404NotFound, response.StatusCode);
            Assert.Empty(response.Body);
            Assert.Equal(0, response.NextCalls);
        }
        [Fact]
        public async Task DevelopmentRuntimePathCollision_IsRejected() {
            // Verify that development runtime path collision is rejected.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", ModuleDescriptor);
            workspace.Write("resources/demo/component.js", "export default {};");
            workspace.Write("resources/demo/component.html", "<template><p>Hello</p></template>");

            var root = workspace.PathFor("resources");
            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => SendAsync(root, "/_repositories/demo/component.js"));

            Assert.Contains("component.js", exception.Message);
            Assert.Contains("component.html", exception.Message);
            Assert.Contains("/demo/component.js", exception.Message);
        }
        [Fact]
        public async Task DevelopmentJavaScript_CompilesResourceReferences() {
            // Verify that development JavaScript compiles resource references.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", ModuleDescriptor);
            const string source = "export default { meta: { renderEngine: 'html' }, style: `.card { background: url('./image.png'); }` };";
            workspace.Write("resources/demo/component.js", source);

            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/component.js");

            Assert.Equal(StatusCodes.Status200OK, response.StatusCode);
            Assert.StartsWith("application/javascript", response.ContentType, StringComparison.OrdinalIgnoreCase);
            Assert.Contains("url('/image.png')", response.Text);
            Assert.DoesNotContain("url('./image.png')", response.Text);
            Assert.Equal(0, response.NextCalls);
        }
        [Fact]
        public async Task DevelopmentJavaScript_HeadHasGetHeadersWithoutBody() {
            // Verify that development JavaScript HEAD has GET headers without body.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", ModuleDescriptor);
            workspace.Write("resources/demo/component.js", "export default { meta: { renderEngine: 'html' }, label: 'café' };");

            var root = workspace.PathFor("resources");
            var get = await SendAsync(root, "/_repositories/demo/component.js");
            var head = await SendAsync(root, "/_repositories/demo/component.js", method: HttpMethods.Head);

            Assert.Equal(StatusCodes.Status200OK, get.StatusCode);
            Assert.Contains("café", get.Text);
            Assert.True(get.Body.Length > get.Text.Length);
            Assert.StartsWith("application/javascript", get.ContentType, StringComparison.OrdinalIgnoreCase);
            AssertCompiledHeadMatchesGet(get, head);
        }
        [Fact]
        public async Task DevelopmentCss_CompilesRelativeResourceUrl() {
            // Verify that development CSS compiles relative resource URL.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", ModuleDescriptor);
            workspace.Write("resources/demo/styles/site.css", ".card { background: url('../image.png'); }");

            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/styles/site.css");

            Assert.Equal(StatusCodes.Status200OK, response.StatusCode);
            Assert.StartsWith("text/css", response.ContentType, StringComparison.OrdinalIgnoreCase);
            Assert.Contains("url('/image.png')", response.Text);
            AssertNoCache(response);
            Assert.Equal(0, response.NextCalls);
        }
        [Fact]
        public async Task DevelopmentCss_HeadHasGetHeadersWithoutBody() {
            // Verify that development CSS HEAD has GET headers without body.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", ModuleDescriptor);
            workspace.Write("resources/demo/styles/site.css", ".café { background: url('../image.png'); }");

            var root = workspace.PathFor("resources");
            var get = await SendAsync(root, "/_repositories/demo/styles/site.css");
            var head = await SendAsync(root, "/_repositories/demo/styles/site.css", method: HttpMethods.Head);

            Assert.Equal(StatusCodes.Status200OK, get.StatusCode);
            Assert.Contains("url('/image.png')", get.Text);
            Assert.StartsWith("text/css", get.ContentType, StringComparison.OrdinalIgnoreCase);
            AssertCompiledHeadMatchesGet(get, head);
        }
        [Theory]
        [InlineData("POST", "/_repositories/demo/component.js")]
        [InlineData("PUT", "/_repositories/demo/styles/site.css")]
        [InlineData("POST", "/_repositories/demo/component.html")]
        public async Task DevelopmentCompiler_OtherMethodsContinueDownstream(string method, string requestPath) {
            // Verify that development compiler other methods continue downstream.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", ModuleDescriptor);
            workspace.Write("resources/demo/component.js", "export default { label: 'compiled' };");
            workspace.Write("resources/demo/component.html", "<template><p>Source</p></template>");
            workspace.Write("resources/demo/styles/site.css", ".card { color: red; }");

            var response = await SendAsync(workspace.PathFor("resources"), requestPath, method: method);

            Assert.Equal(StatusCodes.Status204NoContent, response.StatusCode);
            Assert.Equal(1, response.NextCalls);
            Assert.Empty(response.Body);
            Assert.Null(response.ContentType);
        }
        [Fact]
        public async Task DevelopmentResourceWithoutModuleDescriptor_UsesStaticFileStage() {
            // Verify that development resource without module descriptor uses static file stage.
            using var workspace = new TemporaryDirectory();
            const string source = "export default { style: `url('./image.png')` };";
            workspace.Write("resources/orphan.js", source);
            workspace.Write("index.jsonc", ModuleDescriptor);

            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/orphan.js");

            Assert.Equal(StatusCodes.Status200OK, response.StatusCode);
            Assert.Equal(source, response.Text);
            Assert.Equal(0, response.NextCalls);
        }
        [Fact]
        public async Task DevelopmentMissingCompiledResource_Returns404() {
            // Verify that development missing compiled resource returns 404.
            using var workspace = new TemporaryDirectory();
            Directory.CreateDirectory(workspace.PathFor("resources"));

            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/missing.js");

            Assert.Equal(StatusCodes.Status404NotFound, response.StatusCode);
            Assert.Equal(0, response.NextCalls);
        }
        [Theory]
        [InlineData("../outside.txt")]
        [InlineData("../outside.js")]
        [InlineData("%252e%252e/outside.txt")]
        public async Task Traversal_DoesNotServeFileOutsideResourceRoot(string relativePath) {
            // Verify that traversal does not serve file outside resource root.
            using var workspace = new TemporaryDirectory();
            workspace.Write("outside.txt", "outside secret");
            workspace.Write("outside.js", "outside secret");
            Directory.CreateDirectory(workspace.PathFor("resources"));

            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/" + relativePath);

            Assert.True(response.StatusCode is StatusCodes.Status404NotFound or StatusCodes.Status204NoContent);
            Assert.DoesNotContain("outside secret", response.Text);
            var staticResponse = await SendStaticAsync(workspace.PathFor("resources"), "/_resources/" + relativePath);
            Assert.Equal(StatusCodes.Status404NotFound, staticResponse.StatusCode);
            Assert.DoesNotContain("outside secret", staticResponse.Text);
        }
        [Fact]
        public async Task DescriptorTraversal_DoesNotIndexDirectoryOutsideResourceRoot() {
            // Verify that descriptor traversal does not index directory outside resource root.
            using var workspace = new TemporaryDirectory();
            workspace.Write("outside/index.jsonc", ModuleDescriptor);
            workspace.Write("outside/secret.txt", "outside secret");
            Directory.CreateDirectory(workspace.PathFor("resources"));

            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/../outside/index.json");

            Assert.Equal(StatusCodes.Status404NotFound, response.StatusCode);
            Assert.Empty(response.Body);
            Assert.Equal(0, response.NextCalls);
        }
        [Theory]
        [InlineData("demo", "{ \"type\": \"module\", \"id\": \"demo\", \"version\": \"0.9.0\", \"dependencies\": { \"xshell\": \"module:xshell:*\" } }")]
        [InlineData("xshell", "{ \"type\": \"module\", \"id\": \"xshell\", \"version\": \"0.9.0\" }")]
        public async Task DevelopmentRepositoryIndex_GetAndHeadIncludeGeneration(string moduleId, string manifest) {
            // Verify that development repository index GET and HEAD include generation.
            using var workspace = new TemporaryDirectory();
            workspace.Write($"resources/{moduleId}/index.jsonc", manifest);
            var root = workspace.PathFor("resources");
            const string path = "/_repositories/index.json";

            var get = await SendAsync(root, path);
            var head = await SendAsync(root, path, HttpMethods.Head);

            Assert.Equal(200, get.StatusCode);
            Assert.StartsWith("application/json", get.ContentType);
            Assert.Equal(get.Body.Length, get.Headers.ContentLength);
            Assert.Equal(get.Body.Length, head.Headers.ContentLength);
            Assert.Equal(get.ContentType, head.ContentType);
            Assert.Empty(head.Body);
            AssertNoCache(get);
            AssertNoCache(head);
            Assert.Equal(0, get.NextCalls + head.NextCalls);
            using var index = JsonDocument.Parse(get.Text);
            var generation = index.RootElement.GetProperty("modules").GetProperty(moduleId).GetProperty("versions").GetProperty("0.9.0");
            Assert.Equal($"{moduleId}/0.9.0.dev/", generation.GetProperty("baseUrl").GetString());
            Assert.Equal(JsonValueKind.Null, generation.GetProperty("files").EnumerateArray().Single(file => file.GetProperty("path").GetString() == "/index.json").GetProperty("hash").ValueKind);
            Assert.False(generation.TryGetProperty("integrity", out _));
            Assert.False(generation.TryGetProperty("path", out _));
            Assert.Equal(["baseUrl", "dependencies", "files"], generation.EnumerateObject().Select(property => property.Name).OrderBy(name => name));
            if (moduleId == "demo") Assert.Equal("module:xshell:*", generation.GetProperty("dependencies").GetProperty("xshell").GetString());
            else Assert.Empty(generation.GetProperty("dependencies").EnumerateObject());
        }
        [Theory]
        [InlineData("demo")]
        [InlineData("xshell")]
        public async Task DevelopmentManifest_RejectsAuthoredPhysicalAssets(string moduleId) {
            // Reject physical artifact overrides before generating the Development manifest.
            using var workspace = new TemporaryDirectory();
            const string definition = """{ "type": "module", "version": "0.9.0", "assets": { "url": "url:./", "integrity": "stale" } }""";
            var source = $$"""{ "id": "{{moduleId}}", {{definition[1..^1]}} }""";
            workspace.Write($"resources/{moduleId}/index.jsonc", source);

            var response = await SendAsync(workspace.PathFor("resources"), $"/_repositories/{moduleId}/0.9.0.dev/index.json");
            Assert.Equal(StatusCodes.Status500InternalServerError, response.StatusCode);
        }
        [Theory]
        [InlineData("/providers/logger-console.js", "LoggerConsole")]
        [InlineData("/providers/logger-indexeddb.js", "LoggerIndexedDB")]
        [InlineData("/providers/log-reader-indexeddb.js", "LogReaderIndexedDB")]
        [InlineData("/services/log-reader.js", "LogReader")]
        public async Task DevelopmentRepository_IndexesAndServesBundledLogsModule(string resourcePath, string implementationName) {
            // Use the resource tree copied by the project build, then follow its generated index URLs.
            var root = Path.Combine(AppContext.BaseDirectory, "Resources", "DProjects.XShell");
            var catalog = await SendAsync(root, "/_repositories/index.json");
            Assert.Equal(200, catalog.StatusCode);
            using var repository = JsonDocument.Parse(catalog.Body);
            var entry = repository.RootElement.GetProperty("modules").GetProperty("x-logs");
            var generation = Assert.Single(entry.GetProperty("versions").EnumerateObject());
            Assert.Equal("0.9.0", generation.Name);
            var manifestPath = "/_repositories/" + generation.Value.GetProperty("baseUrl").GetString() + "index.json";
            var descriptor = await SendAsync(root, manifestPath);
            Assert.Equal(200, descriptor.StatusCode);
            using var manifest = JsonDocument.Parse(descriptor.Body);

            // Check that development inventory and versioned resource serving expose the same implementation.
            var files = manifest.RootElement.GetProperty("files");
            Assert.Contains(files.EnumerateArray(), file => file.GetProperty("path").GetString() == resourcePath);
            var resource = await SendAsync(root, manifestPath[..manifestPath.LastIndexOf('/')] + resourcePath);
            Assert.Equal(200, resource.StatusCode);
            Assert.Contains($"export default class {implementationName}", resource.Text);
            Assert.Equal(0, catalog.NextCalls + descriptor.NextCalls + resource.NextCalls);
        }
        [Fact]
        public async Task DevelopmentRepository_CompilesLogPagesAndViewer() {
            // Check inventory and compilation for both Pages and the shared Component.
            var root = Path.Combine(AppContext.BaseDirectory, "Resources", "DProjects.XShell");
            var descriptor = await SendAsync(root, "/_repositories/x-logs/0.9.0.dev/index.json");
            Assert.Equal(200, descriptor.StatusCode);
            using var manifest = JsonDocument.Parse(descriptor.Body);
            var files = manifest.RootElement.GetProperty("files");
            foreach (var path in new[] { "/pages/logs.js", "/pages/log-record.js", "/pages/live-logs.js", "/components/x-logview.js" }) {
                Assert.Contains(files.EnumerateArray(), file => file.GetProperty("path").GetString() == path);
                var resource = await SendAsync(root, "/_repositories/x-logs/0.9.0.dev" + path);
                Assert.Equal(200, resource.StatusCode);
                Assert.Contains("templateRenderer:", resource.Text);
            }
            foreach (var path in new[] { "/contracts/log-reader.json", "/utils/indexeddb.js", "/utils/record.js", "/utils/log-list.js", "/styles/log-list.css" }) {
                Assert.Contains(files.EnumerateArray(), file => file.GetProperty("path").GetString() == path);
            }
            var demo = await SendAsync(root, "/_repositories/x-demo/0.9.0.dev/index.json");
            Assert.Equal(200, demo.StatusCode);
            Assert.Contains("module:x-logs:latest", demo.Text);
            Assert.Contains("module:xshell-diagnostics:latest", demo.Text);
            Assert.DoesNotContain("page:x-logs:/pages/logs.js", demo.Text);
            Assert.DoesNotContain("page:x-logs:/pages/live-logs.js", demo.Text);
        }
        [Fact]
        public async Task DevelopmentRepository_IndexesAndServesGroupedDiagnosticsPages() {
            // Read the generated inventory and request representative Pages through the versioned resource handler.
            var root = Path.Combine(AppContext.BaseDirectory, "Resources", "DProjects.XShell");
            const string mount = "/_repositories/xshell-dev";
            const string module = mount + "/xshell-diagnostics/0.9.0.dev";
            var descriptor = await SendAsync(root, module + "/index.json", requestBasePath: mount);
            Assert.Equal(200, descriptor.StatusCode);
            using var manifest = JsonDocument.Parse(descriptor.Body);
            var pages = manifest.RootElement.GetProperty("files").EnumerateArray()
                .Where(file => file.TryGetProperty("resource", out var resource) && resource.GetProperty("type").GetString() == "page")
                .ToDictionary(file => file.GetProperty("path").GetString()!, file => file.GetProperty("resource").GetProperty("title").GetString());
            Assert.Equal(24, pages.Count);
            Assert.Single(pages.Keys, path => path.Split('/').Length == 3);
            foreach (var (path, title) in new[] {
                ("/pages/index.js", "Diagnostics console"), ("/pages/application/modules.js", "Modules"), ("/pages/runtime/tasks.js", "Tasks"),
                ("/pages/resources/resolver.js", "Resolver"), ("/pages/ui/components.js", "Components"), ("/pages/services/services.js", "Services"),
                ("/pages/browser/service-worker.js", "Service Worker"), ("/pages/detail/tasks-detail.js", "Task details")
            }) {
                Assert.Equal(title, pages[path]);
                var page = await SendAsync(root, module + path, requestBasePath: mount);
                Assert.Equal(200, page.StatusCode);
                Assert.Contains("templateRenderer:", page.Text);
            }
            var oldPage = await SendAsync(root, module + "/pages/modules.js", requestBasePath: mount);
            Assert.Equal(404, oldPage.StatusCode);
        }
        [Fact]
        public async Task DevelopmentRepositoryIndex_ReflectsManifestVersionChanges() {
            // Verify that development repository index reflects manifest version changes.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", "{ \"type\": \"module\", \"id\": \"demo\", \"version\": \"0.9.0\" }");
            var root = workspace.PathFor("resources");
            var first = await SendAsync(root, "/_repositories/index.json");
            workspace.Write("resources/demo/index.jsonc", "{ \"type\": \"module\", \"id\": \"demo\", \"version\": \"1.0.0\" }");
            var second = await SendAsync(root, "/_repositories/index.json");

            Assert.Contains("0.9.0", first.Text);
            Assert.Contains("1.0.0", second.Text);
            Assert.DoesNotContain("0.9.0", second.Text);
            Assert.Equal(0, first.NextCalls + second.NextCalls);
        }
        [Fact]
        public async Task DevelopmentRepositoryIndex_GetAndHeadReflectCurrentModules() {
            // Verify that development repository index GET and HEAD reflect current modules.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/x-demo/index.jsonc", "{ \"type\": \"module\", \"id\": \"x-demo\", \"version\": \"1.2.3\" }");
            workspace.Write("resources/xshell/index.jsonc", "{ \"type\": \"module\", \"id\": \"xshell\", \"version\": \"0.9.0\" }");
            var root = workspace.PathFor("resources");

            var get = await SendAsync(root, "/_repositories/index.json");
            var head = await SendAsync(root, "/_repositories/index.json", HttpMethods.Head);
            workspace.Write("resources/x-filesystem/index.jsonc", "{ \"type\": \"module\", \"id\": \"x-filesystem\", \"version\": \"2.1.0\" }");
            var updated = await SendAsync(root, "/_repositories/index.json");
            Directory.Delete(workspace.PathFor("resources/x-filesystem"), recursive: true);
            var removed = await SendAsync(root, "/_repositories/index.json");

            Assert.Equal(200, get.StatusCode);
            Assert.StartsWith("application/json", get.ContentType);
            Assert.Equal(get.Body.Length, get.Headers.ContentLength);
            Assert.Equal(get.Body.Length, head.Headers.ContentLength);
            Assert.Equal(get.ContentType, head.ContentType);
            Assert.Empty(head.Body);
            AssertNoCache(get);
            AssertNoCache(head);
            using var index = JsonDocument.Parse(get.Text);
            Assert.Equal("", index.RootElement.GetProperty("id").GetString());
            Assert.Equal("", index.RootElement.GetProperty("label").GetString());
            Assert.Equal("", index.RootElement.GetProperty("description").GetString());
            Assert.Equal("", index.RootElement.GetProperty("author").GetString());
            Assert.Equal("", index.RootElement.GetProperty("website").GetString());
            Assert.Equal("", index.RootElement.GetProperty("icon").GetString());
            Assert.Empty(index.RootElement.GetProperty("tags").EnumerateArray());
            Assert.Equal(["x-demo", "xshell"], index.RootElement.GetProperty("modules").EnumerateObject().Select(item => item.Name));
            Assert.Equal("x-demo/1.2.3.dev/", index.RootElement.GetProperty("modules").GetProperty("x-demo")
                .GetProperty("versions").GetProperty("1.2.3").GetProperty("baseUrl").GetString());
            Assert.Contains("x-filesystem", updated.Text);
            Assert.DoesNotContain("x-filesystem", removed.Text);
            Assert.Equal(0, get.NextCalls + head.NextCalls + updated.NextCalls + removed.NextCalls);
        }
        [Fact]
        public async Task DevelopmentRepositoryIndex_ReflectsAuthoredMetadataAndModules() {
            // Verify that the generated catalog combines the authored metadata with live module selections.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", VersionedDescriptor);
            const string authored = """
                {
                    "type": "repository", "id": "xshell-dev", "label": "Development", "description": "Local modules.",
                    "author": "XShell Team", "website": "https://example.test", "icon": "x-module", "tags": ["local", "development"]
                }
                """;
            workspace.Write("resources/index.json", authored);
            var root = workspace.PathFor("resources");
            var indexPath = workspace.PathFor("resources/index.json");
            var authoredBytes = File.ReadAllBytes(indexPath);

            // Both URL casings must generate the same catalog from the single authored file.
            string? expectedCatalog = null;
            foreach (var requestPath in new[] { "/_repositories/index.json", "/_repositories/INDEX.JSON" }) {
                var response = await SendAsync(root, requestPath);
                var head = await SendAsync(root, requestPath, HttpMethods.Head);
                Assert.Equal(200, response.StatusCode);
                Assert.Equal(200, head.StatusCode);
                Assert.Equal("application/json", response.ContentType);
                Assert.Equal(response.ContentType, head.ContentType);
                Assert.Equal(response.Body.Length, response.Headers.ContentLength);
                Assert.Equal(response.Body.Length, head.Headers.ContentLength);
                Assert.Empty(head.Body);
                AssertNoCache(response);
                AssertNoCache(head);
                expectedCatalog ??= response.Text;
                Assert.Equal(expectedCatalog, response.Text);

                // Check the generated selections alongside all authored metadata.
                using var index = JsonDocument.Parse(response.Text);
                Assert.Equal("repository", index.RootElement.GetProperty("type").GetString());
                Assert.Equal("xshell-dev", index.RootElement.GetProperty("id").GetString());
                Assert.Equal("Development", index.RootElement.GetProperty("label").GetString());
                Assert.Equal("Local modules.", index.RootElement.GetProperty("description").GetString());
                Assert.Equal("XShell Team", index.RootElement.GetProperty("author").GetString());
                Assert.Equal("https://example.test", index.RootElement.GetProperty("website").GetString());
                Assert.Equal("x-module", index.RootElement.GetProperty("icon").GetString());
                Assert.Equal(["local", "development"], index.RootElement.GetProperty("tags").EnumerateArray().Select(tag => tag.GetString()));
                Assert.Equal("demo/0.9.0.dev/", index.RootElement.GetProperty("modules").GetProperty("demo")
                    .GetProperty("versions").GetProperty("0.9.0").GetProperty("baseUrl").GetString());
                Assert.Equal(authoredBytes, File.ReadAllBytes(indexPath));
            }

            // Read fresh metadata and rediscover the module after the source changes.
            const string updatedMetadata = """{ "type": "repository", "label": "Updated" }""";
            workspace.Write("resources/index.json", updatedMetadata);
            workspace.Write("resources/demo/index.jsonc", VersionedDescriptor.Replace("0.9.0", "1.0.0"));
            var updated = await SendAsync(root, "/_repositories/index.json");
            Assert.Equal(200, updated.StatusCode);
            using var updatedIndex = JsonDocument.Parse(updated.Text);
            var version = Assert.Single(updatedIndex.RootElement.GetProperty("modules").GetProperty("demo").GetProperty("versions").EnumerateObject());
            Assert.Equal("1.0.0", version.Name);
            Assert.Equal("demo/1.0.0.dev/", version.Value.GetProperty("baseUrl").GetString());
            Assert.Equal("Updated", updatedIndex.RootElement.GetProperty("label").GetString());
            Assert.Equal("", updatedIndex.RootElement.GetProperty("description").GetString());
            Assert.Empty(updatedIndex.RootElement.GetProperty("tags").EnumerateArray());
            Assert.Equal(updatedMetadata, File.ReadAllText(workspace.PathFor("resources/index.json")));
        }
        [Theory]
        [InlineData("Development")]
        [InlineData("local")]
        public async Task DevelopmentRepositoryIndex_RejectsInvalidOrDuplicateTags(string tag) {
            // Verify that development repository index rejects invalid or duplicate tags.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", VersionedDescriptor);
            var root = workspace.PathFor("resources");
            workspace.Write("resources/index.json", JsonSerializer.Serialize(new { type = "repository", tags = new[] { "local", tag } }));

            var response = await SendAsync(root, "/_repositories/index.json");

            Assert.Equal(StatusCodes.Status500InternalServerError, response.StatusCode);
            Assert.Empty(response.Body);
        }
        [Fact]
        public async Task DevelopmentRepositoryIndex_HandlesBasePathsAndProductionFallsThrough() {
            // Verify that development repository index handles base paths and production falls through.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", VersionedDescriptor);
            var root = workspace.PathFor("resources");

            var development = await SendAsync(root, "/prefix/catalog/index.json", requestBasePath: "/prefix/catalog");
            var production = await SendStaticAsync(root, "/_resources/index.json");

            Assert.Equal(200, development.StatusCode);
            Assert.Contains("demo", development.Text);
            Assert.Equal(204, production.StatusCode);
            Assert.Equal(1, production.NextCalls);
        }
        [Fact]
        public async Task DevelopmentRepositoryIndex_DoesNotExposeMalformedManifestDetails() {
            // Verify that development repository index does not expose malformed manifest details.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", "{ invalid");

            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/index.json");

            Assert.Equal(StatusCodes.Status500InternalServerError, response.StatusCode);
            Assert.Empty(response.Body);
            Assert.Equal(0, response.NextCalls);
        }
        [Theory]
        [InlineData("/_repositories/demo/index.json", 200, 0)]
        [InlineData("/_repositories/demo/0.9.0.dev/index.json", 200, 0)]
        [InlineData("/_repositories/../index.json", 404, 0)]
        public async Task DevelopmentRepositoryIndex_OnlyGeneratesTheRootIndex(string path, int status, int nextCalls) {
            // Verify that the development repository generates the root index without intercepting other index paths.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", VersionedDescriptor);
            var response = await SendAsync(workspace.PathFor("resources"), path);
            Assert.Equal(status, response.StatusCode);
            Assert.Equal(nextCalls, response.NextCalls);
        }
        [Fact]
        public async Task VersionedResources_UsePhysicalFilesAndExistingCompilationStages() {
            // Verify that versioned resources use physical files and existing compilation stages.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", """
                { "type": "module", "id": "demo", "version": "0.9.0", "package": { "publish": ["/pages/page.js"] },
                    "defaults": { "page": { "renderEngine": "x" } } }
                """);
            workspace.Write("resources/demo/pages/page.html",
                "<template><p>Versioned</p></template><script type=\"module\">export default { contract: { tags: ['demo', 'navigation'] } };</script>");
            workspace.Write("resources/demo/styles/site.css", ".card { background: url('../image.png'); }");
            workspace.Write("resources/demo/image.png", new byte[] { 1, 2, 3 });
            var root = workspace.PathFor("resources");

            var descriptor = await SendAsync(root, "/_repositories/demo/0.9.0.dev/index.json");
            var descriptorHead = await SendAsync(root, "/_repositories/demo/0.9.0.dev/index.json", HttpMethods.Head);
            var page = await SendAsync(root, "/_repositories/demo/0.9.0.dev/pages/page.js");
            var pageHead = await SendAsync(root, "/_repositories/demo/0.9.0.dev/pages/page.js", HttpMethods.Head);
            var css = await SendAsync(root, "/_repositories/demo/0.9.0.dev/styles/site.css");
            var image = await SendAsync(root, "/_repositories/demo/0.9.0.dev/image.png");

            Assert.Equal(200, descriptor.StatusCode);
            using var parsed = JsonDocument.Parse(descriptor.Text);
            var owner = parsed.RootElement;
            Assert.Equal("module", owner.GetProperty("type").GetString());
            Assert.Equal("/pages/page.js", owner.GetProperty("package").GetProperty("publish")[0].GetString());
            Assert.False(owner.TryGetProperty("assets", out _));
            var files = owner.GetProperty("files");
            var pageMetadata = files.EnumerateArray().Single(file => file.GetProperty("path").GetString() == "/pages/page.html").GetProperty("resource");
            Assert.Equal(["demo", "navigation"], pageMetadata.GetProperty("tags").EnumerateArray().Select(tag => tag.GetString()).ToArray());
            Assert.DoesNotContain("\"files\"", File.ReadAllText(workspace.PathFor("resources/demo/index.jsonc")));
            workspace.Write("resources/demo/pages/page.html",
                "<template><p>Versioned</p></template><script type=\"module\">export default { contract: { tags: ['demo', 'updated'] } };</script>");
            var updatedDescriptor = await SendAsync(root, "/_repositories/demo/0.9.0.dev/index.json");
            using var updatedParsed = JsonDocument.Parse(updatedDescriptor.Text);
            var updatedFiles = updatedParsed.RootElement.GetProperty("files");
            var updatedPage = updatedFiles.EnumerateArray().Single(file => file.GetProperty("path").GetString() == "/pages/page.html").GetProperty("resource");
            Assert.Equal(["demo", "updated"], updatedPage.GetProperty("tags").EnumerateArray().Select(tag => tag.GetString()).ToArray());
            AssertNoCache(descriptor);
            AssertCompiledHeadMatchesGet(descriptor, descriptorHead);
            Assert.Equal(200, page.StatusCode);
            Assert.Contains("Versioned", page.Text);
            AssertNoCache(page);
            AssertCompiledHeadMatchesGet(page, pageHead);
            Assert.Equal(200, css.StatusCode);
            Assert.Contains("url('/image.png')", css.Text);
            AssertNoCache(css);
            Assert.Equal(new byte[] { 1, 2, 3 }, image.Body);
            AssertNoCache(image);
            Assert.Equal(0, descriptor.NextCalls + updatedDescriptor.NextCalls + descriptorHead.NextCalls + page.NextCalls + pageHead.NextCalls +
                css.NextCalls + image.NextCalls);
        }
        [Theory]
        [InlineData("/_repositories/demo/index.json")]
        [InlineData("/_repositories/demo/0.9.0.dev/index.json")]
        [InlineData("/_repositories/index.json")]
        public async Task DevelopmentRejectsInvalidPublicationDeclarations(string path) {
            // Apply the authored publication contract at direct, versioned, and catalog entry points.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", """
                { "type": "module", "id": "demo", "version": "0.9.0", "package": { "publish": ["/../file.txt"] } }
                """);
            var root = workspace.PathFor("resources");
            if (path == "/_repositories/demo/index.json") {
                var failure = await Assert.ThrowsAsync<InvalidOperationException>(() => SendAsync(root, path));
                Assert.Contains("package.publish", failure.Message);
            } else {
                var response = await SendAsync(root, path);
                Assert.Equal(500, response.StatusCode);
            }
        }
        [Fact]
        public async Task VersionedFrameworkScripts_AndHeadUsePhysicalFiles() {
            // Verify that versioned framework scripts and HEAD use physical files.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/xshell/index.jsonc", """
                { "type": "module", "id": "xshell", "version": "0.9.0", "package": { "publish": ["/bootstrap.js"] }  }
                """);
            workspace.Write("resources/xshell/bootstrap.js", "bootstrap");
            workspace.Write("resources/xshell/sw.js", "worker");
            var root = workspace.PathFor("resources");

            const string mount = "/_repositories/xshell-dev";
            const string module = mount + "/xshell/0.9.0.dev";
            var bootstrap = await SendAsync(root, module + "/bootstrap.js", requestBasePath: mount);
            var worker = await SendAsync(root, module + "/sw.js", requestBasePath: mount);
            var head = await SendAsync(root, module + "/bootstrap.js", HttpMethods.Head, requestBasePath: mount);
            var descriptor = await SendAsync(root, module + "/index.json", requestBasePath: mount);

            Assert.Equal("bootstrap", bootstrap.Text);
            Assert.Equal("worker", worker.Text);
            using var parsed = JsonDocument.Parse(descriptor.Text);
            var owner = parsed.RootElement;
            Assert.Equal("/bootstrap.js", owner.GetProperty("package").GetProperty("publish")[0].GetString());
            Assert.False(owner.TryGetProperty("assets", out _));
            Assert.Equal(200, head.StatusCode);
            Assert.Empty(head.Body);
            Assert.Equal(bootstrap.Body.Length, head.Headers.ContentLength);
            AssertNoCache(head);
        }
        [Theory]
        [InlineData("1.0.0.dev/file.txt")]
        [InlineData("0.9.dev/file.txt")]
        [InlineData("0.9.0.dev/../file.txt")]
        [InlineData("0.9.0.dev/../../outside.txt")]
        [InlineData("0.9.0.dev/%2e%2e/outside.txt")]
        [InlineData("0.9.0.dev/%252e%252e/outside.txt")]
        [InlineData("0.9.0.dev/nested/%2e%2e/file.txt")]
        [InlineData("0.9.0.devx/file.txt")]
        [InlineData("0.9.0.dev")]
        [InlineData("0.9.0.dev/%2foutside.txt")]
        public async Task InvalidVersionedPaths_Return404(string suffix) {
            // Verify that invalid versioned paths return 404.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", VersionedDescriptor);
            workspace.Write("resources/demo/file.txt", "inside");
            workspace.Write("outside.txt", "outside secret");

            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/" + suffix);

            Assert.Equal(404, response.StatusCode);
            Assert.DoesNotContain("outside secret", response.Text);
        }
        [Fact]
        public async Task VersionedPath_RejectsManifestVersionMismatch() {
            // Verify that versioned path rejects manifest version mismatch.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", VersionedDescriptor);
            workspace.Write("resources/demo/file.txt", "inside");
            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/0.9.1.dev/file.txt");
            Assert.Equal(404, response.StatusCode);
        }
        [Theory]
        [InlineData("/_repositories/demo/index.json")]
        [InlineData("/_repositories/demo/0.9.0.dev/file.txt")]
        [InlineData("/_repositories/demo/0.9.0.dev/index.json")]
        public async Task UnsupportedMethod_DoesNotServeGeneratedResources(string path) {
            // Verify that unsupported method does not serve generated resources.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", VersionedDescriptor);
            workspace.Write("resources/demo/file.txt", "inside");
            var response = await SendAsync(workspace.PathFor("resources"), path, HttpMethods.Post);
            Assert.Equal(204, response.StatusCode);
            Assert.Empty(response.Body);
            Assert.Equal(1, response.NextCalls);
        }
        [Fact]
        public async Task NestedSymbolicLink_OutsideRootIsRejected() {
            // Verify that nested symbolic link outside root is rejected.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", VersionedDescriptor);
            workspace.Write("outside/secret.txt", "outside secret");
            try {
                Directory.CreateSymbolicLink(workspace.PathFor("resources/demo/nested"), workspace.PathFor("outside"));
            } catch (Exception exception) when (exception is UnauthorizedAccessException or IOException or PlatformNotSupportedException) {
                return;
            }
            var staticResponse = await SendStaticAsync(workspace.PathFor("resources"), "/_resources/demo/nested/secret.txt");
            Assert.Equal(404, staticResponse.StatusCode);
            foreach (var path in new[] { "/_repositories/demo/nested/secret.txt", "/_repositories/demo/0.9.0.dev/nested/secret.txt" }) {
                var response = await SendAsync(workspace.PathFor("resources"), path);
                Assert.Equal(404, response.StatusCode);
                Assert.DoesNotContain("outside secret", response.Text);
            }
            var descriptor = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/index.json");
            Assert.Equal(200, descriptor.StatusCode);
            Assert.DoesNotContain("secret.txt", descriptor.Text);
        }
        [Fact]
        public async Task UnsafeDefaultDocument_IsRejectedBeforeServingOrRedirecting() {
            // Verify that unsafe default document is rejected before serving or redirecting.
            using var workspace = new TemporaryDirectory();
            workspace.Write("outside.html", "outside secret");
            var folder = Directory.CreateDirectory(workspace.PathFor("resources/folder"));
            try {
                File.CreateSymbolicLink(Path.Combine(folder.FullName, "index.html"), workspace.PathFor("outside.html"));
            } catch (Exception exception) when (exception is UnauthorizedAccessException or IOException or PlatformNotSupportedException) {
                return;
            }
            foreach (var handler in new[] { typeof(DevRepositoryMiddleware), typeof(StaticFilesMiddleware) }) {
                foreach (var path in new[] { "/_repositories/folder", "/_repositories/folder/" }) {
                    var response = await SendAsync(workspace.PathFor("resources"), path, handler: handler);
                    Assert.Equal(404, response.StatusCode);
                    Assert.False(response.Headers.ContainsKey("Location"));
                    Assert.Empty(response.Body);
                }
            }
        }
        [Fact]
        public async Task LinkedAlternativeHtml_OutsideRootIsNotCompiled() {
            // Verify that linked alternative HTML outside root is not compiled.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", VersionedDescriptor);
            workspace.Write("outside/component.html", "<template>outside secret</template>");
            try {
                File.CreateSymbolicLink(workspace.PathFor("resources/demo/component.html"), workspace.PathFor("outside/component.html"));
            } catch (Exception exception) when (exception is UnauthorizedAccessException or IOException or PlatformNotSupportedException) {
                return;
            }

            var response = await SendAsync(workspace.PathFor("resources"), "/_repositories/demo/0.9.0.dev/component.js");

            Assert.Equal(404, response.StatusCode);
            Assert.Empty(response.Body);
            Assert.Equal(0, response.NextCalls);
        }
        [Fact]
        public async Task VersionedPath_IsDevelopmentOnly_AndUnversionedStillWorks() {
            // Verify that versioned path is development only and unversioned still works.
            using var workspace = new TemporaryDirectory();
            workspace.Write("resources/demo/index.jsonc", VersionedDescriptor);
            workspace.Write("resources/demo/file.txt", "source");
            var root = workspace.PathFor("resources");

            var production = await SendStaticAsync(root, "/_resources/demo/0.9.0.dev/file.txt");
            var unversioned = await SendAsync(root, "/_repositories/demo/file.txt");

            Assert.Equal(204, production.StatusCode);
            Assert.Equal("source", unversioned.Text);
        }

        // methods private
        private static ServerConfiguration.Middleware Declaration(Type handler, string mount, string directory, JsonElement? options = null) {
            // Build the middleware declaration passed to the test host.
            return new() {
                Handler = handler.FullName!,
                Path = mount,
                Options = options ?? JsonSerializer.SerializeToElement(new { directory })
            };
        }
        private static Task<MiddlewareResponse> SendStaticAsync(string resourceRoot, string requestPath, string requestBasePath = "/_resources") {
            // Send the static and return the result to the test.
            return SendAsync(resourceRoot, requestPath, requestBasePath: requestBasePath, handler: typeof(StaticFilesMiddleware));
        }
        private static async Task<MiddlewareResponse> SendAsync(string resourceRoot, string requestPath, string? method = null,
            string requestBasePath = "/_repositories", bool failDownstream = false, Type? handler = null, JsonElement? options = null) {
            // Send a request through the fixture pipeline and capture its response.
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { ContentRootPath = resourceRoot });
            builder.WebHost.UseTestServer();
            await using var host = builder.Build();
            var nextCalls = 0;
            RequestDelegate next = context => {
                Assert.Equal(requestPath, context.Request.Path.Value);
                if (failDownstream) throw new InvalidOperationException("Downstream failure.");
                nextCalls++;
                context.Response.StatusCode = StatusCodes.Status204NoContent;
                return Task.CompletedTask;
            };
            var app = new ApplicationBuilder(host.Services);
            MiddlewareRegistration.Prepare([Declaration(handler ?? typeof(DevRepositoryMiddleware), requestBasePath, resourceRoot, options)]).Registrations[0].Register(app, 0);
            app.Run(next);
            var context = new DefaultHttpContext();
            context.Request.Method = method ?? HttpMethods.Get;
            context.Request.Path = new PathString(requestPath);
            await using var body = new MemoryStream();
            context.Response.Body = body;

            try {
                await app.Build()(context);
            } finally {
                await host.StopAsync();
                Assert.Equal(requestPath, context.Request.Path.Value);
                Assert.Equal(PathString.Empty, context.Request.PathBase);
            }

            return new MiddlewareResponse(context.Response.StatusCode, body.ToArray(), context.Response.ContentType,
                context.Response.Headers, nextCalls);
        }
        private static void AssertNoCache(MiddlewareResponse response) {
            // Check the development response's cache directives for revalidation.
            var directives = response.Headers.CacheControl.ToString().Split(',',
                StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
            Assert.Contains("no-cache", directives);
            Assert.Contains("no-store", directives);
            Assert.Contains("must-revalidate", directives);
            Assert.Equal("no-cache", response.Headers.Pragma.ToString());
            Assert.Equal("0", response.Headers.Expires.ToString());
        }
        private static void AssertCompiledHeadMatchesGet(MiddlewareResponse get, MiddlewareResponse head) {
            // Check that HEAD returns the same resource metadata as GET without transferring the body.
            Assert.Equal(get.StatusCode, head.StatusCode);
            Assert.Equal(get.ContentType, head.ContentType);
            Assert.Equal(get.Body.Length, get.Headers.ContentLength);
            Assert.Equal(get.Body.Length, head.Headers.ContentLength);
            Assert.Empty(head.Body);
            AssertNoCache(get);
            AssertNoCache(head);
            Assert.Equal(0, get.NextCalls);
            Assert.Equal(0, head.NextCalls);
        }
        private static InventoryEntry[] ReadInventory(JsonElement inventory) {
            // Read generated inventory entries into values that the test can compare.
            return inventory.EnumerateArray().Select(item => new InventoryEntry(
                item.GetProperty("path").GetString()!, item.GetProperty("size").GetInt64(), item.GetProperty("hash").GetString()!
            )).ToArray();
        }
    }
}
