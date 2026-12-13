using DProjects.XShell.Middlewares;
using System.Reflection;
using System.Text.Json;
using DProjects.XShell.Services;
using DProjects.XShell.Services.Packaging;

namespace DProjects.XShell.Test {

    // Checks generated bootstrap markup, application startup JSON, and repository selection through the Bootstrap.
    public sealed class BootstrapFilesBuilderTests {

        // methods
        [Fact]
        public void Load_IncludesOnlyStableHostResources() {
            // Generated applications carry the browser entry, worker, HTML and favicon.
            Assert.Equal(["/favicon.svg", "/index.html", "/index.js", "/sw.js"],
                BootstrapFilesBuilder.Load(GetBootstrapPath()).Keys.Order(StringComparer.Ordinal));
        }
        [Fact]
        public void RenderIndex_EscapesAttributesAndSubstitutesTokensInOnePass() {
            // Authored markup and token-like text survive as encoded attributes.
            var options = new AppMiddleware.Options {
                Description = "{basePath} \"<demo>\" &", ContentSecurityPolicy = "default-src 'self'; report-uri /csp?a=1&b=2"
            };
            var html = BootstrapFilesBuilder.RenderIndex(BootstrapFilesBuilder.Load(GetBootstrapPath())["/index.html"], options, "/app%20demo");

            Assert.Contains("name=\"description\" content=\"{basePath} &quot;&lt;demo&gt;&quot; &amp;\"", html);
            Assert.Contains("http-equiv=\"Content-Security-Policy\" content=\"default-src &#39;self&#39;; report-uri /csp?a=1&amp;b=2\"", html);
            Assert.Contains("src=\"/app%20demo/index.js\"", html);
            Assert.Contains("href=\"/app%20demo/favicon.svg\"", html);
            Assert.DoesNotContain("name=\"xshell:", html);
        }
        [Fact]
        public void BuildApplicationIndex_PreservesParameterNamesAndValues() {
            // Round-trip values and keys that previously required query-string escaping.
            var parameters = new Dictionary<string, string> {
                ["a"] = "123", ["ampersand"] = "x&y", ["equals"] = "x=y", ["plus"] = "x+y", ["space"] = "x y",
                ["percent"] = "50%", ["quote"] = "\"quoted\"", ["unicode"] = "España ✓", ["España ✓"] = "value",
                ["a&b"] = "value", ["injection"] = "value\" data-injected=\"true"
            };
            var options = new AppMiddleware.Options { Params = parameters };
            using var index = JsonDocument.Parse(BootstrapFilesBuilder.BuildApplicationIndex(options, "Development", options.Client));

            Assert.Equal(parameters, index.RootElement.GetProperty("params").Deserialize<Dictionary<string, string>>());
        }
        [Fact]
        public async Task BuildApplicationIndex_ContributedJsonRetainsItsTypesThroughFrameworkOverrides() {
            // Check that the browser reads the contributed values with their original JSON types.
            var config = new AppMiddleware.Options {
                Client = new() {
                    ["services.other.options.value"] = JsonSerializer.SerializeToElement("true"),
                    ["services.other.options.settings"] = JsonSerializer.SerializeToElement(new {
                        enabled = true, count = 100, categories = new object?[] { "documents", null }
                    })
                }
            };
            const string markup = "<img onload=\"example\"> &";
            var contributions = new Dictionary<string, JsonElement> {
                ["services.example.options"] = JsonSerializer.SerializeToElement(new {
                    truth = "true", number = "123", nullText = "null", json = "[1]", objectText = "{\"data\":1}",
                    empty = "", missing = (string?)null, flags = new object[] { true, 123, new { markup } }, mode = 123
                }),
                ["services.other.options.value"] = JsonSerializer.SerializeToElement(false)
            };
            var index = BootstrapFilesBuilder.BuildApplicationIndex(config, "Development", ClientConfiguration.Merge(config.Client, contributions));

            // Consume the generated JSON with the versioned Bootstrap's override logic.
            var directory = Directory.CreateTempSubdirectory("xshell-middleware-bootstrap-");
            try {
                File.Copy(Path.Combine(GetBootstrapPath(), "..", "xshell", "bootstrap", "index.js"), Path.Combine(directory.FullName, "bootstrap.js"));
                File.WriteAllBytes(Path.Combine(directory.FullName, "index.json"), index);
                var harness = Path.Combine(directory.FullName, "harness.mjs");
                File.WriteAllText(harness, """
                    import { readFileSync } from "node:fs";
                    import { runInNewContext } from "node:vm";

                    const load = name => readFileSync(new URL(name, import.meta.url), "utf8");
                    const { client } = JSON.parse(load("index.json"));
                    const source = load("bootstrap.js").replace(/^export /gm, "") +
                        '\nfillXShellOverrides({ xshell: { services: { example: {}, other: {} } } }, client).xshell.services;';
                    const services = runInNewContext(source, { client });
                    console.log(JSON.stringify(services));
                    """);
                var token = TestContext.Current.CancellationToken;
                using var process = NodeTestRuntime.Start(harness);
                var output = await process.StandardOutput.ReadToEndAsync(token);
                var error = await process.StandardError.ReadToEndAsync(token);
                await process.WaitForExitAsync(token);
                Assert.True(process.ExitCode == 0, error);
                using var result = JsonDocument.Parse(output);
                var options = result.RootElement.GetProperty("example").GetProperty("options");
                Assert.Equal("true", options.GetProperty("truth").GetString());
                Assert.Equal("123", options.GetProperty("number").GetString());
                Assert.Equal("null", options.GetProperty("nullText").GetString());
                Assert.Equal("[1]", options.GetProperty("json").GetString());
                Assert.Equal("{\"data\":1}", options.GetProperty("objectText").GetString());
                Assert.Equal("", options.GetProperty("empty").GetString());
                Assert.Equal(JsonValueKind.Null, options.GetProperty("missing").ValueKind);
                Assert.True(options.GetProperty("flags")[0].GetBoolean());
                Assert.Equal(123, options.GetProperty("flags")[1].GetInt32());
                Assert.Equal(markup, options.GetProperty("flags")[2].GetProperty("markup").GetString());
                Assert.Equal(123, options.GetProperty("mode").GetInt32());
                Assert.Equal("true", result.RootElement.GetProperty("other").GetProperty("options").GetProperty("value").GetString());
                var settings = result.RootElement.GetProperty("other").GetProperty("options").GetProperty("settings");
                Assert.True(settings.GetProperty("enabled").GetBoolean());
                Assert.Equal(100, settings.GetProperty("count").GetInt32());
                Assert.Equal("documents", settings.GetProperty("categories")[0].GetString());
                Assert.Equal(JsonValueKind.Null, settings.GetProperty("categories")[1].ValueKind);
            } finally {
                directory.Delete(recursive: true);
            }
        }
        [Fact]
        public async Task GeneratedIndex_ResolvesExactXShellVersion() {
            // Verify that the generated index resolves exact XShell version.
            using var result = await RunGeneratedIndexAsync("module:xshell:0.9.0", """{"0.9.0":{"dependencies":{},"baseUrl":"xshell/0.9.0.dev/","files":[{"path":"/index.json","size":null,"hash":null},{"path":"/bootstrap/index.js","size":null,"hash":null}]},"0.9.10":{"dependencies":{},"baseUrl":"xshell/0.9.10.dev/","files":[{"path":"/index.json","size":null,"hash":null},{"path":"/bootstrap/index.js","size":null,"hash":null}]}}""");
            Assert.True(result.RootElement.GetProperty("ok").GetBoolean());
            var xshell = result.RootElement.GetProperty("started").GetProperty("xshell");
            Assert.Equal("0.9.0", xshell.GetProperty("version").GetString());
            Assert.Equal("dev", xshell.GetProperty("hash").GetString());
            Assert.Equal(0, xshell.GetProperty("repositoryPosition").GetInt32());
            Assert.Contains("/first/xshell/0.9.0.dev/index.json", xshell.GetProperty("manifestUrl").GetString());
        }
        [Fact]
        public async Task GeneratedIndex_LatestUsesNumericStableVersionFromFirstSuitableRepository() {
            // Verify that the generated index latest uses numeric stable version from first suitable repository.
            using var result = await RunGeneratedIndexAsync("module:xshell:latest", """{"0.9.9":{"dependencies":{},"baseUrl":"xshell/0.9.9.dev/","files":[{"path":"/index.json","size":null,"hash":null},{"path":"/bootstrap/index.js","size":null,"hash":null}]},"0.9.10":{"dependencies":{},"baseUrl":"xshell/0.9.10.dev/","files":[{"path":"/index.json","size":null,"hash":null},{"path":"/bootstrap/index.js","size":null,"hash":null}]},"0.9.11-rc.1":{"dependencies":{},"baseUrl":"xshell/0.9.11-rc.1.dev/","files":[{"path":"/index.json","size":null,"hash":null},{"path":"/bootstrap/index.js","size":null,"hash":null}]},"bad":{"dependencies":{},"baseUrl":"xshell/bad.dev/","files":[{"path":"/index.json","size":null,"hash":null},{"path":"/bootstrap/index.js","size":null,"hash":null}]}}""",
                """{"9.0.0":{"dependencies":{},"baseUrl":"xshell/9.0.0.dev/","files":[{"path":"/index.json","size":null,"hash":null},{"path":"/bootstrap/index.js","size":null,"hash":null}]}}""");
            Assert.True(result.RootElement.GetProperty("ok").GetBoolean());
            var started = result.RootElement.GetProperty("started");
            var xshell = started.GetProperty("xshell");
            Assert.Equal("0.9.10", xshell.GetProperty("version").GetString());
            Assert.Equal("dev", xshell.GetProperty("hash").GetString());
            Assert.Equal(0, xshell.GetProperty("repositoryPosition").GetInt32());
            Assert.Empty(xshell.GetProperty("dependencies").EnumerateObject());
            var app = started.GetProperty("app");
            Assert.Equal(0, app.GetProperty("repositoryPosition").GetInt32());
            Assert.Equal("1.0.0", app.GetProperty("version").GetString());
            Assert.Equal("dev", app.GetProperty("hash").GetString());
            Assert.Equal("module:xshell:latest", app.GetProperty("dependencies").GetProperty("xshell").GetString());
            Assert.Contains("/first/app/1.0.0.dev/", app.GetProperty("manifestUrl").GetString());
            Assert.Equal(2, started.GetProperty("repositoryUrls").GetArrayLength());
        }
        [Fact]
        public async Task GeneratedIndex_FallsBackToNextRepository() {
            // Verify that the generated index falls back to next repository.
            using var result = await RunGeneratedIndexAsync("module:xshell:latest", """{"0.9.10-rc.1":{"dependencies":{},"baseUrl":"xshell/0.9.10-rc.1.dev/","files":[{"path":"/index.json","size":null,"hash":null},{"path":"/bootstrap/index.js","size":null,"hash":null}]}}""",
                """{"0.9.9":{"dependencies":{},"baseUrl":"xshell/0.9.9.dev/","files":[{"path":"/index.json","size":null,"hash":null},{"path":"/bootstrap/index.js","size":null,"hash":null}]}}""");
            Assert.True(result.RootElement.GetProperty("ok").GetBoolean());
            var xshell = result.RootElement.GetProperty("started").GetProperty("xshell");
            Assert.Equal("0.9.9", xshell.GetProperty("version").GetString());
            Assert.Equal(1, xshell.GetProperty("repositoryPosition").GetInt32());
            Assert.Contains("/second/xshell/0.9.9.dev/", xshell.GetProperty("manifestUrl").GetString());
        }
        [Fact]
        public async Task GeneratedIndex_RejectsUnsupportedVersionExpression() {
            // Verify that the generated index rejects unsupported version expression.
            using var result = await RunGeneratedIndexAsync("module:xshell:^0.9", """{"0.9.0":{"dependencies":{},"baseUrl":"xshell/0.9.0.dev/","files":[{"path":"/index.json","size":null,"hash":null},{"path":"/bootstrap/index.js","size":null,"hash":null}]}}""");
            Assert.False(result.RootElement.GetProperty("ok").GetBoolean());
            Assert.Contains("Invalid version requirement", result.RootElement.GetProperty("error").GetString());
        }
        [Theory]
        [InlineData(null, "Invalid generation baseUrl")]
        [InlineData("ftp://cdn.example.test/module/index.json", "Invalid generation baseUrl")]
        [InlineData("https://cdn.example.test/module/other.json", "Invalid generation baseUrl")]
        [InlineData("package/index.json?cache=1", "Invalid generation baseUrl")]
        [InlineData("package/index.json#section", "Invalid generation baseUrl")]
        [InlineData("http://[invalid", "Invalid generation baseUrl")]
        public async Task GeneratedIndex_RejectsMissingOrInvalidManifestUrl(string? url, string error) {
            // Verify that the generated index rejects missing or invalid manifest URL.
            var versions = url == null ? """{"0.9.0":{}}""" : "{\"0.9.0\":{\"baseUrl\":" + JsonSerializer.Serialize(url) + "}}";
            using var result = await RunGeneratedIndexAsync("module:xshell:0.9.0", versions);
            Assert.False(result.RootElement.GetProperty("ok").GetBoolean());
            Assert.Contains(error, result.RootElement.GetProperty("error").GetString());
        }
        [Fact]
        public async Task GeneratedIndex_DoesNotFallBackToObsoletePathProperty() {
            // Verify that the generated index does not fall back to obsolete path property.
            using var result = await RunGeneratedIndexAsync("module:xshell:0.9.0", """{"0.9.0":{"url":"legacy/index.json"}}""");

            Assert.False(result.RootElement.GetProperty("ok").GetBoolean());
            Assert.Contains("Incompatible legacy repository index", result.RootElement.GetProperty("error").GetString());
        }
        [Theory]
        [InlineData("""{"0.9.0":{"dependencies":{},"baseUrl":"xshell/0.9.0.bad/","files":[{"path":"/index.json","size":null,"hash":null},{"path":"/bootstrap/index.js","size":null,"hash":null}]}}""", "Invalid generation directory")]
        [InlineData("""{"0.9.0":{"dependencies":[],"baseUrl":"xshell/0.9.0.dev/","files":[{"path":"/index.json","size":null,"hash":null},{"path":"/bootstrap/index.js","size":null,"hash":null}]}}""", "Invalid dependencies")]
        public async Task GeneratedIndex_RejectsMalformedVersionEntries(string versions, string message) {
            // Verify that the generated index rejects malformed version entries.
            using var result = await RunGeneratedIndexAsync("module:xshell:0.9.0", versions);
            Assert.False(result.RootElement.GetProperty("ok").GetBoolean());
            Assert.Contains(message, result.RootElement.GetProperty("error").GetString());
        }
        [Theory]
        [InlineData("xshell/0.9.0.dev/", "https://example.test/first/xshell/0.9.0.dev/index.json")]
        [InlineData("https://cdn.example.test/xshell/0.9.0.dev/", "https://cdn.example.test/xshell/0.9.0.dev/index.json")]
        [InlineData("http://cdn.example.test/xshell/0.9.0.dev/", "http://cdn.example.test/xshell/0.9.0.dev/index.json")]
        [InlineData("/assets/0.9.0.dev/", "https://example.test/assets/0.9.0.dev/index.json")]
        public async Task GeneratedIndex_ResolvesManifestUrlsFromTheRepository(string url, string expected) {
            // Verify that the generated index resolves manifest URLs from the repository.
            var versions = JsonSerializer.Serialize(new Dictionary<string, object> { ["0.9.0"] = new { baseUrl = url, dependencies = new { }, files = new[] { new { path = "/index.json", size = (long?)null, hash = (string?)null }, new { path = "/bootstrap/index.js", size = (long?)null, hash = (string?)null } } } });
            using var result = await RunGeneratedIndexAsync("module:xshell:0.9.0", versions);
            Assert.True(result.RootElement.GetProperty("ok").GetBoolean());
            Assert.Equal(expected, result.RootElement.GetProperty("started").GetProperty("xshell").GetProperty("manifestUrl").GetString());
        }
        [Fact]
        public async Task ProductionIndexes_ResolveAndLoadSelectedManifestsInActiveBootstrap() {
            // Verify that production indexes resolve and load selected manifests in active bootstrap.
            var directory = Directory.CreateTempSubdirectory("xshell-index-test-");
            try {
                // publish real packages with stable, prerelease and build-metadata versions
                var token = TestContext.Current.CancellationToken;
                var repository = Path.Combine(directory.FullName, "repository");
                var builder = new PackageBuilder();
                var packages = new List<BuiltPackage>();
                foreach (var (id, version) in new[] { ("app", "1.2.0"), ("app", "1.10.0"), ("app", "2.0.0-beta.1"), ("app", "3.0.0+build.1"), ("xshell", "0.9.0") }) {
                    var source = Path.Combine(directory.FullName, $"source-{id}-{version}", id);
                    Directory.CreateDirectory(source);
                    var descriptor = Path.Combine(source, "index.json");
                    var manifest = id == "xshell"
                        ? $$"""{ "id": "xshell", "version": "{{version}}", "package": { "publish": ["/bootstrap/index.js"] }  }"""
                        : $$"""{ "id": "app", "version": "{{version}}", "dependencies": { "xshell": "module:xshell:0.9.0" } }""";
                    if (id == "xshell") {
                        Directory.CreateDirectory(Path.Combine(source, "bootstrap"));
                        File.Copy(Path.Combine(GetBootstrapPath(), "..", "xshell", "bootstrap", "index.js"), Path.Combine(source, "bootstrap", "index.js"));
                    }
                    File.WriteAllText(descriptor, manifest);
                    var module = await builder.ReadSourceAsync(descriptor, token);
                    packages.Add(await builder.BuildAsync(module, Path.Combine(directory.FullName, $"stage-{id}-{version}"), token));
                }
                await new RepositoryPublisher().PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>(packages), token);
                Assert.Equal(Path.Combine(repository, "index.json"), Assert.Single(Directory.GetFiles(repository, "index.json", SearchOption.TopDirectoryOnly)));
                var appHash = packages.Single(package => package.Id == "app" && package.Version == "1.10.0").Hash;
                var frameworkHash = packages.Single(package => package.Id == "xshell").Hash;

                // serve actual repository documents through the bootstrap harness
                var routes = Directory.EnumerateFiles(repository, "*", SearchOption.AllDirectories)
                    .Where(path => Path.GetExtension(path) is ".json" or ".js")
                    .ToDictionary(path => "/repo/" + Path.GetRelativePath(repository, path).Replace('\\', '/'), File.ReadAllText);
                File.Copy(Path.Combine(GetBootstrapPath(), "index.js"), Path.Combine(directory.FullName, "bootstrap.js"));
                var options = new AppMiddleware.Options { Module = "module:app:latest", Repositories = ["/repo/index.json"] };
                routes["/index.json"] = System.Text.Encoding.UTF8.GetString(BootstrapFilesBuilder.BuildApplicationIndex(options, "Production", options.Client));
                File.WriteAllText(Path.Combine(directory.FullName, "routes.json"), JsonSerializer.Serialize(routes));
                var harness = Path.Combine(directory.FullName, "harness.mjs");
                File.WriteAllText(harness, """
                    import { createHash } from "node:crypto";
                    import { readFileSync } from "node:fs";
                    import { runInNewContext } from "node:vm";

                    const load = name => readFileSync(new URL(name, import.meta.url), "utf8");
                    const routes = JSON.parse(load("routes.json"));
                    const bootstrap = load("bootstrap.js").replace("import.meta.url", "bootstrapUrl")
                        .replace("await import(url)", "await importBootstrap(url.split('#')[0])");
                    let started;
                    const globals = {
                        URL, performance, crypto, btoa, TextDecoder, location: { href: "https://example.test/deep/route" }, console: { log() {}, warn() {} },
                        bootstrapUrl: "https://example.test/index.js",
                        document: { addEventListener() {}, querySelector() { return null; } },
                        async fetch(url, { integrity } = {}) {
                            const body = routes[new URL(url).pathname];
                            if (body === undefined) throw new Error("Unexpected request: " + url);
                            if (!["/index.json", "/repo/index.json"].includes(new URL(url).pathname) && integrity !== "sha256-" + createHash("sha256").update(body).digest("base64")) {
                                throw new Error("Unexpected manifest integrity: " + url);
                            }
                            return { ok: true, json: async () => JSON.parse(body), arrayBuffer: async () => Buffer.from(body) };
                        },
                        async importBootstrap(url) {
                            // Run the packaged framework's manifest-loading phase without Profile or worker infrastructure.
                            if (!url.endsWith("/bootstrap/index.js")) throw new Error("Unexpected Bootstrap URL: " + url);
                            const framework = routes[new URL(url).pathname].replace(/^export /gm, "")
                                .replace("await initializeProfile(appBasePath)", "profileFixture");
                            const end = framework.indexOf("// Normalize module index URLs before merging");
                            if (end < 0) throw new Error("Missing framework manifest-loading boundary");
                            const source = framework.slice(0, end) + "return order; } catch (error) { throw error; } } ({ start, bootstrapVersion });";
                            const entry = runInNewContext(source, {...globals, localStorage: {}, profileFixture: { profile: { id: "default" } }});
                            return { ...entry, async start(context) { started = await entry.start(context); } };
                        }
                    };
                    await runInNewContext(bootstrap, {
                        ...globals, document: { ...globals.document, createElement() { return { append() {}, relList: { supports: () => true }, remove() {} }; },
                            head: { append(link) { link.onload(); } },
                            body: { replaceChildren() {} } },
                        console: { ...globals.console, error(label, error) { throw error; } }
                    });
                    console.log(JSON.stringify(Object.fromEntries(started.map(module => [module.name, { ...module, manifestHash: module.files.get("/index.json").hash }]))));
                    """);
                using var process = NodeTestRuntime.Start(harness);
                var output = await process.StandardOutput.ReadToEndAsync(token);
                var error = await process.StandardError.ReadToEndAsync(token);
                await process.WaitForExitAsync(token);

                Assert.True(process.ExitCode == 0, error);
                using var result = JsonDocument.Parse(output);
                var app = result.RootElement.GetProperty("app");
                Assert.Equal("1.10.0", app.GetProperty("version").GetString());
                Assert.Equal(appHash, app.GetProperty("hash").GetString());
                Assert.Equal(packages.Single(package => package.Id == "app" && package.Version == "1.10.0").ModuleIndexFile.Hash,
                    app.GetProperty("manifestHash").GetString());
                Assert.Equal($"https://example.test/repo/app/1.10.0.{appHash}/index.json", app.GetProperty("manifestUrl").GetString());
                Assert.Equal($"https://example.test/repo/app/1.10.0.{appHash}/module.zip", app.GetProperty("assetsUrl").GetString());
                Assert.Equal(frameworkHash, result.RootElement.GetProperty("xshell").GetProperty("hash").GetString());
            } finally {
                directory.Delete(recursive: true);
            }
        }

