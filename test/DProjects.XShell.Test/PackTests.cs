using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

using DProjects.Commands;
using DProjects.XShell.Commands;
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

            var authoredManifest = File.ReadAllBytes(Path.Combine(source, "manifest.jsonc"));
            var authoredPage = File.ReadAllBytes(Path.Combine(source, "pages", "page.html"));
            var package = await PackAsync(source, output);

            AssertPackagePath(package, output, ModuleId, ModuleVersion);
            AssertPackageFiles(package);
            Assert.Equal(["index.json", ModuleId], Directory.GetFileSystemEntries(output).Select(Path.GetFileName).Order(StringComparer.Ordinal).ToArray());
            Assert.False(File.Exists(Path.Combine(source, "manifest.json")));
            Assert.Equal(authoredManifest, File.ReadAllBytes(Path.Combine(source, "manifest.jsonc")));
            Assert.Equal(authoredPage, File.ReadAllBytes(Path.Combine(source, "pages", "page.html")));
            var files = ReadZipFiles(Path.Combine(package, "module.zip"));
            Assert.Contains("manifest.json", files.Keys);
            Assert.DoesNotContain("manifest.jsonc", files.Keys);
            Assert.Contains("pages/page.js", files.Keys);
            Assert.DoesNotContain("pages/page.html", files.Keys);
            Assert.Contains("templateRenderer:", Encoding.UTF8.GetString(files["pages/page.js"]));
            Assert.Equal("value", Encoding.UTF8.GetString(files["data/value.txt"]));
            using var descriptor = JsonDocument.Parse(File.ReadAllText(Path.Combine(package, "manifest.json")));
            var module = descriptor.RootElement.GetProperty("modules").GetProperty(ModuleId);
            Assert.Equal(ModuleVersion, module.GetProperty("version").GetString());
            Assert.Equal("Tiny module", module.GetProperty("label").GetString());
            Assert.False(module.TryGetProperty("defaults", out _));
            Assert.Equal(["sample", "packaging"], module.GetProperty("tags").EnumerateArray().Select(tag => tag.GetString()).ToArray());
            Assert.Equal("url:./module.zip", module.GetProperty("assets").GetProperty("url").GetString());
            AssertInventoryMatchesFiles(ReadInventory(module.GetProperty("files")), files);
            var page = module.GetProperty("files").EnumerateArray().Single(file => file.GetProperty("path").GetString() == "/pages/page.js").GetProperty("resource");
            Assert.Equal("page", page.GetProperty("type").GetString());
            Assert.Equal("Pack Page", page.GetProperty("title").GetString());
            Assert.Equal(["packaging", "demo"], page.GetProperty("tags").EnumerateArray().Select(tag => tag.GetString()).ToArray());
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
        public async Task RepositoryMetadata_CliPreservesMetadataAcrossPublicationAndGenerationReplacement() {
            // Verify that repository metadata cli preserves metadata across publication and generation replacement.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor("source"));
            var extra = CreateModuleSource(workspace.PathFor("extra"), moduleId: "extra");
            var output = workspace.PathFor("repository");
            var catalogPath = Path.Combine(output, "index.json");

            // Publish a new catalog with all metadata and retain it when a second module is added.
            await RunPackAsync(source, "--id", "xshell-official", "--label", "Official", "--description", "Production modules.",
                "--author", "XShell Team", "--website", "https://example.test", "--icon", "x-module", "--tags", "ui", "--tags=framework");
            var initial = AssertOfficialMetadata().GetProperty("modules").GetProperty(ModuleId);
            await RunPackAsync(extra);
            var modules = AssertOfficialMetadata().GetProperty("modules");
            Assert.Equal(["extra", ModuleId], modules.EnumerateObject().Select(item => item.Name));
            Assert.Equal(initial.GetRawText(), modules.GetProperty(ModuleId).GetRawText());

            // Replace the selected generation at the same version with every metadata flag omitted.
            File.WriteAllText(Path.Combine(source, "data", "value.txt"), "replacement content");
            await RunPackAsync(source);
            var replacementModules = AssertOfficialMetadata().GetProperty("modules");
            var replacement = replacementModules.GetProperty(ModuleId);
            var replacementVersion = Assert.Single(replacement.GetProperty("versions").EnumerateObject());
            Assert.Equal(ModuleVersion, replacementVersion.Name);
            Assert.NotEqual(initial.GetProperty("versions").GetProperty(ModuleVersion).GetProperty("hash").GetString(),
                replacementVersion.Value.GetProperty("hash").GetString());
            Assert.NotEqual(initial.GetProperty("versions").GetProperty(ModuleVersion).GetProperty("integrity").GetString(),
                replacementVersion.Value.GetProperty("integrity").GetString());
            Assert.Equal(modules.GetProperty("extra").GetRawText(), replacementModules.GetProperty("extra").GetRawText());

            // Update and explicitly clear individual metadata fields through the CLI.
            await RunPackAsync(source, "--label", "Stable", "--tags", "stable");
            AssertTags(AssertMetadata("xshell-official", "Stable", "Production modules.", "XShell Team", "https://example.test", "x-module"), "stable");
            await RunPackAsync(source, "--description", "Stable modules.");
            AssertMetadata("xshell-official", "Stable", "Stable modules.", "XShell Team", "https://example.test", "x-module");
            await RunPackAsync(source, "--website", "https://stable.example.test");
            AssertMetadata("xshell-official", "Stable", "Stable modules.", "XShell Team", "https://stable.example.test", "x-module");
            await RunPackAsync(source, "--id", "xshell-stable");
            AssertMetadata("xshell-stable", "Stable", "Stable modules.", "XShell Team", "https://stable.example.test", "x-module");
            await RunPackAsync(source, "--label=");
            AssertMetadata("xshell-stable", "", "Stable modules.", "XShell Team", "https://stable.example.test", "x-module");
            await RunPackAsync(source, "--description", "");
            AssertMetadata("xshell-stable", "", "", "XShell Team", "https://stable.example.test", "x-module");
            await RunPackAsync(source, "--author=", "--website=", "--icon=");
            AssertMetadata("xshell-stable", "", "");
            await RunPackAsync(source, "--id=", "--tags=");
            AssertTags(AssertMetadata("", "", ""));
            Assert.Equal(replacement.GetRawText(), AssertMetadata("", "", "").GetProperty("modules").GetProperty(ModuleId).GetRawText());
            Assert.False(File.Exists(Path.Combine(output, ModuleId, "index.json")));

            async Task RunPackAsync(string input, params string[] flags) {
                // Execute Pack against the fixture source and require a successful exit.
                Assert.Equal(0, await Program.Main(["pack", input, output, .. flags]));
            }
            JsonElement AssertOfficialMetadata() {
                // Check that the official catalog's published identity and presentation metadata match the fixture.
                var catalog = AssertMetadata("xshell-official", "Official", "Production modules.", "XShell Team", "https://example.test", "x-module");
                AssertTags(catalog, "ui", "framework");
                return catalog;
            }
            JsonElement AssertMetadata(string id, string label, string description, string author = "", string website = "", string icon = "") {
                // Compare the resource metadata and its properties with the expected descriptor.
                using var document = JsonDocument.Parse(File.ReadAllText(catalogPath));
                var root = document.RootElement;
                Assert.Equal(id, root.GetProperty("id").GetString());
                Assert.Equal(label, root.GetProperty("label").GetString());
                Assert.Equal(description, root.GetProperty("description").GetString());
                Assert.Equal(author, root.GetProperty("author").GetString());
                Assert.Equal(website, root.GetProperty("website").GetString());
                Assert.Equal(icon, root.GetProperty("icon").GetString());
                return root.Clone();
            }
            static void AssertTags(JsonElement catalog, params string[] tags) {
                // Compare the catalog's tag sequence with the fixture's expected order.
                Assert.Equal(tags, catalog.GetProperty("tags").EnumerateArray().Select(tag => tag.GetString()));
            }
        }
        [Theory]
        [InlineData("--tags=UI", "invalid")]
        [InlineData("--tags=framework", "duplicate")]
        [InlineData("--tags=", "invalid")]
        public async Task RepositoryTags_CliRejectsInvalidValuesWithoutPublishing(string flag, string error) {
            // Verify that repository tags cli rejects invalid values without publishing.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor("source"));
            var output = workspace.PathFor("repository");

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => Program.Main(["pack", source, output, "--tags=framework", flag]));

            Assert.Contains($"{error} tag", exception.Message);
            Assert.False(Directory.Exists(output));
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
                File.WriteAllText(Path.Combine(source, "manifest.jsonc"), $$"""
                    { "xshell": {
                        "version": "{{XShellVersion}}", "label": "XShell", "description": "Core runtime.",
                        "tags": ["framework", "runtime"], "icon": "x-xshell"
                    } }
                    """);
            }

            var package = await PackAsync(source, output);

            AssertPackagePath(package, output, "xshell", XShellVersion);
            AssertPackageFiles(package);
            var files = ReadZipFiles(Path.Combine(package, "module.zip"));
            Assert.Equal(["assets/runtime.txt", "manifest.json"], files.Keys.Order(StringComparer.Ordinal).ToArray());
            Assert.Equal("runtime", Encoding.UTF8.GetString(files["assets/runtime.txt"]));
            using var descriptor = JsonDocument.Parse(File.ReadAllText(Path.Combine(package, "manifest.json")));
            var xshell = descriptor.RootElement.GetProperty("xshell");
            Assert.Equal("url:./module.zip", xshell.GetProperty("assets").GetProperty("url").GetString());
            AssertInventoryMatchesFiles(ReadInventory(xshell.GetProperty("files")), files);

            // Verify the published and archived descriptors preserve the authored metadata.
            using var archivedDescriptor = JsonDocument.Parse(files["manifest.json"]);
            foreach (var framework in new[] { xshell, archivedDescriptor.RootElement.GetProperty("xshell") }) {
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
            using var descriptor = JsonDocument.Parse(File.ReadAllText(Path.Combine(package, "manifest.json")));
            var inventory = descriptor.RootElement.GetProperty("xshell").GetProperty("files");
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
            File.WriteAllText(Path.Combine(source, "manifest.json"), $$"""
                { "modules": { "{{ModuleId}}": { "version": "{{ModuleVersion}}" } } }
                """);

            var package = await PackAsync(source, workspace.PathFor("dist"));

            Assert.True(File.Exists(Path.Combine(package, "manifest.json")));
        }
        [Fact]
        public async Task XShell_LoadsManifestJson() {
            // Verify that XShell loads manifest JSON.
            using var workspace = new TemporaryDirectory();
            var source = CreateXShellSource(workspace.PathFor("source/xshell"));
            File.Move(Path.Combine(source, "manifest.jsonc"), Path.Combine(source, "manifest.json"));

            var package = await PackAsync(source, workspace.PathFor("dist"));

            Assert.True(File.Exists(Path.Combine(package, "manifest.json")));
        }
        [Theory]
        [InlineData("xshell/manifest.json", "XShell")]
        [InlineData("xshell/manifest.jsonc", "XShell")]
        [InlineData("customers/manifest.jsonc", "Module")]
        [InlineData("app/manifest.jsonc", "Module")]
        [InlineData("XShElL/manifest.jsonc", "XShell")]
        public void DescriptorClassifier_UsesImmediateParentDirectory(string path, string expected) {
            // Verify that descriptor classifier uses immediate parent directory.
            Assert.Equal(expected, DescriptorClassifier.GetKind(path).ToString());
        }
        [Fact]
        public async Task FrameworkShapedManifestOutsideXShell_IsRejectedAsModule() {
            // Verify that framework shaped manifest outside XShell is rejected as module.
            using var workspace = new TemporaryDirectory();
            var source = CreateXShellSource(workspace.PathFor("source/framework"));

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => PackAsync(source, workspace.PathFor("dist")));

            Assert.Contains("must contain a modules object", exception.Message);
        }
        [Fact]
        public async Task ModuleShapedManifestInsideXShell_IsRejectedAsFramework() {
            // Verify that module shaped manifest inside XShell is rejected as framework.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor("source/xshell"));

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => PackAsync(source, workspace.PathFor("dist")));

            Assert.Contains("must contain an xshell object", exception.Message);
        }
        [Theory]
        [InlineData("module.json")]
        [InlineData("module.jsonc")]
        [InlineData("xshell.json")]
        [InlineData("xshell.jsonc")]
        public async Task Pack_RejectsLegacyManifestFilenames(string fileName) {
            // Verify that the pack code rejects legacy manifest filenames.
            using var workspace = new TemporaryDirectory();
            var source = workspace.PathFor("source");
            Directory.CreateDirectory(source);
            File.WriteAllText(Path.Combine(source, fileName), $$"""
                { "modules": { "{{ModuleId}}": { "version": "{{ModuleVersion}}" } } }
                """);

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => ExecutePackAsync(source, workspace.PathFor("repository")));

            Assert.Contains("No source modules", exception.Message);
        }
        [Fact]
        public async Task Pack_RejectsBothCanonicalManifestFormats() {
            // Verify that the pack code rejects both canonical manifest formats.
            using var workspace = new TemporaryDirectory();
            var source = CreateModuleSource(workspace.PathFor("source"));
            File.WriteAllText(Path.Combine(source, "manifest.json"), "{}");

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => ExecutePackAsync(source, workspace.PathFor("repository")));

            Assert.Contains("both manifest.json and manifest.jsonc", exception.Message);
        }
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task PackageBuilder_PreservesOrderedDependencyMetadata(bool framework) {
            // Verify that package builder preserves ordered dependency metadata.
            using var workspace = new TemporaryDirectory();
            var kind = framework ? DescriptorKind.XShell : DescriptorKind.Module;
            var id = kind == DescriptorKind.XShell ? "xshell" : ModuleId;
            var directory = workspace.PathFor(id);
            var sourcePath = Path.Combine(directory, kind == DescriptorKind.XShell ? "manifest.json" : "manifest.jsonc");
            Directory.CreateDirectory(directory);

            // declare dependencies in composition order, with ordinary descriptor fields out of canonical order
            const string definition = """
                { "version": "1.2.3", "dependencies": { "z-base": "module:z-base:^1.0.0", "a-override": "module:a-override:latest" }, "label": "Sample" }
                """;
            var content = kind == DescriptorKind.XShell ? $$"""{ "xshell": {{definition}} }""" : $$"""{ "modules": { "{{id}}": {{definition}} } }""";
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
            using var canonical = JsonDocument.Parse(ReadZipFiles(Path.Combine(package.StagedDirectory, "module.zip"))["manifest.json"]);
            var published = ReadModuleDescriptor(package.StagedDirectory);
            var sourceOwner = kind == DescriptorKind.XShell ? source.Configuration["xshell"]! : source.Configuration["modules"]![id]!;

            // compare authored, development, canonical and published dependency order with the returned metadata
            Assert.Equal(expected, source.Dependencies);
            Assert.Equal(expected, package.Dependencies);
            Assert.Equal(expected.Select(entry => entry.Key), sourceOwner["dependencies"]!.AsObject().Select(entry => entry.Key));
            foreach (var descriptor in new[] { canonical.RootElement, published }) {
                var owner = kind == DescriptorKind.XShell ? descriptor.GetProperty("xshell") : descriptor.GetProperty("modules").GetProperty(id);
                Assert.Equal(expected, ReadDependencies(owner.GetProperty("dependencies")));
                Assert.Equal(package.Version, owner.GetProperty("version").GetString());
            }
            Assert.Equal(expected, ReadDependencies(index.RootElement.GetProperty("modules").GetProperty(id).GetProperty("versions").GetProperty(package.Version).GetProperty("dependencies")));
            Assert.Equal(id, package.Id);
            Assert.Equal(kind, package.Kind);
            Assert.Equal("1.2.3", package.Version);
            Assert.Equal(Path.Combine(id, $"1.2.3.{package.Hash}"), package.RelativeDirectory);

            // index actual package metadata and verify the referenced manifest without publishing indexes
            var archivePath = Path.Combine(package.StagedDirectory, "module.zip");
            var archiveBytes = File.ReadAllBytes(archivePath);
            var publishedManifest = Path.Combine(package.StagedDirectory, "manifest.json");
            var manifestBytes = File.ReadAllBytes(publishedManifest);
            var production = RepositoryIndexBuilder.MergeProduction(null, [package]);
            var productionJson = RepositoryIndexBuilder.CreateJson(production);
            var parsed = RepositoryIndexBuilder.ParseProduction(productionJson);
            var entry = parsed.Modules[id][package.Version];
            using var productionDocument = JsonDocument.Parse(productionJson);
            var url = productionDocument.RootElement.GetProperty("modules").GetProperty(id).GetProperty("versions").GetProperty(package.Version).GetProperty("url").GetString()!;
            var repositoryDirectory = Path.GetDirectoryName(Path.GetDirectoryName(package.StagedDirectory))!;
            var manifestUri = new Uri(new Uri(Path.Combine(repositoryDirectory, "index.json")), url);
            Assert.Equal(publishedManifest, manifestUri.LocalPath);
            Assert.Equal(package.Hash, entry.Hash);
            Assert.Equal(package.ManifestIntegrity, entry.Integrity);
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
            var page = ReadModuleDescriptor(second).GetProperty("modules").GetProperty(ModuleId).GetProperty("files").EnumerateArray()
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

            Assert.Contains("Invalid or reserved module id", exception.Message);
        }

        // methods private
        private static string CreateModuleSource(string path, bool reverseCreationOrder = false, string moduleId = ModuleId) {
            // Construct the module source for use by the fixture.
            Directory.CreateDirectory(path);
            var files = new (string Name, string Content)[] {
                ("manifest.jsonc", $$"""
                    {
                        // authored module metadata
                        "modules": {
                            "{{moduleId}}": {
                                "version": "{{ModuleVersion}}",
                                "label": "Tiny module",
                                "tags": ["sample", "packaging"],
                            }
                        },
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
            File.WriteAllText(Path.Combine(path, "manifest.jsonc"), $$"""
                { "xshell": { "version": "{{XShellVersion}}" } }
                """);
            File.WriteAllText(Path.Combine(path, "assets", "runtime.txt"), "runtime");
            return path;
        }
        private static async Task ExecutePackAsync(string source, string output) {
            // Run Pack for the default fixture module and return its published generation directory.
            var command = new Pack(new TestEnvironment()) { Source = source, Output = output };
            Assert.Equal(0, await command.ExecuteAsync(TestContext.Current.CancellationToken));
        }
        private static async Task<string> PackAsync(string source, string output) {
            // Run Pack with optional flags and return the single published generation for inspection.
            await ExecutePackAsync(source, output);
            var id = DescriptorClassifier.GetKind(File.Exists(Path.Combine(source, "manifest.json")) ?
                Path.Combine(source, "manifest.json") : Path.Combine(source, "manifest.jsonc")) == DescriptorKind.XShell ? "xshell" : ModuleId;
            return Assert.Single(Directory.GetDirectories(Path.Combine(output, id)));
        }
        private static JsonElement ReadModuleDescriptor(string package) {
            // Load the published module manifest for the package assertions.
            using var document = JsonDocument.Parse(File.ReadAllText(Path.Combine(package, "manifest.json")));
            return document.RootElement.Clone();
        }
        private static void AssertPackageFiles(string package) {
            // Require the published package to contain the expected manifest and archive.
            Assert.Equal(["manifest.json", "module.zip"], Directory.GetFileSystemEntries(package).Select(Path.GetFileName).Order(StringComparer.Ordinal).ToArray());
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
            var expectedPaths = files.Keys.Where(path => path != "manifest.json")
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
