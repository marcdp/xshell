using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

using DProjects.Commands;
using DProjects.XShell.Commands;
using DProjects.XShell.Services;
using DProjects.XShell.Services.Modules;
using DProjects.XShell.Services.Packaging;

namespace DProjects.XShell.Test {

    // Exercises the Pack command's package layout, metadata, source validation, and generation identity.
    public sealed class PackTests {

        // inner classes
        private sealed record FileEntry(string Path, long Size, string Hash);
        private sealed class TemporaryDirectory : IDisposable {
            public string Root { get; } = Path.Combine(Path.GetTempPath(), "DProjects.XShell.Test", Guid.NewGuid().ToString("N"));

            public string PathFor(string name) {
                // Resolve a fixture path within the temporary workspace.
                return Path.Combine(Root, name);
            }
            public void Dispose() {
                // Delete the fixture's temporary files when it leaves scope.
                if (Directory.Exists(Root)) Directory.Delete(Root, recursive: true);
            }
        }
        private sealed class TestEnvironment : IEnvironment {
            public IInput In => throw new NotSupportedException();
            public IOutput Out { get; } = new DProjects.Commands.Environment.Output(DProjects.Commands.Environment.Output.Mode.Output);
            public IOutput Err => throw new NotSupportedException();

            public void GetVariable(string name) {
                // Reject environment operations that the package fixture does not support.
                throw new NotSupportedException();
            }
            public void SetVariable(string name, string value) {
                // Reject environment operations that the package fixture does not support.
                throw new NotSupportedException();
            }
            public Task<int> ExecuteAsync(string[] args, CancellationToken cancellationToken) {
                // Reject environment operations that the package fixture does not support.
                throw new NotSupportedException();
            }
        }

        // fields
        private const string ModuleId = "sample";
        private const string ModuleVersion = "1.2.3";
        private const string XShellVersion = "2.3.4";

