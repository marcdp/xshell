using DProjects.XShell.Middlewares;
using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using DProjects.XShell.Services;
using DProjects.XShell.Services.Packaging;

namespace DProjects.XShell.Test {

    // Checks generated startup scripts and repository selection through Bootstrap.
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
            var html = BootstrapFilesBuilder.RenderIndex(BootstrapFilesBuilder.Load(GetBootstrapPath())["/index.html"],
                options.Description, options.ContentSecurityPolicy, "/app%20demo");

            Assert.Contains("name=\"description\" content=\"{basePath} &quot;&lt;demo&gt;&quot; &amp;\"", html);
            Assert.Contains("http-equiv=\"Content-Security-Policy\" content=\"default-src &#39;self&#39;; report-uri /csp?a=1&amp;b=2\"", html);
            Assert.Contains("src=\"/app%20demo/index.js\"", html);
            Assert.Contains("href=\"/app%20demo/favicon.svg\"", html);
            Assert.DoesNotContain("name=\"xshell:", html);
        }
        [Fact]
        public void RenderBootstrap_PreservesParameterNamesAndValues() {
            // Round-trip names and values through the embedded JSON string.
            var parameters = new Dictionary<string, string> {
                ["a"] = "123", ["ampersand"] = "x&y", ["equals"] = "x=y", ["plus"] = "x+y", ["space"] = "x y",
                ["percent"] = "50%", ["quote"] = "\"quoted\"", ["unicode"] = "España ✓", ["España ✓"] = "value",
                ["a&b"] = "value", ["quoted markup"] = "value\" data-injected=\"true</script>",
                ["__proto__"] = "data", ["escaped"] = "\\path\n\r\u2028\u2029 /* xshell-application */ \"{}\""
            };
            var options = new AppMiddleware.Options { Params = parameters };
            using var index = ReadEmbeddedConfiguration(RenderBootstrap(options, "Development", new()));

            Assert.Equal(parameters, index.RootElement.GetProperty("params").Deserialize<Dictionary<string, string>>());
        }
        [Fact]
        public async Task RenderBootstrap_ContributedJsonRetainsItsTypesThroughFrameworkComposition() {
            // Check that the browser reads the contributed values with their original JSON types.
            var config = new AppMiddleware.Options {
                XShell = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>("""
                    {"services":{"other":{"options":{"value":"true","settings":{"enabled":true,"count":100,"categories":["documents",null]}}}}}
                    """)!
            };
            const string markup = "<img onload=\"example\"> &";
            var contributions = new Dictionary<string, JsonElement> {
                ["services"] = JsonSerializer.SerializeToElement(new {
                    example = new { options = new {
                        truth = "true", number = "123", nullText = "null", json = "[1]", objectText = "{\"data\":1}",
                        empty = "", missing = (string?)null, flags = new object[] { true, 123, new { markup } }, mode = 123
                    } },
                    other = new { options = new { value = false } }
                })
            };
            var script = RenderBootstrap(config, "Development", XShellConfigurationContributions.Compose(config.XShell, contributions));

            // Read the embedded JSON in JavaScript and pass it to the framework's composition logic.
            var directory = Directory.CreateTempSubdirectory("xshell-middleware-bootstrap-");
            try {
                File.Copy(Path.Combine(GetBootstrapPath(), "..", "xshell", "bootstrap", "index.js"), Path.Combine(directory.FullName, "bootstrap.js"));
                File.WriteAllText(Path.Combine(directory.FullName, "index.js"), script);
                var harness = Path.Combine(directory.FullName, "harness.mjs");
                File.WriteAllText(harness, """
                    import { readFileSync } from "node:fs";
                    import { runInNewContext } from "node:vm";

                    const load = name => readFileSync(new URL(name, import.meta.url), "utf8");
                    const binding = load("index.js").match(/^const applicationJson = .*;$/m)[0];
                    const { xshell } = runInNewContext(binding + "\nJSON.parse(applicationJson);");
                    const source = load("bootstrap.js").replace(/^export /gm, "") +
                        '\nmergeConfiguration({}, xshell).services;';
                    const services = runInNewContext(source, { xshell });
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
            Assert.Contains("/first/xshell/0.9.0.dev/", xshell.GetProperty("baseUrl").GetString());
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
            Assert.Contains("/first/app/1.0.0.dev/", app.GetProperty("baseUrl").GetString());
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
            Assert.Contains("/second/xshell/0.9.9.dev/", xshell.GetProperty("baseUrl").GetString());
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
        public async Task GeneratedIndex_RejectsMissingOrInvalidGenerationBaseUrl(string? url, string error) {
            // Verify that the generated index rejects a missing or invalid generation directory URL.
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
        [InlineData("xshell/0.9.0.dev/", "https://example.test/first/xshell/0.9.0.dev/")]
        [InlineData("https://cdn.example.test/xshell/0.9.0.dev/", "https://cdn.example.test/xshell/0.9.0.dev/")]
        [InlineData("http://cdn.example.test/xshell/0.9.0.dev/", "http://cdn.example.test/xshell/0.9.0.dev/")]
        [InlineData("/assets/0.9.0.dev/", "https://example.test/assets/0.9.0.dev/")]
        public async Task GeneratedIndex_ResolvesGenerationBaseUrlsFromTheRepository(string url, string expected) {
            // Verify that the host resolves physical generation directories against the repository index.
            var versions = JsonSerializer.Serialize(new Dictionary<string, object> { ["0.9.0"] = new { baseUrl = url, dependencies = new { }, files = new[] { new { path = "/index.json", size = (long?)null, hash = (string?)null }, new { path = "/bootstrap/index.js", size = (long?)null, hash = (string?)null } } } });
            using var result = await RunGeneratedIndexAsync("module:xshell:0.9.0", versions);
            Assert.True(result.RootElement.GetProperty("ok").GetBoolean());
            Assert.Equal(expected, result.RootElement.GetProperty("started").GetProperty("xshell").GetProperty("baseUrl").GetString());
        }
        [Fact]
        public async Task ProductionRepositories_ResolveAndLoadSelectedModuleIndexesInActiveBootstrap() {
            // Verify that the Bootstraps select and load the Production module indexes.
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
                    var moduleIndex = id == "xshell"
                        ? $$"""{ "type": "module", "id": "xshell", "version": "{{version}}", "package": { "publish": ["/bootstrap/index.js"] }  }"""
                        : $$"""{ "type": "module", "id": "app", "version": "{{version}}", "dependencies": { "xshell": "module:xshell:0.9.0" } }""";
                    if (id == "xshell") {
                        Directory.CreateDirectory(Path.Combine(source, "bootstrap"));
                        File.Copy(Path.Combine(GetBootstrapPath(), "..", "xshell", "bootstrap", "index.js"), Path.Combine(source, "bootstrap", "index.js"));
                    }
                    File.WriteAllText(descriptor, moduleIndex);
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
                var options = new AppMiddleware.Options { Root = "module:app:latest", Repositories = ["/repo/index.json"] };
                File.WriteAllText(Path.Combine(directory.FullName, "bootstrap.js"), RenderBootstrap(options, "Production", new()));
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
                            if (new URL(url).pathname !== "/repo/index.json" && integrity !== "sha256-" + createHash("sha256").update(body).digest("base64")) {
                                throw new Error("Unexpected module index integrity: " + url);
                            }
                            return { ok: true, json: async () => JSON.parse(body), arrayBuffer: async () => Buffer.from(body) };
                        },
                        async importBootstrap(url) {
                            // Run the packaged framework's module index loading phase without Profile or worker infrastructure.
                            if (!url.endsWith("/bootstrap/index.js")) throw new Error("Unexpected Bootstrap URL: " + url);
                            const framework = routes[new URL(url).pathname].replace(/^export /gm, "")
                                .replace("await initializeProfile(appBasePath)", "profileFixture");
                            const end = framework.indexOf("// Normalize module index URLs before merging");
                            if (end < 0) throw new Error("Missing framework module index loading boundary");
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
                    console.log(JSON.stringify(Object.fromEntries(started.map(module => [module.name, {
                        ...module, indexHash: module.files.get("/index.json").hash, zipHash: module.files.get("/module.zip").hash
                    }]))));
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
                var package = packages.Single(package => package.Id == "app" && package.Version == "1.10.0");
                Assert.Equal(package.ModuleIndexFile.Hash, app.GetProperty("indexHash").GetString());
                Assert.Equal($"https://example.test/repo/app/1.10.0.{appHash}/index.json", app.GetProperty("indexUrl").GetString());
                Assert.Equal(package.ZipFile.Hash, app.GetProperty("zipHash").GetString());
                Assert.Equal(frameworkHash, result.RootElement.GetProperty("xshell").GetProperty("hash").GetString());
            } finally {
                directory.Delete(recursive: true);
            }
        }
        [Fact]
        public void GeneratedScripts_ShareRepositoriesAndOnlyBootstrapCarriesOtherSettings() {
            // Compare generated scripts across deployment changes with and without a repository change.
            var templates = BootstrapFilesBuilder.Load(GetBootstrapPath());
            var repos = new[] { "./repo/index.json", "https://cdn.example.test/repo/index.json" };
            var first = new BootstrapFilesBuilder.ApplicationConfiguration("module:shop:latest", "Production", repos, new(), new());
            var second = new BootstrapFilesBuilder.ApplicationConfiguration("module:orders:1.0.0", "Development", repos,
                new() { ["tenant"] = "acme" }, new() { ["testOption"] = "changed" });
            var third = second with { Repositories = ["/other/index.json"] };
            var bootstrap = BootstrapFilesBuilder.RenderBootstrap(templates["/index.js"], first);
            var changed = BootstrapFilesBuilder.RenderBootstrap(templates["/index.js"], second);
            var relocated = BootstrapFilesBuilder.RenderBootstrap(templates["/index.js"], third);
            var worker = BootstrapFilesBuilder.RenderWorker(templates["/sw.js"], first);
            var changedWorker = BootstrapFilesBuilder.RenderWorker(templates["/sw.js"], second);
            var relocatedWorker = BootstrapFilesBuilder.RenderWorker(templates["/sw.js"], third);
            Assert.NotEqual(bootstrap, changed);
            Assert.Equal(worker, changedWorker);
            Assert.NotEqual(worker, relocatedWorker);
            Assert.DoesNotContain("module:orders", changedWorker);
            Assert.DoesNotContain("acme", changedWorker);
            Assert.DoesNotContain("testOption", changedWorker);

            // Read both projections to check that the repository order and values agree.
            foreach (var (script, delegateScript, expected) in new[] { (changed, changedWorker, repos), (relocated, relocatedWorker, third.Repositories) }) {
                using var config = ReadEmbeddedConfiguration(script);
                Assert.Equal(expected, config.RootElement.GetProperty("repositories").Deserialize<string[]>());
                const string binding = "const repositories = ";
                var line = Assert.Single(delegateScript.Split('\n').Select(value => value.Trim()), value => value.StartsWith(binding, StringComparison.Ordinal));
                Assert.Equal(expected, JsonSerializer.Deserialize<string[]>(line[binding.Length..^1]));
            }
        }
        internal static string[] ReadRepositoryReferences(string outcome) {
            // Share the same valid and invalid catalog locations with the browser and worker tests.
            using var fixture = JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "repository-references.json")));
            return fixture.RootElement.GetProperty(outcome).Deserialize<string[]>()!;
        }
        internal static JsonDocument ReadEmbeddedConfiguration(string script) {
            // Extract the generated JavaScript string literal and parse its JSON payload.
            const string binding = "const applicationJson = ";
            var line = Assert.Single(script.Split('\n').Select(value => value.Trim()), value => value.StartsWith(binding, StringComparison.Ordinal));
            return JsonDocument.Parse(JsonSerializer.Deserialize<string>(line[binding.Length..^1])!);
        }

        // methods private
        private static string RenderBootstrap(AppMiddleware.Options options, string environment, JsonObject xshell) {
            // Apply the server renderer to the same template used by the application mount.
            return BootstrapFilesBuilder.RenderBootstrap(File.ReadAllText(Path.Combine(GetBootstrapPath(), "index.js")),
                new BootstrapFilesBuilder.ApplicationConfiguration(options.Root, environment, options.Repositories, options.Params, xshell));
        }
        private static async Task<JsonDocument> RunGeneratedIndexAsync(string xshellReference, string firstVersions, string? secondVersions = null) {
            // Execute the generated bootstrap against the fixture repositories and capture its result.
            var directory = Path.Combine(Path.GetTempPath(), "DProjects.XShell.Test", Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(directory);
            try {
                // Give each repository a complete catalog for the host's generation selection.
                var indexes = new Dictionary<string, object> {
                    ["/first/index.json"] = new { type = "repository", modules = new Dictionary<string, object> {
                        ["app"] = new { versions = new Dictionary<string, object> {
                            ["1.0.0"] = new { baseUrl = "app/1.0.0.dev/", files = new[] { new { path = "/index.json", size = (long?)null, hash = (string?)null } },
                                dependencies = new Dictionary<string, string> { ["xshell"] = xshellReference } }
                        } },
                        ["xshell"] = new { versions = JsonSerializer.Deserialize<JsonElement>(firstVersions) }
                    } }
                };
                if (secondVersions != null) {
                    indexes["/second/index.json"] = new { type = "repository", modules = new { xshell = new { versions = JsonSerializer.Deserialize<JsonElement>(secondVersions) } } };
                }
                var options = new AppMiddleware.Options { Root = "module:app:1.0.0", Repositories = indexes.Keys.ToArray() };
                File.WriteAllText(Path.Combine(directory, "bootstrap.js"), RenderBootstrap(options, "Development", new()));
                File.WriteAllText(Path.Combine(directory, "input.json"), JsonSerializer.Serialize(new { indexes }));
                File.WriteAllText(Path.Combine(directory, "harness.mjs"), """
                    import { readFileSync } from 'node:fs';
                    import { runInNewContext } from 'node:vm';

                    const load = name => readFileSync(new URL(name, import.meta.url), 'utf8');
                    const { indexes } = JSON.parse(load('input.json'));
                    const origin = 'https://example.test/';
                    const repositoryUrls = Object.keys(indexes).map(path => new URL(path, origin).href);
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
                                if (path === "/index.json") throw new Error("Unexpected application request: " + url);
                                const resource = indexes[path];
                                return { ok: resource !== undefined, json: async () => resource };
                            },
                            async importBootstrap(url) {
                                return { bootstrapVersion: 10, start({ rootOrder }) {
                                    if (url !== new URL("bootstrap/index.js", rootOrder[0].baseUrl).href) throw new Error("Unexpected Bootstrap URL: " + url);
                                    modules = rootOrder;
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
