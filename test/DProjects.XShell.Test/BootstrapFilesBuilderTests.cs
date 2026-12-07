using DProjects.XShell.Middlewares;
using System.Net;
using System.Reflection;
using System.Text.Json;
using System.Text.RegularExpressions;
using DProjects.XShell.Services;

namespace DProjects.XShell.Test {

    public sealed class BootstrapFilesBuilderTests {

        // methods
        [Fact]
        public void Build_ReplacesTemplateTokensInOnePass() {
            // Authored markup and token-like text must survive as encoded data.
            var index = BuildIndex(new XShellWebMiddleware.Options {
                Description = "{module} \"<demo>\" &", Module = "module:x-demo:0.9.0",
                Repositories = ["/first/index.json", "/second/index.json"],
                Client = new() { ["example.value"] = JsonSerializer.SerializeToElement("{environment}") }
            }, "/app");

            Assert.Contains("name=\"description\" content=\"{module} &quot;&lt;demo&gt;&quot; &amp;\"", index);
            Assert.Equal(["\"{environment}\""], GetOverrideValues(index, "example.value"));
            Assert.All(new[] { "{description}", "{basePath}", "{params}", "{repositories}", "{contentSecurityPolicy}", "{client}", "{config." },
                token => Assert.DoesNotContain(token, index));
            Assert.Equal(["{module}", "{environment}"], Regex.Matches(index, @"\{[a-zA-Z]+\}").Select(match => match.Value));
            Assert.Equal(["/first/index.json", "/second/index.json"], Regex.Matches(index, "name=\"xshell:app.repository\" content=\"([^\"]+)\"")
                .Select(match => match.Groups[1].Value));
        }