        // methods
        [Fact]
        public async Task PackRejectsResourceLargerThanTheServiceWorkerZipEntryLimit() {
            // Verify that pack rejects resource larger than the service worker ZIP entry limit.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor("source"));
            var output = workspace.PathFor("repository");
            using (var file = File.Create(Path.Combine(source, "large.bin"))) {
                file.SetLength(256L * 1024 * 1024 + 1);
            }

            var error = await Assert.ThrowsAsync<InvalidOperationException>(() => PackAsync(source, output));
            Assert.Contains("large.bin", error.Message);
            Assert.Contains("256 MiB entry limit", error.Message);
            Assert.False(Directory.Exists(output));
        }
        [Fact]
        public async Task Module_PublishesImmutableZipAndInventory() {
            // Verify that module publishes immutable ZIP and inventory.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor("source"));
            var output = workspace.PathFor("dist");

            var authoredManifest = File.ReadAllBytes(Path.Combine(source, "index.jsonc"));
            var authoredPage = File.ReadAllBytes(Path.Combine(source, "pages", "page.html"));
            var package = await PackAsync(source, output);

            AssertPackagePath(package, output, ModuleId, ModuleVersion);
            AssertPackageFiles(package);
            Assert.Equal(["index.json", ModuleId], Directory.GetFileSystemEntries(output).Select(Path.GetFileName).Order(StringComparer.Ordinal).ToArray());
            Assert.False(File.Exists(Path.Combine(source, "index.json")));
            Assert.Equal(authoredManifest, File.ReadAllBytes(Path.Combine(source, "index.jsonc")));
            Assert.Equal(authoredPage, File.ReadAllBytes(Path.Combine(source, "pages", "page.html")));
            var files = ReadZipFiles(Path.Combine(package, "module.zip"));
            Assert.Contains("index.json", files.Keys);
            using var canonical = JsonDocument.Parse(files["index.json"]);
            using var catalog = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(output, "index.json")));
            Assert.Equal("module", canonical.RootElement.GetProperty("type").GetString());
            Assert.Equal("repository", catalog.RootElement.GetProperty("type").GetString());
            Assert.DoesNotContain("index.jsonc", files.Keys);
            Assert.Contains("pages/page.js", files.Keys);
            Assert.DoesNotContain("pages/page.html", files.Keys);
            Assert.Contains("templateRenderer:", Encoding.UTF8.GetString(files["pages/page.js"]));
            Assert.Equal("value", Encoding.UTF8.GetString(files["data/value.txt"]));
            using var descriptor = JsonDocument.Parse(File.ReadAllText(Path.Combine(package, "index.json")));
            var module = descriptor.RootElement;
            Assert.Equal("module", module.GetProperty("type").GetString());
            Assert.Equal(ModuleVersion, module.GetProperty("version").GetString());
            Assert.Equal("Tiny module", module.GetProperty("label").GetString());
            Assert.False(module.TryGetProperty("defaults", out _));
            Assert.Equal(["sample", "packaging"], module.GetProperty("tags").EnumerateArray().Select(tag => tag.GetString()).ToArray());
            Assert.False(module.TryGetProperty("assets", out _));
            AssertInventoryMatchesFiles(ReadInventory(module.GetProperty("files")), files);
            var page = module.GetProperty("files").EnumerateArray().Single(file => file.GetProperty("path").GetString() == "/pages/page.js").GetProperty("resource");
            Assert.Equal("page", page.GetProperty("type").GetString());
            Assert.Equal("Pack Page", page.GetProperty("title").GetString());
            Assert.Equal(["packaging", "demo"], page.GetProperty("tags").EnumerateArray().Select(tag => tag.GetString()).ToArray());
        }
        [Fact]
        public async Task NamedBootstraps_AreDeterministicAndPublishedThroughTheCanonicalInventory() {
            // Publish two independent configurations alongside an authored publication.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor("sources/sample"));
            var descriptorPath = Path.Combine(source, "index.jsonc");
            var icon = new byte[] { 137, 80, 78, 71, 0, 255 };
            Directory.CreateDirectory(Path.Combine(source, "icons"));
            File.WriteAllBytes(Path.Combine(source, "icons", "mark.png"), icon);
            var declaration = """
                {
                    "publish": ["/data/value.txt"],
                    "bootstraps": {
                        "default": { "repositories": ["../../repository/index.json", "/fallback/index.json"] },
                        "enterprise": {
                            "basePath": "/apps/shop", "description": "Enterprise <demo>",
                            "repositories": ["../../repository/index.json", "/fallback/index.json"],
                            "params": {"a&b": "\"é</script>\u2028", "plus": "x+y"},
                            "xshell": {"services": {"example": {"options": {"boolean": true, "text": "true", "number": 12, "items": [null]}}}},
                            "contentSecurityPolicy": "default-src 'self'; manifest-src 'self'",
                            "manifest": {
                                "short_name": "Shop", "display": "standalone",
                                "icons": [{"src": "icons/mark.png", "sizes": "48x48"}, {"src": "https://example.test/mark.png"}]
                            }
                        }
                    }
                }
                """;
            WriteBootstrapSource(descriptorPath, declaration);
            var output = workspace.PathFor("repository");
            var generation = await PackAsync(source, output);
            var installed = Directory.GetFiles(generation, "*.zip").Select(Path.GetFileName).Order(StringComparer.Ordinal).ToArray();
            Assert.Equal(["bootstrap.default.zip", "bootstrap.enterprise.zip", "module.zip"], installed);
            Assert.Equal(["data"], Directory.GetDirectories(generation).Select(Path.GetFileName));
            var canonical = ReadZipFiles(Path.Combine(generation, "module.zip"));
            var owner = ReadModuleDescriptor(generation);
            Assert.True(JsonElement.DeepEquals(JsonSerializer.Deserialize<JsonElement>(declaration), owner.GetProperty("package")));
            var selected = RepositoryIndexBuilder.ParseProduction(File.ReadAllText(Path.Combine(output, "index.json"))).Modules[ModuleId].Last(entry => entry.Version == ModuleVersion);
            var archives = new Dictionary<string, Dictionary<string, byte[]>>();
            foreach (var name in new[] { "default", "enterprise" }) {
                var filename = $"bootstrap.{name}.zip";
                var path = Path.Combine(generation, filename);
                var bytes = File.ReadAllBytes(path);
                Assert.Equal(bytes, canonical[filename]);
                var metadata = selected.Files["/" + filename];
                Assert.Equal(bytes.LongLength, metadata.Size);
                Assert.Equal(Convert.ToHexStringLower(SHA256.HashData(bytes)), metadata.Hash);
                archives.Add(name, ReadZipFiles(path));
                using var startup = BootstrapFilesBuilderTests.ReadEmbeddedConfiguration(Encoding.UTF8.GetString(archives[name]["index.js"]));
                Assert.Equal("module:sample:1.2.3", startup.RootElement.GetProperty("root").GetString());
                Assert.Equal("Production", startup.RootElement.GetProperty("environment").GetString());
                Assert.Equal(["../../repository/index.json", "/fallback/index.json"], startup.RootElement.GetProperty("repositories").Deserialize<string[]>()!);
                Assert.Equal(5, startup.RootElement.GetPropertyCount());
            }

            // Inspect the extracted layout, JSON semantics, and worker's independent projection.
            var standard = archives["default"];
            var enterprise = archives["enterprise"];
            Assert.Equal(["favicon.svg", "index.html", "index.js", "sw.js"], standard.Keys);
            Assert.Equal(["favicon.svg", "icons/mark.png", "index.html", "index.js", "manifest.webmanifest", "sw.js"], enterprise.Keys);
            Assert.Equal(standard["sw.js"], enterprise["sw.js"]);
            Assert.Equal(icon, enterprise["icons/mark.png"]);
            var html = Encoding.UTF8.GetString(enterprise["index.html"]);
            Assert.Contains("href=\"/apps/shop/manifest.webmanifest\"", html);
            Assert.Contains("src=\"/apps/shop/index.js\"", html);
            Assert.Contains("Enterprise &lt;demo&gt;", html);
            Assert.Contains("manifest-src &#39;self&#39;", html);
            Assert.Contains("Owning module", Encoding.UTF8.GetString(standard["index.html"]));
            Assert.DoesNotContain("rel=\"manifest\"", Encoding.UTF8.GetString(standard["index.html"]));
            using var manifest = JsonDocument.Parse(enterprise["manifest.webmanifest"]);
            foreach (var field in new[] { "id", "scope", "start_url" }) Assert.Equal("/apps/shop/", manifest.RootElement.GetProperty(field).GetString());
            Assert.Equal("Shop", manifest.RootElement.GetProperty("short_name").GetString());
            using var enterpriseConfig = BootstrapFilesBuilderTests.ReadEmbeddedConfiguration(Encoding.UTF8.GetString(enterprise["index.js"]));
            Assert.Equal("\"é</script>\u2028", enterpriseConfig.RootElement.GetProperty("params").GetProperty("a&b").GetString());
            var options = enterpriseConfig.RootElement.GetProperty("xshell").GetProperty("services").GetProperty("example").GetProperty("options");
            Assert.True(options.GetProperty("boolean").GetBoolean());
            Assert.Equal("true", options.GetProperty("text").GetString());
            Assert.Equal(12, options.GetProperty("number").GetInt32());
            Assert.Equal(JsonValueKind.Null, options.GetProperty("items")[0].ValueKind);

            // Reuse the installed generation and prove the same archive bytes are rebuilt in a fresh repository.
            Assert.Equal(generation, await PackAsync(source, output));
            var fresh = await PackAsync(source, workspace.PathFor("fresh"));
            Assert.Equal(Path.GetFileName(generation), Path.GetFileName(fresh));
            foreach (var name in archives.Keys) {
                var filename = $"bootstrap.{name}.zip";
                Assert.Equal(File.ReadAllBytes(Path.Combine(generation, filename)), File.ReadAllBytes(Path.Combine(fresh, filename)));
            }
        }
        [Fact]
        public async Task NamedBootstrap_RemovalAndInvalidEditsPreservePreviousPublications() {
            // Keep the previous immutable generation through a change in the named publication set.
            using var workspace = new TemporaryDirectory();
            var parent = workspace.PathFor("sources");
            var source = CreateModuleSource(Path.Combine(parent, ModuleId));
            var descriptor = Path.Combine(source, "index.jsonc");
            const string settings = """{"repositories":["/repository/index.json"]}""";
            WriteBootstrapSource(descriptor, $$$"""{"bootstraps":{"default":{{{settings}}},"second":{{{settings}}}}}""");
            var output = workspace.PathFor("repository");
            var previous = await PackAsync(source, output);
            WriteBootstrapSource(descriptor, $$$"""{"bootstraps":{"default":{{{settings}}}}}""");
            await ExecutePackAsync(parent, output, keepGenerations: true);
            var catalogPath = Path.Combine(output, "index.json");
            var committed = File.ReadAllText(catalogPath);
            var selected = RepositoryIndexBuilder.ParseProduction(committed).Modules[ModuleId].Last(entry => entry.Version == ModuleVersion);
            Assert.Contains("/bootstrap.default.zip", selected.Files.Keys);
            Assert.DoesNotContain("/bootstrap.second.zip", selected.Files.Keys);
            var next = Path.Combine(output, ModuleId, $"{ModuleVersion}.{selected.Hash}");
            Assert.NotEqual(previous, next);
            Assert.Single(Directory.GetFiles(next, "bootstrap.*.zip"));
            Assert.True(File.Exists(Path.Combine(previous, "bootstrap.second.zip")));

            // Development preserves declarations without materializing or advertising the archives.
            using var development = JsonDocument.Parse(await new RepositoryIndexBuilder().BuildAsync(parent, TestContext.Current.CancellationToken));
            var files = development.RootElement.GetProperty("modules").GetProperty(ModuleId).GetProperty("versions")[0].GetProperty("files");
            Assert.Equal("/index.json", Assert.Single(files.EnumerateArray()).GetProperty("path").GetString());
            using var devIndex = JsonDocument.Parse(await new DescriptorInventory().CreateJsonAsync(descriptor, TestContext.Current.CancellationToken));
            Assert.True(devIndex.RootElement.GetProperty("package").GetProperty("bootstraps").TryGetProperty("default", out _));

            // Invalid edits and tampered copies cannot commit a catalog change.
            WriteBootstrapSource(descriptor, """{"bootstraps":{"default":{"repositories":[]}}}""");
            await Assert.ThrowsAsync<InvalidOperationException>(() => ExecutePackAsync(parent, output));
            Assert.Equal(committed, File.ReadAllText(catalogPath));
            WriteBootstrapSource(descriptor, $$$"""{"bootstraps":{"default":{{{settings}}}}}""");
            File.AppendAllText(Path.Combine(next, "bootstrap.default.zip"), "tampered");
            await Assert.ThrowsAsync<InvalidOperationException>(() => ExecutePackAsync(parent, output));
            Assert.Equal(committed, File.ReadAllText(catalogPath));
        }
        [Theory]
        [InlineData("")]
        [InlineData("/apps/demo")]
        [InlineData("/apps/demo%20shop")]
        public async Task NamedBootstrap_ValidatesRepositoryReferencesBeforeReplacingThePublication(string mount) {
            // Publish all valid reference forms, then confirm that invalid edits cannot replace the catalog or generation.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor("source"));
            var descriptor = Path.Combine(source, "index.jsonc");
            var output = workspace.PathFor("repository");
            var repositories = BootstrapFilesBuilderTests.ReadRepositoryReferences("valid");
            var package = new { bootstraps = new { @default = new { basePath = mount, repositories } } };
            WriteBootstrapSource(descriptor, JsonSerializer.Serialize(package));
            var generation = await PackAsync(source, output);
            var archive = Path.Combine(generation, "bootstrap.default.zip");
            var original = File.ReadAllBytes(archive);
            var catalog = Path.Combine(output, "index.json");
            var committed = File.ReadAllBytes(catalog);
            using var startup = BootstrapFilesBuilderTests.ReadEmbeddedConfiguration(Encoding.UTF8.GetString(ReadZipFiles(archive)["index.js"]));
            Assert.Equal(repositories, startup.RootElement.GetProperty("repositories").Deserialize<string[]>()!);

            foreach (var reference in BootstrapFilesBuilderTests.ReadRepositoryReferences("invalid")) {
                var invalid = new { bootstraps = new { @default = new { basePath = mount, repositories = new[] { reference } } } };
                WriteBootstrapSource(descriptor, JsonSerializer.Serialize(invalid));
                var error = await Assert.ThrowsAsync<InvalidOperationException>(() => ExecutePackAsync(source, output));
                Assert.Contains("package.bootstraps.default.repositories[0]", error.Message);
                Assert.Equal(committed, File.ReadAllBytes(catalog));
                Assert.Equal(original, File.ReadAllBytes(archive));
                Assert.Equal(generation, Assert.Single(Directory.GetDirectories(Path.Combine(output, ModuleId))));
            }

            // Invalid mounts must leave the published archive and catalog intact too.
            foreach (var invalidMount in BootstrapFilesBuilderTests.ReadRepositoryReferences("invalidMounts")) {
                var invalid = new { bootstraps = new { @default = new { basePath = invalidMount, repositories = new[] { "index.json" } } } };
                WriteBootstrapSource(descriptor, JsonSerializer.Serialize(invalid));
                var error = await Assert.ThrowsAsync<InvalidOperationException>(() => ExecutePackAsync(source, output));
                Assert.Contains("package.bootstraps.default.basePath", error.Message);
                Assert.Equal(committed, File.ReadAllBytes(catalog));
                Assert.Equal(original, File.ReadAllBytes(archive));
                Assert.Equal(generation, Assert.Single(Directory.GetDirectories(Path.Combine(output, ModuleId))));
            }
        }
        [Theory]
        [InlineData("""{"bootstraps":true}""", "1.2.3")]
        [InlineData("""{"bootstraps":{"default":true}}""", "1.2.3")]
        [InlineData("""{"bootstraps":{"Default":{"repositories":["/repo/index.json"]}}}""", "1.2.3")]
        [InlineData("""{"bootstraps":{"default":{"repositories":["/repo/index.json"]}}}""", "1.2.3-beta")]
        [InlineData("""{"bootstraps":{"default":{"repositories":["/repo/index.json"]}}}""", "1.2.3+build")]
        [InlineData("""{"bootstraps":{"default":{"root":"module:other:latest","repositories":["/repo/index.json"]}}}""", "1.2.3")]
        [InlineData("""{"bootstraps":{"default":{"repositories":["https://user@example.test/index.json"]}}}""", "1.2.3")]
        [InlineData("""{"bootstraps":{"default":{"repositories":["https://example.test/#index.json"]}}}""", "1.2.3")]
        [InlineData("""{"bootstraps":{"default":{"repositories":["index.json"],"basePath":"/apps/../other"}}}""", "1.2.3")]
        [InlineData("""{"bootstraps":{"default":{"repositories":["index.json"],"xshell":{"services":[{"__proto__":{}}]}}}}""", "1.2.3")]
        [InlineData("""{"bootstraps":{"default":{"repositories":["index.json"],"params":{"number":42}}}}""", "1.2.3")]
        [InlineData("""{"bootstraps":{"default":{"repositories":["index.json"],"manifest":{"icons":[{"src":"../outside.png"}]}}}}""", "1.2.3")]
        [InlineData("""{"bootstraps":{"default":{"repositories":["index.json"],"manifest":{"icons":[{"src":"missing.png"}]}}}}""", "1.2.3")]
        [InlineData("""{"bootstraps":{"default":{"repositories":["index.json"],"manifest":{"icons":[{"src":"Index.HTML/image.png"}]}}}}""", "1.2.3")]
        [InlineData("""{"publish":["/Bootstrap.Other.ZIP/nested.txt"]}""", "1.2.3")]
        public async Task NamedBootstrap_RejectsInvalidDeclarations(string declaration, string version) {
            // Reject invalid deployment declarations before exposing a repository selection.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor("source"));
            WriteBootstrapSource(Path.Combine(source, "index.jsonc"), declaration, version);
            var output = workspace.PathFor("repository");
            await Assert.ThrowsAsync<InvalidOperationException>(() => ExecutePackAsync(source, output));
            Assert.False(File.Exists(Path.Combine(output, "index.json")));
        }
        [Theory]
        [InlineData("bootstrap.default.zip", false)]
        [InlineData("Bootstrap.Other.ZIP", true)]
        public async Task NamedBootstrap_RejectsRootResourceAndDirectoryCollisions(string name, bool directory) {
            // Reserve archive names even when the colliding resource uses a case alias or is an empty directory.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor("source"));
            WriteBootstrapSource(Path.Combine(source, "index.jsonc"), """{"bootstraps":{"default":{"repositories":["index.json"]}}}""");
            var collision = Path.Combine(source, name);
            if (directory) Directory.CreateDirectory(collision);
            else File.WriteAllText(collision, "authored");
            var error = await Assert.ThrowsAsync<InvalidOperationException>(() => ExecutePackAsync(source, workspace.PathFor("repository")));
            Assert.Contains("reserved Bootstrap archive namespace", error.Message);
        }
        [Fact]
        public async Task NamedBootstrap_RejectsTheFrameworkAsAnApplicationRoot() {
            // The browser requires an ordinary application root that selects XShell as a dependency.
            using var workspace = new TemporaryDirectory();
            var source = CreateXShellSource(workspace.PathFor("xshell"));
            File.WriteAllText(Path.Combine(source, "index.jsonc"), """
                {"type":"module","id":"xshell","version":"1.0.0","package":{"bootstraps":{"default":{"repositories":["index.json"]}}}}
                """);
            var error = await Assert.ThrowsAsync<InvalidOperationException>(() => ExecutePackAsync(source, workspace.PathFor("repository")));
            Assert.Contains("ordinary module", error.Message);
        }
        [Fact]
        public async Task NamedBootstrap_ConfigAndTemplateChangesAffectGenerationIdentity() {
            // Isolate bundled templates from the source module and vary only one input at a time.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor("source"));
            var descriptor = Path.Combine(source, "index.jsonc");
            var templates = workspace.PathFor("templates");
            Directory.CreateDirectory(templates);
            foreach (var (path, content) in BootstrapFilesBuilder.Load(BootstrapFilesBuilder.GetTemplatePath(false))) {
                File.WriteAllText(Path.Combine(templates, path[1..]), content);
            }
            var builder = new PackageBuilder(templates);
            var token = TestContext.Current.CancellationToken;
            WriteBootstrapSource(descriptor, """{"bootstraps":{"default":{"repositories":["index.json"]}}}""");
            var original = await builder.BuildAsync(await builder.ReadSourceAsync(descriptor, token), workspace.PathFor("build-1"), token);
            File.WriteAllText(Path.Combine(templates, "server.settings.json"), """{"private":"fixture"}""");
            var same = await builder.BuildAsync(await builder.ReadSourceAsync(descriptor, token), workspace.PathFor("build-with-extra-file"), token);
            Assert.Equal(original.Hash, same.Hash);
            WriteBootstrapSource(descriptor, """{"bootstraps":{"default":{"description":"Changed","repositories":["index.json"]}}}""");
            var changed = await builder.BuildAsync(await builder.ReadSourceAsync(descriptor, token), workspace.PathFor("build-2"), token);
            Assert.NotEqual(original.Hash, changed.Hash);
            File.AppendAllText(Path.Combine(templates, "index.html"), "\n<!-- changed template -->");
            var templated = await builder.BuildAsync(await builder.ReadSourceAsync(descriptor, token), workspace.PathFor("build-3"), token);
            Assert.NotEqual(changed.Hash, templated.Hash);
        }
        [Fact]
        public async Task Repository_PacksImmediateModulesAndIgnoresDirectoriesWithoutManifests() {
            // Verify that repository packs immediate modules and ignores directories without manifests.
            using var workspace = new TemporaryDirectory();
            var source = workspace.PathFor("sources");
            CreateModuleSource(Path.Combine(source, "z-sample"));
            CreateModuleSource(Path.Combine(source, "nested", "ignored"), moduleId: "ignored");
            CreateXShellSource(Path.Combine(source, "xshell"));
            Directory.CreateDirectory(Path.Combine(source, "bootstrap"));
            File.WriteAllText(Path.Combine(source, "bootstrap", "index.js"), "host startup");
            var output = workspace.PathFor("repository");

            await ExecutePackAsync(source, output);

            Assert.Equal(["index.json", ModuleId, "xshell"], Directory.GetFileSystemEntries(output).Select(Path.GetFileName).Order(StringComparer.Ordinal).ToArray());
            foreach (var id in new[] { ModuleId, "xshell" }) AssertPackageFiles(Assert.Single(Directory.GetDirectories(Path.Combine(output, id))));
        }
        [Fact]
        public async Task RepositoryMetadata_IsReplacedOrPreservedAccordingToTheSource() {
            // Publish all authored metadata and compare the Development and Production representations.
            using var workspace = new TemporaryDirectory();
            var source = workspace.PathFor("source");
            var module = CreateModuleSource(Path.Combine(source, ModuleId));
            var extra = CreateModuleSource(Path.Combine(workspace.PathFor("extra-source"), "extra"), moduleId: "extra");
            var output = workspace.PathFor("repository");
            var catalogPath = Path.Combine(output, "index.json");
            var sourceIndex = Path.Combine(source, "index.json");
            const string authored = """
                {
                    "type": "repository", "id": "test", "label": "Test", "description": "Original modules.", "author": "Author",
                    "website": "https://example.test", "icon": "x-module", "tags": ["ui", "framework"]
                }
                """;
            File.WriteAllText(sourceIndex, authored);
            var token = TestContext.Current.CancellationToken;
            using var development = JsonDocument.Parse(await new RepositoryIndexBuilder().BuildAsync(source, token));

            await ExecutePackAsync(source, output);
            var initial = ReadCatalog();
            Assert.Equal(Metadata(development.RootElement), Metadata(initial));
            Assert.Equal(authored, File.ReadAllText(sourceIndex));

            // A standalone module preserves the destination and treats a nested index as a resource.
            File.WriteAllText(Path.Combine(Path.GetDirectoryName(extra)!, "index.json"), """{ "type": "repository", "label": "Parent metadata" }""");
            Directory.CreateDirectory(Path.Combine(extra, "data"));
            File.WriteAllText(Path.Combine(extra, "data", "index.json"), """{ "label": "Module resource" }""");
            await ExecutePackAsync(extra, output);
            Assert.Equal(Metadata(initial), Metadata(ReadCatalog()));
            var standalone = workspace.PathFor("standalone");
            await ExecutePackAsync(extra, standalone);
            using var standaloneIndex = JsonDocument.Parse(File.ReadAllText(Path.Combine(standalone, "index.json")));
            Assert.Equal("", standaloneIndex.RootElement.GetProperty("label").GetString());
            Assert.Empty(standaloneIndex.RootElement.GetProperty("tags").EnumerateArray());

            // A repository without an index preserves metadata while replacing a package generation.
            File.Delete(sourceIndex);
            File.WriteAllText(Path.Combine(module, "data", "value.txt"), "replacement content");
            await ExecutePackAsync(source, output);
            var replacement = ReadCatalog();
            Assert.Equal(Metadata(initial), Metadata(replacement));
            var modules = replacement.GetProperty("modules");
            Assert.Equal(["extra", ModuleId], modules.EnumerateObject().Select(item => item.Name));
            Assert.NotEqual(initial.GetProperty("modules").GetProperty(ModuleId).GetRawText(), modules.GetProperty(ModuleId).GetRawText());
            Assert.Single(Directory.GetDirectories(Path.Combine(output, ModuleId)));

            // An authored partial index replaces the complete metadata and retains unrelated package selections.
            File.WriteAllText(sourceIndex, """{ "type": "repository", "label": "Updated" }""");
            await ExecutePackAsync(source, output);
            Assert.Equal(("Updated", ""), (ReadCatalog().GetProperty("label").GetString(), ReadCatalog().GetProperty("description").GetString()));
            Assert.Empty(ReadCatalog().GetProperty("tags").EnumerateArray());
            File.WriteAllText(sourceIndex, """{"type":"repository"}""");
            await ExecutePackAsync(source, output);
            var cleared = ReadCatalog();
            Assert.All(Metadata(cleared), property => Assert.Equal(property.Name == "tags" ? "[]" : "\"\"", property.Value));
            Assert.Equal(modules.GetRawText(), cleared.GetProperty("modules").GetRawText());

            JsonElement ReadCatalog() {
                // Capture a snapshot of the published catalog.
                using var document = JsonDocument.Parse(File.ReadAllText(catalogPath));
                return document.RootElement.Clone();
            }
            static (string Name, string Value)[] Metadata(JsonElement catalog) {
                // Compare metadata independently of the Development and Production module entries.
                return catalog.EnumerateObject().Where(property => property.Name is not ("type" or "modules"))
                    .Select(property => (property.Name, property.Value.GetRawText())).ToArray();
            }
        }
        [Fact]
        public async Task InvalidAuthoredIndex_LeavesExistingPublicationIntact() {
            // Verify that invalid metadata stops publication even when module content has changed.
            using var workspace = new TemporaryDirectory();
            var source = workspace.PathFor("source");
            var module = CreateModuleSource(Path.Combine(source, ModuleId));
            var output = workspace.PathFor("repository");
            await ExecutePackAsync(source, output);
            var catalogPath = Path.Combine(output, "index.json");
            var originalCatalog = File.ReadAllText(catalogPath);
            var generation = Assert.Single(Directory.GetDirectories(Path.Combine(output, ModuleId)));
            var manifest = File.ReadAllBytes(Path.Combine(generation, "index.json"));
            var archive = File.ReadAllBytes(Path.Combine(generation, "module.zip"));

            File.WriteAllText(Path.Combine(module, "data", "value.txt"), "replacement content");
            File.WriteAllText(Path.Combine(source, "index.json"), """{ "type": "repository", "modules": {} }""");
            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => ExecutePackAsync(source, output));

            Assert.Contains("Authored repository index", exception.Message);
            Assert.Contains("'modules'", exception.Message);
            Assert.Equal(originalCatalog, File.ReadAllText(catalogPath));
            Assert.Equal(generation, Assert.Single(Directory.GetDirectories(Path.Combine(output, ModuleId))));
            Assert.Equal(manifest, File.ReadAllBytes(Path.Combine(generation, "index.json")));
            Assert.Equal(archive, File.ReadAllBytes(Path.Combine(generation, "module.zip")));
        }
        [Theory]
        [InlineData("\"module:missing:*\"")]
        [InlineData("\"module:missing:^1.2\"")]
        [InlineData("123")]
        public async Task Pack_InvalidDependencyLeavesExistingPublicationIntact(string referenceJson) {
            // Publish a valid reference to a dependency that is absent from the source and catalog.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor(ModuleId));
            var output = workspace.PathFor("repository");
            var index = Path.Combine(source, "index.jsonc");
            var definition = $$$"""{"type":"module","id":"{{{ModuleId}}}","version":"{{{ModuleVersion}}}","dependencies":{"missing":REFERENCE}}""";
            File.WriteAllText(index, definition.Replace("REFERENCE", "\"module:missing:~1.2.3\"", StringComparison.Ordinal));
            await ExecutePackAsync(source, output);
            var catalogPath = Path.Combine(output, "index.json");
            var originalCatalog = File.ReadAllBytes(catalogPath);
            var generation = Assert.Single(Directory.GetDirectories(Path.Combine(output, ModuleId)));
            var archivePath = Path.Combine(generation, "module.zip");
            var originalArchive = File.ReadAllBytes(archivePath);

            // Reject the new declaration before replacing the catalog or its selected generation.
            File.WriteAllText(index, definition.Replace("REFERENCE", referenceJson, StringComparison.Ordinal));
            var error = await Assert.ThrowsAsync<InvalidOperationException>(() => ExecutePackAsync(source, output));
            Assert.Contains(index, error.Message);
            Assert.Contains("invalid dependency 'missing'", error.Message);
            Assert.Contains(referenceJson, error.Message);
            Assert.Equal(originalCatalog, File.ReadAllBytes(catalogPath));
            Assert.Equal(generation, Assert.Single(Directory.GetDirectories(Path.Combine(output, ModuleId))));
            Assert.Equal(originalArchive, File.ReadAllBytes(archivePath));
        }
        [Theory]
        [InlineData("{}", "root-level type 'module' or 'repository'")]
        [InlineData("""{"type":null,"id":"sample","version":"1.0.0"}""", "root-level type 'module' or 'repository'")]
        [InlineData("""{"type":1,"id":"sample","version":"1.0.0"}""", "root-level type 'module' or 'repository'")]
        [InlineData("""{"type":"Module","id":"sample","version":"1.0.0"}""", "root-level type 'module' or 'repository'")]
        [InlineData("""{"type":"framework","id":"xshell","version":"1.0.0"}""", "root-level type 'module' or 'repository'")]
        [InlineData("""{"type":"module","modules":{}}""", "cannot define top-level modules")]
        public async Task Pack_ValidatesDeclaredRootDocumentType(string json, string message) {
            // Classify the root before treating its contents as a module or inspecting its children.
            using var workspace = new TemporaryDirectory();
            var source = workspace.PathFor("source");
            CreateModuleSource(Path.Combine(source, ModuleId));
            File.WriteAllText(Path.Combine(source, "index.json"), json);
            var output = workspace.PathFor("repository");

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => ExecutePackAsync(source, output));
            Assert.Contains(message, exception.Message);
            Assert.False(File.Exists(Path.Combine(output, "index.json")));
        }
        [Fact]
        public async Task Repository_RejectsDuplicateAuthoredIdentitiesBeforePublishing() {
            // Verify that repository rejects duplicate authored identities before publishing.
            using var workspace = new TemporaryDirectory();
            var source = workspace.PathFor("sources");
            CreateModuleSource(Path.Combine(source, "alpha"), moduleId: "alpha");
            CreateModuleSource(Path.Combine(source, "first"));
            CreateModuleSource(Path.Combine(source, "second"));
            var output = workspace.PathFor("repository");

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => ExecutePackAsync(source, output));

            Assert.Contains($"Duplicate source module id '{ModuleId}'", exception.Message);
            Assert.False(Directory.Exists(output));
        }
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task XShell_PublishesFrameworkDescriptorWithoutStartupFiles(bool withMetadata) {
            // Verify that XShell publishes framework descriptor without startup files.
            using var workspace = new TemporaryDirectory();
            var source = CreateXShellSource(workspace.PathFor("source/xshell"));
            var output = workspace.PathFor("dist");
            if (withMetadata) {
                File.WriteAllText(Path.Combine(source, "index.jsonc"), $$"""
                    { "type": "module", "id": "xshell", "version": "{{XShellVersion}}", "label": "XShell", "description": "Core runtime.",
                        "tags": ["framework", "runtime"], "icon": "x-xshell",
                        "resolver": { "esm": { "xshell": { "src": "/xshell.js" } } }, "services": {}, "ui": {} }
                    """);
            }

            var package = await PackAsync(source, output);

            AssertPackagePath(package, output, "xshell", XShellVersion);
            AssertPackageFiles(package);
            var files = ReadZipFiles(Path.Combine(package, "module.zip"));
            Assert.Equal(["assets/runtime.txt", "index.json"], files.Keys.Order(StringComparer.Ordinal).ToArray());
            Assert.Equal("runtime", Encoding.UTF8.GetString(files["assets/runtime.txt"]));
            using var descriptor = JsonDocument.Parse(File.ReadAllText(Path.Combine(package, "index.json")));
            var xshell = descriptor.RootElement;
            Assert.Matches("^[0-9a-f]{64}$", xshell.GetProperty("hash").GetString()!);
            Assert.True(xshell.GetProperty("builtAt").TryGetDateTimeOffset(out _));
            AssertInventoryMatchesFiles(ReadInventory(xshell.GetProperty("files")), files);

            // Verify the published and archived descriptors preserve the authored metadata.
            using var archivedDescriptor = JsonDocument.Parse(files["index.json"]);
            Assert.Equal("", archivedDescriptor.RootElement.GetProperty("hash").GetString());
            Assert.False(archivedDescriptor.RootElement.TryGetProperty("builtAt", out _));
            foreach (var framework in new[] { xshell, archivedDescriptor.RootElement }) {
                Assert.False(framework.TryGetProperty("xshell", out _));
                Assert.False(framework.TryGetProperty("assets", out _));
                Assert.Equal("/xshell.js", framework.GetProperty("resolver").GetProperty("esm").GetProperty("xshell").GetProperty("src").GetString());
                Assert.Equal("{}", framework.GetProperty("services").GetRawText());
                Assert.Equal("{}", framework.GetProperty("ui").GetRawText());
                if (withMetadata) {
                    Assert.Equal("XShell", framework.GetProperty("label").GetString());
                    Assert.Equal("Core runtime.", framework.GetProperty("description").GetString());
                    Assert.Equal(["framework", "runtime"], framework.GetProperty("tags").EnumerateArray().Select(tag => tag.GetString()));
                    Assert.Equal("x-xshell", framework.GetProperty("icon").GetString());
                } else {
                    foreach (var key in new[] { "label", "description", "tags", "icon" }) Assert.False(framework.TryGetProperty(key, out _));
                }
            }
        }
        [Fact]
        public async Task XShell_PackagesApplicationTemplatesAsCanonicalResources() {
            // Copy the bundled framework so a template can be edited without changing shared inputs.
            using var workspace = new TemporaryDirectory();
            var bundled = Path.Combine(BootstrapFilesBuilder.GetResourcePath(false), "xshell");
            var source = workspace.PathFor("source/xshell");
            foreach (var file in Directory.EnumerateFiles(bundled, "*", SearchOption.AllDirectories)) {
                var target = Path.Combine(source, Path.GetRelativePath(bundled, file));
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                File.Copy(file, target);
            }

            // Verify that only the published execution files accompany the standard artifacts.
            var package = await PackAsync(source, workspace.PathFor("first"));
            Assert.Equal(["bootstrap/index.js", "bootstrap/sw.js", "index.json", "module.zip"],
                Directory.EnumerateFiles(package, "*", SearchOption.AllDirectories)
                    .Select(file => Path.GetRelativePath(package, file).Replace('\\', '/')).Order(StringComparer.Ordinal));
            var files = ReadZipFiles(Path.Combine(package, "module.zip"));
            AssertInventoryMatchesFiles(ReadInventory(ReadModuleDescriptor(package).GetProperty("files")), files);
            foreach (var name in new[] { "favicon.svg", "index.html", "index.js", "sw.js" }) {
                Assert.Equal(File.ReadAllBytes(Path.Combine(BootstrapFilesBuilder.GetTemplatePath(false), name)), files[$"bootstrap/templates/{name}"]);
            }

            // Changing only a canonical template produces a new framework generation.
            File.AppendAllText(Path.Combine(source, "bootstrap", "templates", "index.html"), "\n<!-- changed template -->");
            var changed = await PackAsync(source, workspace.PathFor("second"));
            Assert.NotEqual(Path.GetFileName(package), Path.GetFileName(changed));
        }
        [Fact]
        public async Task XShell_PublishesQueryJavaScriptAndInventoryMetadata() {
            // Verify that XShell publishes query JavaScript and inventory metadata.
            using var workspace = new TemporaryDirectory();
            var source = CreateXShellSource(workspace.PathFor("source/xshell"));
            var output = workspace.PathFor("dist");
            // Package a static Query through the framework's ordinary inventory path.
            const string querySource = """
                export default {
                    contract: { label: "Count", query: { returns: { type: "integer" } } },
                    controller() { return { query() { return 3; } }; }
                };
                """;
            Directory.CreateDirectory(Path.Combine(source, "queries"));
            File.WriteAllText(Path.Combine(source, "queries", "count.js"), querySource);

            var package = await PackAsync(source, output);
            var files = ReadZipFiles(Path.Combine(package, "module.zip"));
            Assert.Equal(querySource, Encoding.UTF8.GetString(files["queries/count.js"]));
            using var descriptor = JsonDocument.Parse(File.ReadAllText(Path.Combine(package, "index.json")));
            var inventory = descriptor.RootElement.GetProperty("files");
            var query = inventory.EnumerateArray().Single(file => file.GetProperty("path").GetString() == "/queries/count.js").GetProperty("resource");
            Assert.Equal("query", query.GetProperty("type").GetString());
            Assert.Equal("Count", query.GetProperty("label").GetString());
        }
        [Fact]
        public async Task Module_LoadsManifestJson() {
            // Verify that module loads manifest JSON.
            using var workspace = new TemporaryDirectory();
            var source = workspace.PathFor("source");
            Directory.CreateDirectory(source);
            File.WriteAllText(Path.Combine(source, "index.json"), $$"""
                { "type": "module", "id": "{{ModuleId}}", "version": "{{ModuleVersion}}" }
                """);

            var package = await PackAsync(source, workspace.PathFor("dist"));

            Assert.True(File.Exists(Path.Combine(package, "index.json")));
        }
        [Fact]
        public async Task XShell_LoadsManifestJson() {
            // Verify that XShell loads manifest JSON.
            using var workspace = new TemporaryDirectory();
            var source = CreateXShellSource(workspace.PathFor("source/xshell"));
            File.Move(Path.Combine(source, "index.jsonc"), Path.Combine(source, "index.json"));

            var package = await PackAsync(source, workspace.PathFor("dist"));

            Assert.True(File.Exists(Path.Combine(package, "index.json")));
        }
        [Fact]
        public async Task Pack_RejectsAnObsoleteNestedFrameworkIndexBeforePublishing() {
            // Reject the former framework shape with a migration diagnostic and leave the destination untouched.
            using var workspace = new TemporaryDirectory();
            var source = CreateXShellSource(workspace.PathFor("source/xshell"));
            File.WriteAllText(Path.Combine(source, "index.jsonc"), $$"""
                { "type": "module", "id": "xshell", "version": "{{XShellVersion}}", "xshell": { "assets": { "basePath": "app:/_assets" } } }
                """);
            var output = workspace.PathFor("dist");

            var error = await Assert.ThrowsAsync<InvalidOperationException>(() => PackAsync(source, output));

            Assert.Contains("Move the framework configuration to the root and repack", error.Message);
            Assert.False(Directory.Exists(output));
        }
        [Fact]
        public async Task FrameworkShapedManifestOutsideXShell_IsRejectedAsModule() {
            // Verify that framework shaped manifest outside XShell is rejected as module.
            using var workspace = new TemporaryDirectory();
            var source = CreateXShellSource(workspace.PathFor("source/framework"));

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => PackAsync(source, workspace.PathFor("dist")));

            Assert.Contains("invalid placement", exception.Message);
        }
        [Fact]
        public async Task ModuleShapedManifestInsideXShell_IsRejectedAsFramework() {
            // Verify that module shaped manifest inside XShell is rejected as framework.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor("source/xshell"));

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => PackAsync(source, workspace.PathFor("dist")));

            Assert.Contains("invalid placement", exception.Message);
        }
        [Theory]
        [InlineData("module.json")]
        [InlineData("module.jsonc")]
        [InlineData("xshell.json")]
        [InlineData("xshell.jsonc")]
        public async Task Pack_RejectsLegacyModuleIndexFilenames(string fileName) {
            // Verify that the pack code rejects legacy manifest filenames.
            using var workspace = new TemporaryDirectory();
            var source = workspace.PathFor("source");
            Directory.CreateDirectory(source);
            File.WriteAllText(Path.Combine(source, fileName), $$"""
                { "type": "module", "id": "{{ModuleId}}", "version": "{{ModuleVersion}}" }
                """);

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => ExecutePackAsync(source, workspace.PathFor("repository")));

            Assert.Contains("No source modules", exception.Message);
        }
        [Fact]
        public async Task Pack_RejectsBothCanonicalManifestFormats() {
            // Verify that the pack code rejects both canonical manifest formats.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor("source"));
            File.WriteAllText(Path.Combine(source, "index.json"), "{}");

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => ExecutePackAsync(source, workspace.PathFor("repository")));

            Assert.Contains("both index.json and index.jsonc", exception.Message);
        }
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task PackageBuilder_PreservesOrderedDependencyMetadata(bool framework) {
            // Verify that package builder preserves ordered dependency metadata.
            using var workspace = new TemporaryDirectory();
            var id = framework ? "xshell" : ModuleId;
            var directory = workspace.PathFor(id);
            var sourcePath = Path.Combine(directory, framework ? "index.json" : "index.jsonc");
            Directory.CreateDirectory(directory);

            // declare dependencies in composition order, with ordinary descriptor fields out of canonical order
            const string definition = """
                { "type": "module", "version": "1.2.3", "dependencies": { "z-base": "module:z-base:^1.0.0", "a-override": "module:a-override:latest" }, "label": "Sample" }
                """;
            var content = $$"""{ "id": "{{id}}", {{definition.Trim()[1..^1]}} }""";
            File.WriteAllText(sourcePath, content);
            var expected = new KeyValuePair<string, string>[] {
                new("z-base", "module:z-base:^1.0.0"), new("a-override", "module:a-override:latest")
            };

            // build a staged generation and read the corresponding development index
            var builder = new PackageBuilder();
            var cancellationToken = TestContext.Current.CancellationToken;
            var source = await builder.ReadSourceAsync(sourcePath, cancellationToken);
            var output = workspace.PathFor("repository");
            var package = await builder.BuildAsync(source, workspace.PathFor("staging"), cancellationToken);
            using var index = JsonDocument.Parse(await new RepositoryIndexBuilder().BuildAsync(workspace.PathFor(""), cancellationToken));
            using var canonical = JsonDocument.Parse(ReadZipFiles(Path.Combine(package.StagedDirectory, "module.zip"))["index.json"]);
            var published = ReadModuleDescriptor(package.StagedDirectory);
            var sourceOwner = source.Configuration;

            // compare authored, development, canonical and published dependency order with the returned metadata
            Assert.Equal(expected, source.Dependencies);
            Assert.Equal(expected, package.Dependencies);
            Assert.Equal(expected.Select(entry => entry.Key), sourceOwner["dependencies"]!.AsObject().Select(entry => entry.Key));
            foreach (var descriptor in new[] { canonical.RootElement, published }) {
                var owner = descriptor;
                Assert.Equal(expected, ReadDependencies(owner.GetProperty("dependencies")));
                Assert.Equal(package.Version, owner.GetProperty("version").GetString());
            }
            Assert.Equal(expected, ReadDependencies(index.RootElement.GetProperty("modules").GetProperty(id).GetProperty("versions")[0].GetProperty("dependencies")));
            Assert.Equal(id, package.Id);
            Assert.Equal("1.2.3", package.Version);
            Assert.Equal(Path.Combine(id, $"1.2.3.{package.Hash}"), package.RelativeDirectory);

            // index actual package metadata and verify the referenced manifest without publishing indexes
            var archivePath = Path.Combine(package.StagedDirectory, "module.zip");
            var archiveBytes = File.ReadAllBytes(archivePath);
            var publishedManifest = Path.Combine(package.StagedDirectory, "index.json");
            var manifestBytes = File.ReadAllBytes(publishedManifest);
            var production = RepositoryIndexBuilder.MergeProduction(null, [package]);
            var productionJson = RepositoryIndexBuilder.CreateJson(production);
            var parsed = RepositoryIndexBuilder.ParseProduction(productionJson);
            var entry = parsed.Modules[id].Last(entry => entry.Version == package.Version);
            using var productionDocument = JsonDocument.Parse(productionJson);
            var url = id + "/" + productionDocument.RootElement.GetProperty("modules").GetProperty(id).GetProperty("versions")[0].GetProperty("version").GetString() + "/index.json";
            var repositoryDirectory = Path.GetDirectoryName(Path.GetDirectoryName(package.StagedDirectory))!;
            var manifestUri = new Uri(new Uri(Path.Combine(repositoryDirectory, "index.json")), url);
            Assert.Equal(publishedManifest, manifestUri.LocalPath);
            Assert.Equal(package.Hash, entry.Hash);
            Assert.Equal(package.ModuleIndexFile.Hash, entry.Files["/index.json"].Hash);
            Assert.Equal(package.ModuleIndexFile.Size, entry.Files["/index.json"].Size);
            Assert.Equal(package.ZipFile.Hash, entry.Files["/module.zip"].Hash);
            Assert.Equal(expected, entry.Dependencies);
            Assert.Equal(archiveBytes, File.ReadAllBytes(archivePath));
            Assert.Equal(manifestBytes, File.ReadAllBytes(publishedManifest));
            AssertPackageFiles(package.StagedDirectory);
            Assert.False(Directory.Exists(output));
        }
        [Fact]
        public async Task RepeatedPack_ReusesImmutableIdentityAndKeepsSiblingLockFile() {
            // Verify that repeated pack reuses immutable identity and keeps sibling lock file.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor("source"));
            var output = workspace.PathFor("dist");

            var first = await PackAsync(source, output);
            var lockPath = workspace.PathFor(".dist.pack.lock");
            Assert.True(File.Exists(lockPath));
            var lockTime = File.GetLastWriteTimeUtc(lockPath);
            var second = await PackAsync(source, output);

            Assert.Equal(first, second);
            Assert.Single(Directory.GetDirectories(Path.Combine(output, ModuleId)));
            Assert.True(File.Exists(lockPath));
            Assert.Equal(lockTime, File.GetLastWriteTimeUtc(lockPath));
            Assert.False(File.Exists(Path.Combine(output, ".pack.lock")));
        }
        [Fact]
        public async Task Identity_IsStableAcrossFileCreationOrderAndOutputDirectories() {
            // Verify that identity is stable across file creation order and output directories.
            using var workspace = new TemporaryDirectory();
            var firstSource = CreateModuleSource(workspace.PathFor("source-a"));
            var secondSource = CreateModuleSource(workspace.PathFor("source-b"), reverseCreationOrder: true);

            var first = await PackAsync(firstSource, workspace.PathFor("dist-a"));
            var second = await PackAsync(secondSource, workspace.PathFor("dist-b"));

            Assert.Equal(Path.GetFileName(first), Path.GetFileName(second));
            Assert.Equal(File.ReadAllBytes(Path.Combine(first, "module.zip")), File.ReadAllBytes(Path.Combine(second, "module.zip")));
        }
        [Fact]
        public async Task ResourceMetadataChange_ChangesPackageIdentity() {
            // Verify that changing resource metadata creates a different package generation.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor("source"));
            var output = workspace.PathFor("dist");
            var first = await PackAsync(source, output);
            File.WriteAllText(Path.Combine(source, "pages", "page.html"),
                "<template><p>pack</p></template><script type=\"module\">export default { contract: { tags: [\"packaging\", \"updated\"] }, meta: { title: \"Pack Page\" } };</script>");

            await ExecutePackAsync(source, output);

            var generations = Directory.GetDirectories(Path.Combine(output, ModuleId));
            var second = Assert.Single(generations);
            Assert.NotEqual(first, second);
            Assert.False(Directory.Exists(first));
            var page = ReadModuleDescriptor(second).GetProperty("files").EnumerateArray()
                .Single(file => file.GetProperty("path").GetString() == "/pages/page.js").GetProperty("resource");
            Assert.Equal("Pack Page", page.GetProperty("title").GetString());
            Assert.Equal(["packaging", "updated"], page.GetProperty("tags").EnumerateArray().Select(tag => tag.GetString()).ToArray());
        }
        [Theory]
        [InlineData("")]
        [InlineData("XDemo")]
        [InlineData("123")]
        [InlineData("x_demo")]
        [InlineData("x.demo")]
        [InlineData("x/demo")]
        [InlineData("x demo")]
        [InlineData("-x-demo")]
        [InlineData("x-demo-")]
        [InlineData("x--demo")]
        [InlineData("café")]
        [InlineData("foo%20bar")]
        public async Task Module_PackRejectsMalformedModuleId(string moduleId) {
            // Verify that module pack rejects malformed module ID.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor("source"), moduleId: moduleId);

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => ExecutePackAsync(source, workspace.PathFor("dist")));

            Assert.Contains("valid root-level id", exception.Message);
        }

        // methods private
        private static string CreateModuleSource(string path, bool reverseCreationOrder = false, string moduleId = ModuleId) {
            // Construct the module source for use by the fixture.
            Directory.CreateDirectory(path);
            var files = new (string Name, string Content)[] {
                ("index.jsonc", $$"""
                    {
                        // authored module metadata
                        "type": "module", "id": "{{moduleId}}", "version": "{{ModuleVersion}}",
                                "label": "Tiny module",
                                "tags": ["sample", "packaging"],
                    }
                    """),
                ("pages/page.html", "<template><p>pack</p></template><script type=\"module\">export default { contract: { tags: [\"packaging\", \"demo\"] }, meta: { title: \"Pack Page\" } };</script>"),
                ("data/value.txt", "value")
            };
            foreach (var file in reverseCreationOrder ? files.Reverse() : files) {
                var target = Path.Combine(path, file.Name);
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                File.WriteAllText(target, file.Content);
            }
            return path;
        }
        private static string CreateXShellSource(string path) {
            // Construct the XShell source for use by the fixture.
            Directory.CreateDirectory(Path.Combine(path, "assets"));
            File.WriteAllText(Path.Combine(path, "index.jsonc"), $$"""
                { "type": "module", "id": "xshell", "version": "{{XShellVersion}}",
                    "resolver": { "esm": { "xshell": { "src": "/xshell.js" } } }, "services": {}, "ui": {} }
                """);
            File.WriteAllText(Path.Combine(path, "assets", "runtime.txt"), "runtime");
            return path;
        }
        private static void WriteBootstrapSource(string descriptor, string package, string version = ModuleVersion) {
            // Declare deployment inputs on the same JSONC index used by ordinary fixtures.
            File.WriteAllText(descriptor, $$"""
                { "type":"module", "id":"{{ModuleId}}", "version":"{{version}}", "description":"Owning module",
                  "package": {{package}} }
                """);
        }
        private static async Task ExecutePackAsync(string source, string output, bool keepGenerations = false) {
            // Run Pack for the default fixture module and return its published generation directory.
            var command = new Pack(new TestEnvironment()) { Source = source, Output = output, KeepGenerations = keepGenerations };
            Assert.Equal(0, await command.ExecuteAsync(TestContext.Current.CancellationToken));
        }
        private static async Task<string> PackAsync(string source, string output) {
            // Run Pack with optional flags and return the single published generation for inspection.
            await ExecutePackAsync(source, output);
            var id = Path.GetFileName(source).Equals("xshell", StringComparison.OrdinalIgnoreCase) ? "xshell" : ModuleId;
            return Assert.Single(Directory.GetDirectories(Path.Combine(output, id)));
        }
        private static JsonElement ReadModuleDescriptor(string package) {
            // Load the published module manifest for the package assertions.
            using var document = JsonDocument.Parse(File.ReadAllText(Path.Combine(package, "index.json")));
            return document.RootElement.Clone();
        }
        private static void AssertPackageFiles(string package) {
            // Require the published package to contain the expected manifest and archive.
            Assert.Equal(["index.json", "module.zip"], Directory.GetFileSystemEntries(package).Select(Path.GetFileName).Order(StringComparer.Ordinal).ToArray());
        }
        private static void AssertPackagePath(string package, string output, string id, string version) {
            // Verify the package was installed under the expected module and version path.
            Assert.Equal(Path.Combine(output, id), Path.GetDirectoryName(package));
            var identity = Path.GetFileName(package);
            Assert.StartsWith(version + ".", identity);
            var hash = identity[(version.Length + 1)..];
            Assert.Matches("^[0-9a-f]{64}$", hash);
        }
        private static Dictionary<string, byte[]> ReadZipFiles(string archivePath) {
            // Read the archive entries for comparisons with the authored files.
            using var archive = ZipFile.OpenRead(archivePath);
            var files = new Dictionary<string, byte[]>(StringComparer.Ordinal);
            foreach (var entry in archive.Entries.Where(entry => entry.Name.Length > 0)) {
                using var stream = entry.Open();
                using var bytes = new MemoryStream();
                stream.CopyTo(bytes);
                files.Add(entry.FullName, bytes.ToArray());
            }
            return files;
        }
        private static KeyValuePair<string, string>[] ReadDependencies(JsonElement dependencies) {
            // Collect dependency identifiers and references from the built descriptor.
            return dependencies.EnumerateObject().Select(entry => new KeyValuePair<string, string>(entry.Name, entry.Value.GetString()!)).ToArray();
        }
        private static FileEntry[] ReadInventory(JsonElement json) {
            // Read generated inventory entries into values that the test can compare.
            return json.EnumerateArray().Select(item => new FileEntry(
                item.GetProperty("path").GetString()!,
                item.GetProperty("size").GetInt64(),
                item.GetProperty("hash").GetString()!
            )).ToArray();
        }
        private static void AssertInventoryMatchesFiles(FileEntry[] inventory, Dictionary<string, byte[]> files) {
            // Compare the generated inventory with the actual archive entries.
            var expectedPaths = files.Keys.Where(path => path != "index.json")
                .Order(StringComparer.Ordinal).Select(path => "/" + path).ToArray();
            Assert.Equal(expectedPaths, inventory.Select(item => item.Path));
            foreach (var item in inventory) {
                Assert.Matches("^/[A-Za-z0-9._/-]+$", item.Path);
                Assert.Matches("^[0-9a-f]{64}$", item.Hash);
                var contents = files[item.Path[1..]];
                Assert.Equal(contents.LongLength, item.Size);
                Assert.Equal(Convert.ToHexString(SHA256.HashData(contents)).ToLowerInvariant(), item.Hash);
            }
        }
    }
}
