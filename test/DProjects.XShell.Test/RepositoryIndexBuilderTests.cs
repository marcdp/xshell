using System.Text.Json;

using DProjects.XShell.Services.Modules;
using DProjects.XShell.Services.Packaging;

namespace DProjects.XShell.Test {
    // Checks development catalog construction, including version discovery, manifest validation, and repository tags.
    public sealed class RepositoryIndexBuilderTests {

        // inner classes
        private sealed class Files : IDisposable {
            public string Root { get; } = Path.Combine(Path.GetTempPath(), "DProjects.XShell.Test", Guid.NewGuid().ToString("N"));

            public string PathFor(string name) {
                // Resolve a fixture path within the temporary workspace.
                return Path.Combine(Root, name.Replace('/', Path.DirectorySeparatorChar));
            }
            public void Write(string name, string content) {
                // Write the write to the temporary fixture workspace.
                var path = PathFor(name);
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                File.WriteAllText(path, content);
            }
            public void Dispose() {
                // Delete the fixture's temporary files when it leaves scope.
                if (Directory.Exists(Root)) Directory.Delete(Root, true);
            }
        }

        // methods
        public static TheoryData<string, string, bool> DependencyRequirements() {
            // Share the reference cases with Bootstrap and schema tests.
            using var fixture = JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "dependency-requirements.json")));
            var cases = new TheoryData<string, string, bool>();
            foreach (var row in fixture.RootElement.EnumerateArray()) {
                cases.Add(row[0].GetString()!, row[1].GetRawText(), row[2].GetString() == "valid");
            }
            return cases;
        }
        [Theory]
        [MemberData(nameof(DependencyRequirements))]
        public async Task DependencyRequirements_AgreeInModuleDevelopmentAndProduction(string id, string referenceJson, bool valid) {
            // Put the same declaration in an authored module and a published Production catalog.
            using var files = new Files();
            var dependencies = $"{{{JsonSerializer.Serialize(id)}:{referenceJson}}}";
            using var declared = JsonDocument.Parse(dependencies);
            files.Write("demo/index.json", $$$"""{"type":"module","id":"demo","version":"1.0.0","dependencies":{{{dependencies}}}}""");
            var hash = new string('a', 64);
            var productionJson = $$$"""
                {
                    "type":"repository",
                    "modules":{
                        "demo":{"versions":{
                            "1.0.0":{
                                "baseUrl":"demo/1.0.0.{{{hash}}}/",
                                "dependencies":{{{dependencies}}},
                                "files":[{"path":"/index.json","size":10,"hash":"{{{hash}}}"},{"path":"/module.zip","size":10,"hash":"{{{hash}}}"}]
                            }
                        }}
                    }
                }
                """;
            var builder = new RepositoryIndexBuilder();
            var token = TestContext.Current.CancellationToken;

            // Check that each path either preserves the reference or reports the invalid declaration.
            if (valid) {
                var expected = new KeyValuePair<string, string>(id, declared.RootElement.GetProperty(id).GetString()!);
                Assert.Equal(expected, Assert.Single(ModuleIndex.ReadDependencies(declared.RootElement, "Module 'demo'")));
                using var development = JsonDocument.Parse(await builder.BuildAsync(files.Root, token));
                var generated = development.RootElement.GetProperty("modules").GetProperty("demo").GetProperty("versions").GetProperty("1.0.0");
                Assert.Equal(expected.Value, generated.GetProperty("dependencies").GetProperty(id).GetString());
                Assert.Equal(expected, Assert.Single(RepositoryIndexBuilder.ParseProduction(productionJson).Modules["demo"]["1.0.0"].Dependencies));
            } else {
                var errors = new[] {
                    Assert.Throws<InvalidOperationException>(() => ModuleIndex.ReadDependencies(declared.RootElement, "Module 'demo'")),
                    await Assert.ThrowsAsync<InvalidOperationException>(() => builder.BuildAsync(files.Root, token)),
                    Assert.Throws<InvalidOperationException>(() => RepositoryIndexBuilder.ParseProduction(productionJson))
                };
                var value = declared.RootElement.GetProperty(id);
                var diagnosticReference = value.ValueKind == JsonValueKind.String ? JsonSerializer.Serialize(value.GetString()) : referenceJson;
                foreach (var error in errors) {
                    Assert.Contains("demo", error.Message);
                    Assert.Contains($"invalid dependency '{id}'", error.Message);
                    Assert.Contains(diagnosticReference, error.Message);
                    Assert.Contains("^major.minor.patch, or ~major.minor.patch", error.Message);
                }
            }
        }
        [Fact]
        public async Task AuthoredMetadata_DistinguishesMissingEmptyAndPartialIndexes() {
            // Read the optional source file without applying defaults until serialization.
            using var files = new Files();
            Directory.CreateDirectory(files.Root);
            var token = TestContext.Current.CancellationToken;
            Assert.Null(await RepositoryIndexBuilder.ReadAuthoredMetadataAsync(files.Root, token));

            files.Write("index.json", """{"type":"repository"}""");
            Assert.Equal(default(RepositoryMetadata), (await RepositoryIndexBuilder.ReadAuthoredMetadataAsync(files.Root, token))!.Value);

            files.Write("index.json", """{ "type": "repository", "label": "", "tags": [] }""");
            var partial = (await RepositoryIndexBuilder.ReadAuthoredMetadataAsync(files.Root, token))!.Value;
            Assert.Equal("", partial.Label);
            Assert.Null(partial.Description);
            Assert.Empty(partial.Tags!);
        }
        [Theory]
        [InlineData("{", "invalid JSON")]
        [InlineData("[]", "must contain an object")]
        [InlineData("{}", "root-level type 'repository'")]
        [InlineData("""{ "type": "Repository" }""", "root-level type 'repository'")]
        [InlineData("""{ "type": "module" }""", "root-level type 'repository'")]
        [InlineData("""{ "label": "first", "label": "second" }""", "invalid JSON")]
        [InlineData("""{ "type": "repository", "id": 123 }""", "'id' must be a string")]
        [InlineData("""{ "type": "repository", "author": null }""", "'author' must be a string")]
        [InlineData("""{ "type": "repository", "tags": "framework" }""", "array of strings")]
        [InlineData("""{ "type": "repository", "tags": [123] }""", "array of strings")]
        [InlineData("""{ "type": "repository", "tags": ["Framework"] }""", "invalid tag")]
        [InlineData("""{ "type": "repository", "tags": ["framework", "framework"] }""", "duplicate tag")]
        [InlineData("""{ "type": "repository", "other": true }""", "unexpected property 'other'")]
        [InlineData("""{ "type": "repository", "modules": {} }""", "unexpected property 'modules'")]
        public async Task AuthoredMetadata_RejectsInvalidIndexes(string json, string message) {
            // Include the path and reason when authored metadata is invalid.
            using var files = new Files();
            files.Write("index.json", json);
            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                RepositoryIndexBuilder.ReadAuthoredMetadataAsync(files.Root, TestContext.Current.CancellationToken));

            Assert.Contains($"Authored repository index '{files.PathFor("index.json")}'", exception.Message);
            Assert.Contains(message, exception.Message);
        }
        [Fact]
        public async Task AuthoredMetadata_RejectsDirectoryInPlaceOfIndex() {
            // Distinguish an occupied index path from a missing file.
            using var files = new Files();
            Directory.CreateDirectory(files.PathFor("index.json"));
            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                RepositoryIndexBuilder.ReadAuthoredMetadataAsync(files.Root, TestContext.Current.CancellationToken));

            Assert.Contains("must be a file within the source repository", exception.Message);
        }
        [Fact]
        public async Task AuthoredMetadata_RejectsSymbolicLinksOutsideTheSourceRoot() {
            // Prevent the metadata reader from following an index to a sibling directory.
            using var files = new Files();
            files.Write("external/index.json", """{ "type": "repository", "label": "Outside" }""");
            var source = Directory.CreateDirectory(files.PathFor("source"));
            try {
                File.CreateSymbolicLink(Path.Combine(source.FullName, "index.json"), files.PathFor("external/index.json"));
            } catch (Exception exception) when (exception is UnauthorizedAccessException or IOException or PlatformNotSupportedException) {
                Assert.Skip($"Symbolic link creation is unavailable: {exception.Message}");
            }

            var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                RepositoryIndexBuilder.ReadAuthoredMetadataAsync(source.FullName, TestContext.Current.CancellationToken));
            Assert.Contains("must be a file within the source repository", error.Message);
        }
        [Fact]
        public async Task EmptyRepository_ProducesEmptyModules() {
            // Verify that empty repository produces empty modules.
            using var files = new Files();
            Directory.CreateDirectory(files.Root);

            using var index = JsonDocument.Parse(await new RepositoryIndexBuilder().BuildAsync(files.Root, TestContext.Current.CancellationToken));

            Assert.Empty(index.RootElement.GetProperty("modules").EnumerateObject());
            Assert.Empty(index.RootElement.GetProperty("tags").EnumerateArray());
        }
        [Fact]
        public void Catalog_PreservesTagOrder() {
            // Verify that catalog preserves tag order.
            var metadata = default(RepositoryMetadata) with { Tags = ["ui", "framework", "utility-2"] };
            using var index = JsonDocument.Parse(RepositoryIndexBuilder.CreateJson(new(metadata, [])));

            Assert.Equal(metadata.Tags, index.RootElement.GetProperty("tags").EnumerateArray().Select(tag => tag.GetString()));
        }
        [Theory]
        [InlineData("UI", "invalid")]
        [InlineData("2d", "invalid")]
        [InlineData("données", "invalid")]
        [InlineData("web ui", "invalid")]
        [InlineData("web_ui", "invalid")]
        [InlineData("web--ui", "invalid")]
        [InlineData("web-", "invalid")]
        [InlineData("web\n", "invalid")]
        [InlineData("", "invalid")]
        [InlineData(null, "invalid")]
        [InlineData("framework", "duplicate")]
        public void Catalog_RejectsInvalidOrDuplicateTags(string? tag, string error) {
            // Verify that catalog rejects invalid or duplicate tags.
            var metadata = default(RepositoryMetadata) with { Tags = ["framework", tag!] };

            var exception = Assert.Throws<InvalidOperationException>(() => RepositoryIndexBuilder.CreateJson(new(metadata, [])));

            Assert.Contains($"Repository metadata 'tags' contains {error} tag", exception.Message);
        }
        [Fact]
        public async Task Builder_IncludesSortedModulesAndFramework() {
            // Verify that builder includes sorted modules and framework.
            using var files = new Files();
            files.Write("x-demo/index.jsonc", "{ \"type\": \"module\", \"id\": \"x-demo\", \"version\": \"1.2.3\" }");
            files.Write("x-filesystem/index.json", "{ \"type\": \"module\", \"id\": \"x-filesystem\", \"version\": \"2.1.0\" }");
            files.Write("xshell/index.jsonc", "{ \"type\": \"module\", \"id\": \"xshell\", \"version\": \"0.9.0\" }");

            using var index = JsonDocument.Parse(await new RepositoryIndexBuilder().BuildAsync(files.Root, TestContext.Current.CancellationToken));
            var modules = index.RootElement.GetProperty("modules");

            Assert.Equal(["x-demo", "x-filesystem", "xshell"], modules.EnumerateObject().Select(item => item.Name));
            foreach (var (id, version) in new[] { ("x-demo", "1.2.3"), ("x-filesystem", "2.1.0"), ("xshell", "0.9.0") }) {
                var generation = Assert.Single(modules.GetProperty(id).GetProperty("versions").EnumerateObject());
                Assert.Equal(version, generation.Name);
                Assert.Equal($"{id}/{version}.dev/", generation.Value.GetProperty("baseUrl").GetString());
                Assert.Equal(JsonValueKind.Null, generation.Value.GetProperty("files").EnumerateArray().Single(file => file.GetProperty("path").GetString() == "/index.json").GetProperty("hash").ValueKind);
                Assert.Empty(generation.Value.GetProperty("dependencies").EnumerateObject());
            }
        }
        [Fact]
        public async Task Builder_AdvertisesModuleWithPrereleaseVersion() {
            // Verify that builder advertises module with prerelease version.
            using var files = new Files();
            files.Write("demo/index.jsonc", "{ \"type\": \"module\", \"id\": \"demo\", \"version\": \"1.0.0-rc.1\" }");

            using var index = JsonDocument.Parse(await new RepositoryIndexBuilder().BuildAsync(files.Root, TestContext.Current.CancellationToken));
            var demo = index.RootElement.GetProperty("modules").GetProperty("demo");

            var generation = Assert.Single(demo.GetProperty("versions").EnumerateObject());
            Assert.Equal("1.0.0-rc.1", generation.Name);
            Assert.Equal("demo/1.0.0-rc.1.dev/", generation.Value.GetProperty("baseUrl").GetString());
        }
        [Fact]
        public async Task Builder_IgnoresDirectoriesWithoutManifestOrValidId() {
            // Verify that builder ignores directories without manifest or valid ID.
            using var files = new Files();
            Directory.CreateDirectory(files.PathFor("empty"));
            files.Write("Invalid_Demo/index.jsonc", "{ \"type\": \"module\", \"id\": \"Invalid_Demo\", \"version\": \"1.0.0\" }");
            files.Write("demo/index.jsonc", "{ \"type\": \"module\", \"id\": \"demo\", \"version\": \"1.0.0\" }");

            using var index = JsonDocument.Parse(await new RepositoryIndexBuilder().BuildAsync(files.Root, TestContext.Current.CancellationToken));

            Assert.Equal(["demo"], index.RootElement.GetProperty("modules").EnumerateObject().Select(item => item.Name));
        }
        [Theory]
        [InlineData("{ invalid", "invalid JSON")]
        [InlineData("{ \"type\": \"module\", \"id\": \"wrong\", \"version\": \"1.0.0\" }", "directory name")]
        [InlineData("""{ "type": "module", "id": "demo", "version": "bad" }""", "semantic version")]
        [InlineData("""{ "type": "module", "id": "demo", "version": "1.0.0", "dependencies": [] }""", "dependencies")]
        public async Task Builder_RejectsMalformedManifest(string manifest, string message) {
            // Verify that builder rejects malformed manifest.
            using var files = new Files();
            files.Write("demo/index.jsonc", manifest);

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                new RepositoryIndexBuilder().BuildAsync(files.Root, TestContext.Current.CancellationToken));

            Assert.Contains(message, exception.Message);
        }
        [Theory]
        [InlineData("xshell", """{"xshell":{}}""", "cannot contain an inner xshell property")]
        [InlineData("xshell", """{"assets":{"url":"https://example.test/zip"}}""", "cannot define assets")]
        [InlineData("xshell", """{"assets":{"hash":"authored"}}""", "cannot define assets")]
        [InlineData("xshell", """{"assets":{"path":"/other"}}""", "cannot define assets")]
        [InlineData("xshell", """{"assets":{"integrity":"authored"}}""", "cannot define assets")]
        [InlineData("demo", """{"assets":{"basePath":"app:/_assets"}}""", "cannot define assets")]
        [InlineData("demo", """{"xshell":{"assets":{"basePath":"app:/_assets"}}}""", "cannot define assets")]
        [InlineData("xshell", """{"assets":{}}""", "cannot define assets")]
        [InlineData("xshell", """{"serviceWorker":{"mappings":[]}}""", "cannot define serviceWorker")]
        [InlineData("demo", """{"xshell":{"serviceWorker":{}}}""", "cannot define serviceWorker")]
        [InlineData("demo", """{"resolver":{}}""", "root-level resolver")]
        [InlineData("demo", """{"services":{}}""", "root-level services")]
        [InlineData("demo", """{"ui":{}}""", "root-level ui")]
        [InlineData("demo", """{"serviceWorker":{}}""", "cannot define serviceWorker")]
        [InlineData("demo", """{"xshell":{"files":[]}}""", "framework-owned metadata")]
        [InlineData("demo", """{"modules":{}}""", "cannot define top-level modules or app")]
        [InlineData("xshell", """{"app":{}}""", "cannot define top-level modules or app")]
        public async Task Builder_RejectsConfigurationOutsideItsOwningDescriptor(string id, string configuration, string diagnostic) {
            // Apply the shared descriptor rules during Development catalog discovery.
            using var files = new Files();
            files.Write(id + "/index.jsonc", $$"""
                { "type": "module", "id": "{{id}}", "version": "1.0.0", {{configuration[1..^1]}} }
                """);

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                new RepositoryIndexBuilder().BuildAsync(files.Root, TestContext.Current.CancellationToken));

            Assert.Contains(diagnostic, exception.Message);
        }
        [Fact]
        public async Task Builder_RejectsAmbiguousManifestFormats() {
            // Verify that builder rejects ambiguous manifest formats.
            using var files = new Files();
            const string manifest = "{ \"type\": \"module\", \"id\": \"demo\", \"version\": \"1.0.0\" }";
            files.Write("demo/index.json", manifest);
            files.Write("demo/index.jsonc", manifest);

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                new RepositoryIndexBuilder().BuildAsync(files.Root, TestContext.Current.CancellationToken));

            Assert.Contains("both index.json and index.jsonc", exception.Message);
        }
    }
}