        [Fact]
        public void Build_AppParams_RoundTripsSpecialCharactersWithoutInjectingMarkup() {
            var parameters = new Dictionary<string, string> {
                ["a"] = "123",
                ["ampersand"] = "x&y",
                ["equals"] = "x=y",
                ["plus"] = "x+y",
                ["space"] = "x y",
                ["percent"] = "50%",
                ["quote"] = "\"quoted\"",
                ["unicode"] = "España ✓",
                ["España ✓"] = "value",
                ["a&b"] = "value",
                ["injection"] = "value\" data-injected=\"true"
            };

            var index = BuildIndex(parameters);
            var appParamsTag = GetAppParamsTag(index);
            var serializedParams = WebUtility.HtmlDecode(GetContentAttribute(appParamsTag));

            Assert.Equal(parameters, ParseUrlSearchParams(serializedParams));
            Assert.Contains("&amp;", appParamsTag);
            Assert.Equal(4, appParamsTag.Count(character => character == '\"'));
            Assert.DoesNotContain("data-injected=\"true\"", appParamsTag);
        }
        [Fact]
        public void Build_AppParams_EmptyParamsProducesEmptyContentAttribute() {
            var index = BuildIndex([]);

            Assert.Equal("", GetContentAttribute(GetAppParamsTag(index)));
        }
        [Fact]
        public void Build_EmitsOnlyExplicitTempOverride() {
            var generated = BuildIndex(new XShellWebMiddleware.Options());
            var explicitValue = BuildIndex(new XShellWebMiddleware.Options {
                Client = new Dictionary<string, JsonElement> { ["services.temp.options.url"] = JsonSerializer.SerializeToElement("/explicit-temp") }
            });

            Assert.Empty(GetOverrideValues(generated, "services.temp.options.url"));
            Assert.Equal([JsonSerializer.Serialize("/explicit-temp")], GetOverrideValues(explicitValue, "services.temp.options.url"));
        }
        [Fact]
        public void Build_EmitsMultipleOverridesWithHtmlEncodedPathsAndValues() {
            var label = JsonSerializer.SerializeToElement("España & <commands> \"quoted\"", new JsonSerializerOptions {
                Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping
            });
            var index = BuildIndex(new XShellWebMiddleware.Options {
                Client = new Dictionary<string, JsonElement> {
                    ["services.navigation.options.mode"] = JsonSerializer.SerializeToElement("hash"),
                    ["services.commands.options.label\""] = label
                }
            });

            Assert.Equal(["\"hash\""], GetOverrideValues(index, "services.navigation.options.mode"));
            Assert.Equal([label.GetRawText()], GetOverrideValues(index, "services.commands.options.label\""));
            Assert.Contains("&amp;", index);
            Assert.Contains("&lt;commands&gt;", index);
            Assert.Contains("&quot;", index);
            Assert.DoesNotContain("name=\"xshell:services.commands.options.label\"\"", index);
        }
        [Fact]
        public async Task Build_ContributedJsonRetainsItsTypesThroughTheBrowserParser() {
            var config = new XShellWebMiddleware.Options {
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
            var files = BootstrapFilesBuilder.Load(GetBootstrapPath());
            var html = BootstrapFilesBuilder.RenderIndex(files["/index.html"], config, "", "Development", XShellWebMiddleware.MergeClient(config.Client, contributions));
            Assert.DoesNotContain(markup, html);
            Assert.Contains("&quot;", html);
            Assert.Equal(["\"true\""], GetOverrideValues(html, "services.other.options.value"));

            // Read the generated metadata as a browser would and execute the real bootstrap parser.
            var elements = Regex.Matches(html, "<meta name=\"(?<name>xshell:[^\"]*)\" content=\"(?<content>[^\"]*)\">")
                .Select(match => new { name = WebUtility.HtmlDecode(match.Groups["name"].Value), content = WebUtility.HtmlDecode(match.Groups["content"].Value) });
            var directory = Directory.CreateTempSubdirectory("xshell-middleware-bootstrap-");
            try {
                File.WriteAllText(Path.Combine(directory.FullName, "bootstrap.js"), files["/index.js"]);
                File.WriteAllText(Path.Combine(directory.FullName, "metadata.json"), JsonSerializer.Serialize(elements));
                var harness = Path.Combine(directory.FullName, "harness.mjs");
                File.WriteAllText(harness, """
                    import { readFileSync } from "node:fs";
                    import { runInNewContext } from "node:vm";

                    const load = name => readFileSync(new URL(name, import.meta.url), "utf8");
                    const metadata = JSON.parse(load("metadata.json"));
                    const source = load("bootstrap.js").replace(/^import .+;\r?\n/m, "").replace(/\/\/ main\s+main\(\);\s*$/,
                        'fillXShellOverrides({ xshell: { services: { example: {}, other: {} } } }).xshell.services;');
                    const services = runInNewContext(source, {
                        URL, performance,
                        document: {
                            querySelector: () => null,
                            querySelectorAll: selector => selector === 'meta[name^="xshell:"]' ? metadata : []
                        }
                    });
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
        public void Build_PreservesReservedBootstrapMetadataAlongsideLegitimateOverrides() {
            var index = BuildIndex(new XShellWebMiddleware.Options {
                Module = "module:app:1.0.0",
                Client = new Dictionary<string, JsonElement> { ["services.navigation.options.mode"] = JsonSerializer.SerializeToElement("hash") }
            }, "/app");

            Assert.Contains("name=\"xshell:app.module\" content=\"module:app:1.0.0\"", index);
            Assert.Contains("name=\"xshell:app.basePath\" content=\"/app\"", index);
            Assert.Equal(["\"hash\""], GetOverrideValues(index, "services.navigation.options.mode"));
        }
        [Fact]
        public async Task GeneratedIndex_ResolvesExactXShellVersion() {
            using var result = await RunGeneratedIndexAsync("module:xshell:0.9.0", """{"0.9.0":{"url":"published-old/manifest.json"},"0.9.10":{"url":"published-new/manifest.json"}}""");
            Assert.True(result.RootElement.GetProperty("ok").GetBoolean());
            var xshell = result.RootElement.GetProperty("started").GetProperty("xshell");
            Assert.Equal("0.9.0", xshell.GetProperty("version").GetString());
            Assert.False(xshell.TryGetProperty("hash", out _));
            Assert.Equal(0, xshell.GetProperty("repositoryPosition").GetInt32());
            Assert.Contains("/first/xshell/published-old/", xshell.GetProperty("baseUrl").GetString());
            Assert.Contains("/first/xshell/published-old/manifest.json", xshell.GetProperty("manifestUrl").GetString());
        }
        [Fact]
        public async Task GeneratedIndex_LatestUsesNumericStableVersionFromFirstSuitableRepository() {
            using var result = await RunGeneratedIndexAsync("module:xshell:latest", """{"0.9.9":{"url":"nine/manifest.json"},"0.9.10":{"url":"ten/manifest.json"},"0.9.11-rc.1":{"url":"preview/manifest.json"},"bad":{"url":"malformed/manifest.json"}}""",
                """{"9.0.0":{"url":"later/manifest.json"}}""");
            Assert.True(result.RootElement.GetProperty("ok").GetBoolean());
            var started = result.RootElement.GetProperty("started");
            var xshell = started.GetProperty("xshell");
            Assert.Equal("0.9.10", xshell.GetProperty("version").GetString());
            Assert.False(xshell.TryGetProperty("hash", out _));
            Assert.Equal(0, xshell.GetProperty("repositoryPosition").GetInt32());
            Assert.Empty(xshell.GetProperty("dependencies").EnumerateObject());
            var app = started.GetProperty("app");
            Assert.Equal(0, app.GetProperty("repositoryPosition").GetInt32());
            Assert.Equal("1.0.0", app.GetProperty("version").GetString());
            Assert.False(app.TryGetProperty("hash", out _));
            Assert.Equal("module:xshell:latest", app.GetProperty("dependencies").GetProperty("xshell").GetString());
            Assert.Contains("/first/app/app-package/", app.GetProperty("baseUrl").GetString());
            Assert.Equal(2, started.GetProperty("repositoryUrls").GetArrayLength());
        }
        [Fact]
        public async Task GeneratedIndex_FallsBackToNextRepository() {
            using var result = await RunGeneratedIndexAsync("module:xshell:latest", """{"0.9.10-rc.1":{"url":"preview/manifest.json"}}""",
                """{"0.9.9":{"url":"fallback/manifest.json"}}""");
            Assert.True(result.RootElement.GetProperty("ok").GetBoolean());
            var xshell = result.RootElement.GetProperty("started").GetProperty("xshell");
            Assert.Equal("0.9.9", xshell.GetProperty("version").GetString());
            Assert.Equal(1, xshell.GetProperty("repositoryPosition").GetInt32());
            Assert.Contains("/second/xshell/fallback/", xshell.GetProperty("baseUrl").GetString());
        }
        [Fact]
        public async Task GeneratedIndex_RejectsUnsupportedVersionExpression() {
            using var result = await RunGeneratedIndexAsync("module:xshell:^0.9", """{"0.9.0":{"url":"dev/manifest.json"}}""");
            Assert.False(result.RootElement.GetProperty("ok").GetBoolean());
            Assert.Contains("Invalid version requirement", result.RootElement.GetProperty("error").GetString());
        }
        [Theory]
        [InlineData(null, "Missing manifest URL")]
        [InlineData("ftp://cdn.example.test/module/manifest.json", "Invalid manifest URL")]
        [InlineData("https://cdn.example.test/module/other.json", "Invalid manifest URL")]
        [InlineData("package/manifest.json?cache=1", "Invalid manifest URL")]
        [InlineData("package/manifest.json#section", "Invalid manifest URL")]
        [InlineData("http://[invalid", "Invalid URL")]
        public async Task GeneratedIndex_RejectsMissingOrInvalidManifestUrl(string? url, string error) {
            var versions = url == null ? """{"0.9.0":{}}""" : "{\"0.9.0\":{\"url\":" + JsonSerializer.Serialize(url) + "}}";
            using var result = await RunGeneratedIndexAsync("module:xshell:0.9.0", versions);
            Assert.False(result.RootElement.GetProperty("ok").GetBoolean());
            Assert.Contains(error, result.RootElement.GetProperty("error").GetString());
        }
        [Fact]
        public async Task GeneratedIndex_DoesNotFallBackToObsoletePathProperty() {
            using var result = await RunGeneratedIndexAsync("module:xshell:0.9.0", """{"0.9.0":{"path":"legacy/"}}""");

            Assert.False(result.RootElement.GetProperty("ok").GetBoolean());
            Assert.Contains("Missing manifest URL", result.RootElement.GetProperty("error").GetString());
        }
        [Fact]
        public void GeneratedIndex_UsesEntryUrlForRelativeAndAbsoluteHttpsManifests() {
            var index = BootstrapFilesBuilder.Load(GetBootstrapPath())["/index.js"];

            Assert.Contains("new URL(entry.url, moduleIndexUrl)", index);
            Assert.Contains("new URL(\".\", manifestUrl)", index);
            Assert.DoesNotContain("entry.path", index);
            var moduleIndexUrl = new Uri("https://index.example.test/xshell/index.json");
            Assert.Equal("https://index.example.test/xshell/0.9.0.dev/manifest.json", new Uri(moduleIndexUrl, "0.9.0.dev/manifest.json").ToString());
            Assert.Equal("https://cdn.example.test/xshell/0.9.0.dev/manifest.json", new Uri(moduleIndexUrl, "https://cdn.example.test/xshell/0.9.0.dev/manifest.json").ToString());
        }

        [Fact]
        public async Task ProductionIndexes_ResolveAndLoadSelectedManifestsInActiveBootstrap() {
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
                    var descriptor = Path.Combine(source, "manifest.json");
                    var manifest = id == "xshell" ? $$"""{ "xshell": { "version": "{{version}}" } }"""
                        : $$"""{ "modules": { "app": { "version": "{{version}}", "dependencies": { "xshell": "module:xshell:0.9.0" } } } }""";
                    File.WriteAllText(descriptor, manifest);
                    var module = await builder.ReadSourceAsync(descriptor, token);
                    packages.Add(await builder.BuildAsync(module, Path.Combine(directory.FullName, $"stage-{id}-{version}"), token));
                }
                await new RepositoryPublisher().PublishAsync(repository, packages, token);
                var appHash = packages.Single(package => package.Id == "app" && package.Version == "1.10.0").Hash;
                var frameworkHash = packages.Single(package => package.Id == "xshell").Hash;

                // serve actual repository documents through the bootstrap harness
                var routes = Directory.EnumerateFiles(repository, "*.json", SearchOption.AllDirectories)
                    .ToDictionary(path => "/repo/" + Path.GetRelativePath(repository, path).Replace('\\', '/'), File.ReadAllText);
                File.Copy(Path.Combine(GetBootstrapPath(), "index.js"), Path.Combine(directory.FullName, "bootstrap.js"));
                File.WriteAllText(Path.Combine(directory.FullName, "routes.json"), JsonSerializer.Serialize(routes));
                var harness = Path.Combine(directory.FullName, "harness.mjs");
                File.WriteAllText(harness, """
                    import { readFileSync } from "node:fs";
                    import { runInNewContext } from "node:vm";

                    const load = name => readFileSync(new URL(name, import.meta.url), "utf8");
                    const routes = JSON.parse(load("routes.json"));
                    const bootstrap = load("bootstrap.js").replace(/^import .+;\r?\n/m, "")
                        .replace('await import("./_bootstrap/xshell/services/profiles/startup.js")', "profileSupport");
                    const end = bootstrap.indexOf("// Normalize manifest URLs before merging");
                    if (end < 0) throw new Error("Missing bootstrap manifest-loading boundary");
                    const source = bootstrap.slice(0, end) + "return order; } catch (error) { throw error; } } main();";
                    const modules = await runInNewContext(source, {
                        moduleSelectionKey: () => "unused",
                        profileSupport: { async initializeProfile() { return {profile:{id:"default"}}; } },
                        URL, performance, location: { href: "https://example.test/" }, console: { log() {}, warn() {} },
                        document: {
                            baseURI: "https://example.test/",
                            querySelector: selector => selector.includes("app.module") ? { content: "module:app:latest" } : null,
                            querySelectorAll: () => [{ content: "/repo/index.json" }],
                            addEventListener() {}
                        },
                        async fetch(url) {
                            const body = routes[new URL(url).pathname];
                            if (body === undefined) throw new Error("Unexpected request: " + url);
                            return { ok: true, json: async () => JSON.parse(body) };
                        }
                    });
                    console.log(JSON.stringify(Object.fromEntries(modules.map(module => [module.name, module]))));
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
                Assert.Equal($"https://example.test/repo/app/1.10.0.{appHash}/manifest.json", app.GetProperty("manifestUrl").GetString());
                Assert.Equal($"https://example.test/repo/app/1.10.0.{appHash}/module.zip", app.GetProperty("assetsUrl").GetString());
                Assert.Equal(frameworkHash, result.RootElement.GetProperty("xshell").GetProperty("hash").GetString());
            } finally {
                directory.Delete(recursive: true);
            }
        }

        // methods (private)
        private static string BuildIndex(Dictionary<string, string> parameters) {
            return BuildIndex(new XShellWebMiddleware.Options {
                Params = parameters
            });
        }
        private static string BuildIndex(XShellWebMiddleware.Options options, string basePath = "") {
            return BootstrapFilesBuilder.RenderIndex(BootstrapFilesBuilder.Load(GetBootstrapPath())["/index.html"], options, basePath, "Development", options.Client);
        }
        private static async Task<JsonDocument> RunGeneratedIndexAsync(string xshellReference, string firstVersions, string? secondVersions = null) {
            var directory = Path.Combine(Path.GetTempPath(), "DProjects.XShell.Test", Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(directory);
            try {
                // Use the active catalog, module index and manifest interfaces in the generated bootstrap.
                File.Copy(Path.Combine(GetBootstrapPath(), "index.js"), Path.Combine(directory, "bootstrap.js"));
                var indexes = new Dictionary<string, JsonElement> {
                    ["/first/index.json"] = JsonSerializer.Deserialize<JsonElement>(
                        """{"modules":{"app":{"url":"app/index.json"},"xshell":{"url":"xshell/index.json"}}}"""),
                    ["/first/app/index.json"] = JsonSerializer.SerializeToElement(new {
                        module = "app", versions = new Dictionary<string, object> {
                            ["1.0.0"] = new { url = "app-package/manifest.json", dependencies = new Dictionary<string, string> { ["xshell"] = xshellReference } }
                        }
                    }),
                    ["/first/xshell/index.json"] = JsonSerializer.Deserialize<JsonElement>($$"""{"module":"xshell","versions":{{firstVersions}}}""")
                };
                if (secondVersions != null) {
                    indexes["/second/index.json"] = JsonSerializer.Deserialize<JsonElement>("""{"modules":{"xshell":{"url":"xshell/index.json"}}}""");
                    indexes["/second/xshell/index.json"] = JsonSerializer.Deserialize<JsonElement>($$"""{"module":"xshell","versions":{{secondVersions}}}""");
                }
                File.WriteAllText(Path.Combine(directory, "input.json"), JsonSerializer.Serialize(new { indexes }));
                File.WriteAllText(Path.Combine(directory, "harness.mjs"), """
                    import { readFileSync } from 'node:fs';
                    import { runInNewContext } from 'node:vm';

                    const load = name => readFileSync(new URL(name, import.meta.url), 'utf8');
                    const { indexes } = JSON.parse(load('input.json'));
                    const origin = 'https://example.test/';
                    const repositoryUrls = ['/first/index.json', '/second/index.json'].filter(path => path in indexes);
                    const manifests = new Map();
                    for (const [path, { module, versions }] of Object.entries(indexes)) {
                        const base = new URL(path, origin);
                        for (const [version, { url }] of Object.entries(versions ?? {})) {
                            if (!url || !URL.canParse(url, base)) continue;
                            const definition = { version };
                            const manifest = module === 'xshell' ? { xshell: definition } : { modules: { [module]: definition } };
                            manifests.set(new URL(url, base).href, manifest);
                        }
                    }

                    const bootstrap = load('bootstrap.js').replace(/^import .+;\r?\n/m, "")
                        .replace('await import("./_bootstrap/xshell/services/profiles/startup.js")', "profileSupport");
                    const end = bootstrap.indexOf('// Normalize manifest URLs before merging');
                    if (end < 0) throw new Error('Missing bootstrap manifest-loading boundary');
                    const source = bootstrap.slice(0, end) +
                        'return order; } catch (error) { throw error; } } main();';
                    try {
                        const modules = await runInNewContext(source, {
                            moduleSelectionKey: () => "unused",
                        profileSupport: { async initializeProfile() { return {profile:{id:"default"}}; } },
                        URL, performance, location: { href: origin }, console: { log() {}, warn() {} },
                            document: {
                                baseURI: origin,
                                querySelector: selector => selector.includes("app.module") ? { content: "module:app:1.0.0" } : null,
                                querySelectorAll: () => repositoryUrls.map(content => ({ content })),
                                addEventListener() {}
                            },
                            async fetch(url) {
                                const resource = manifests.get(url) ?? indexes[new URL(url).pathname];
                                return { ok: resource !== undefined, json: async () => resource };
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
        private static string GetAppParamsTag(string index) {
            return Regex.Match(index, "<meta name=\"xshell:app.params\"[^>]*>").Value;
        }
        private static string GetContentAttribute(string tag) {
            return Regex.Match(tag, "content=\"(?<value>[^\"]*)\"").Groups["value"].Value;
        }
        private static string[] GetOverrideValues(string index, string path) {
            return Regex.Matches(index, "<meta name=\"(?<name>[^\"]*)\" content=\"(?<value>[^\"]*)\">")
                .Where(match => WebUtility.HtmlDecode(match.Groups["name"].Value) == "xshell:" + path)
                .Select(match => WebUtility.HtmlDecode(match.Groups["value"].Value))
                .ToArray();
        }
        private static string GetBootstrapPath() {
            var projectDirectory = typeof(Extensions).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>()
                .Single(attribute => attribute.Key == "ProjectDirectory").Value!;
            return Path.Combine(projectDirectory, "Resources", "DProjects.XShell", "bootstrap");
        }
        private static Dictionary<string, string> ParseUrlSearchParams(string serializedParams) {
            return serializedParams.Split('&', StringSplitOptions.RemoveEmptyEntries).ToDictionary(
                pair => DecodeUrlSearchParam(pair.Split('=', 2)[0]),
                pair => DecodeUrlSearchParam(pair.Split('=', 2).ElementAtOrDefault(1) ?? ""));
        }
        private static string DecodeUrlSearchParam(string value) {
            return Uri.UnescapeDataString(value.Replace("+", " "));
        }
    }
}