        // methods private
        private static async Task<JsonDocument> RunGeneratedIndexAsync(string xshellReference, string firstVersions, string? secondVersions = null) {
            // Execute the generated bootstrap against the fixture repositories and capture its result.
            var directory = Path.Combine(Path.GetTempPath(), "DProjects.XShell.Test", Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(directory);
            try {
                // Give each repository a complete catalog and derive manifest routes from its entries.
                File.Copy(Path.Combine(GetBootstrapPath(), "index.js"), Path.Combine(directory, "bootstrap.js"));
                var indexes = new Dictionary<string, object> {
                    ["/first/index.json"] = new { modules = new Dictionary<string, object> {
                        ["app"] = new { versions = new Dictionary<string, object> {
                            ["1.0.0"] = new { baseUrl = "app/1.0.0.dev/", files = new[] { new { path = "/index.json", size = (long?)null, hash = (string?)null } },
                                dependencies = new Dictionary<string, string> { ["xshell"] = xshellReference } }
                        } },
                        ["xshell"] = new { versions = JsonSerializer.Deserialize<JsonElement>(firstVersions) }
                    } }
                };
                if (secondVersions != null) {
                    indexes["/second/index.json"] = new { modules = new { xshell = new { versions = JsonSerializer.Deserialize<JsonElement>(secondVersions) } } };
                }
                var options = new AppMiddleware.Options { Module = "module:app:1.0.0", Repositories = indexes.Keys.ToArray() };
                File.WriteAllBytes(Path.Combine(directory, "index.json"), BootstrapFilesBuilder.BuildApplicationIndex(options, "Development", options.Client));
                File.WriteAllText(Path.Combine(directory, "input.json"), JsonSerializer.Serialize(new { indexes }));
                File.WriteAllText(Path.Combine(directory, "harness.mjs"), """
                    import { readFileSync } from 'node:fs';
                    import { runInNewContext } from 'node:vm';

                    const load = name => readFileSync(new URL(name, import.meta.url), 'utf8');
                    const { indexes } = JSON.parse(load('input.json'));
                    const origin = 'https://example.test/';
                    const index = JSON.parse(load('index.json'));
                    const repositoryUrls = index.repositories;
                    const bootstrap = load('bootstrap.js').replace("import.meta.url", "bootstrapUrl")
                        .replace("await import(url)", "await importBootstrap(url.split('#')[0])");
                    try {
                        let modules;
                        await runInNewContext(bootstrap, {
                            URL, performance, console: { log() {}, warn() {}, error(label, error) { throw error; } },
                            bootstrapUrl: origin + "index.js",
                            document: { addEventListener() {}, querySelector() { return null; } },
                            async fetch(url) {
                                const path = new URL(url).pathname;
                                const resource = path === "/index.json" ? index : indexes[path];
                                return { ok: resource !== undefined, json: async () => resource };
                            },
                            async importBootstrap(url) {
                                return { bootstrapVersion: 6, start({ graph }) {
                                    if (url !== new URL("bootstrap/index.js", graph.framework.baseUrl).href) throw new Error("Unexpected Bootstrap URL: " + url);
                                    modules = graph.order;
                                } };
                            }
                        });
                        const started = Object.fromEntries(modules.map(module => [module.name, module]));
                        console.log(JSON.stringify({ ok: true, started: { ...started, repositoryUrls } }));
                    } catch (error) {
                        console.log(JSON.stringify({ ok: false, error: String(error) }));
                    }
                    """);
                using var process = NodeTestRuntime.Start(Path.Combine(directory, "harness.mjs"));
                var output = await process.StandardOutput.ReadToEndAsync(TestContext.Current.CancellationToken);
                var error = await process.StandardError.ReadToEndAsync(TestContext.Current.CancellationToken);
                await process.WaitForExitAsync(TestContext.Current.CancellationToken);
                Assert.True(process.ExitCode == 0, error);
                Assert.True(!string.IsNullOrWhiteSpace(output), error);
                return JsonDocument.Parse(output);
            } finally {
                if (Directory.Exists(directory)) Directory.Delete(directory, true);
            }
        }
        private static string GetBootstrapPath() {
            // Locate the source bootstrap resources from the project directory metadata.
            var projectDirectory = typeof(XShellExtensions).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>()
                .Single(attribute => attribute.Key == "ProjectDirectory").Value!;
            return Path.Combine(projectDirectory, "Resources", "DProjects.XShell", "bootstrap");
        }
    }
}
