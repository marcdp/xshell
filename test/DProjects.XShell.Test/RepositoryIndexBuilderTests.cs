using System.Text.Json;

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
        [Fact]
        public async Task AuthoredMetadata_DistinguishesMissingEmptyAndPartialIndexes() {
            // Read the optional source file without applying defaults until serialization.
            using var files = new Files();
            Directory.CreateDirectory(files.Root);
            var token = TestContext.Current.CancellationToken;
            Assert.Null(await RepositoryIndexBuilder.ReadAuthoredMetadataAsync(files.Root, token));

            files.Write("index.json", "{}");
            Assert.Equal(default(RepositoryMetadata), (await RepositoryIndexBuilder.ReadAuthoredMetadataAsync(files.Root, token))!.Value);

            files.Write("index.json", """{ "label": "", "tags": [] }""");
            var partial = (await RepositoryIndexBuilder.ReadAuthoredMetadataAsync(files.Root, token))!.Value;
            Assert.Equal("", partial.Label);
            Assert.Null(partial.Description);
            Assert.Empty(partial.Tags!);
        }
        [Theory]
        [InlineData("{", "invalid JSON")]
        [InlineData("[]", "must contain an object")]
        [InlineData("""{ "label": "first", "label": "second" }""", "invalid JSON")]
        [InlineData("""{ "id": 123 }""", "'id' must be a string")]
        [InlineData("""{ "author": null }""", "'author' must be a string")]
        [InlineData("""{ "tags": "framework" }""", "array of strings")]
        [InlineData("""{ "tags": [123] }""", "array of strings")]
        [InlineData("""{ "tags": ["Framework"] }""", "invalid tag")]
        [InlineData("""{ "tags": ["framework", "framework"] }""", "duplicate tag")]
        [InlineData("""{ "other": true }""", "unexpected property 'other'")]
        [InlineData("""{ "modules": {} }""", "unexpected property 'modules'")]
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
            files.Write("external/index.json", """{ "label": "Outside" }""");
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
            files.Write("x-demo/manifest.jsonc", "{ \"modules\": { \"x-demo\": { \"version\": \"1.2.3\" } } }");
            files.Write("x-filesystem/manifest.json", "{ \"modules\": { \"x-filesystem\": { \"version\": \"2.1.0\" } } }");
            files.Write("xshell/manifest.jsonc", "{ \"xshell\": { \"version\": \"0.9.0\" } }");

            using var index = JsonDocument.Parse(await new RepositoryIndexBuilder().BuildAsync(files.Root, TestContext.Current.CancellationToken));
            var modules = index.RootElement.GetProperty("modules");

            Assert.Equal(["x-demo", "x-filesystem", "xshell"], modules.EnumerateObject().Select(item => item.Name));
            foreach (var (id, version) in new[] { ("x-demo", "1.2.3"), ("x-filesystem", "2.1.0"), ("xshell", "0.9.0") }) {
                var generation = Assert.Single(modules.GetProperty(id).GetProperty("versions").EnumerateObject());
                Assert.Equal(version, generation.Name);
                Assert.Equal($"{id}/{version}.dev/", generation.Value.GetProperty("baseUrl").GetString());
                Assert.Equal(JsonValueKind.Null, generation.Value.GetProperty("files").EnumerateArray().Single(file => file.GetProperty("path").GetString() == "/manifest.json").GetProperty("hash").ValueKind);
                Assert.Empty(generation.Value.GetProperty("dependencies").EnumerateObject());
            }
        }
        [Fact]
        public async Task Builder_AdvertisesModuleWithPrereleaseVersion() {
            // Verify that builder advertises module with prerelease version.
            using var files = new Files();
            files.Write("demo/manifest.jsonc", "{ \"modules\": { \"demo\": { \"version\": \"1.0.0-rc.1\" } } }");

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
            files.Write("Invalid_Demo/manifest.jsonc", "{ \"modules\": { \"Invalid_Demo\": { \"version\": \"1.0.0\" } } }");
            files.Write("demo/manifest.jsonc", "{ \"modules\": { \"demo\": { \"version\": \"1.0.0\" } } }");

            using var index = JsonDocument.Parse(await new RepositoryIndexBuilder().BuildAsync(files.Root, TestContext.Current.CancellationToken));

            Assert.Equal(["demo"], index.RootElement.GetProperty("modules").EnumerateObject().Select(item => item.Name));
        }
        [Theory]
        [InlineData("{ invalid", "invalid JSON")]
        [InlineData("{ \"modules\": { \"wrong\": { \"version\": \"1.0.0\" } } }", "directory name")]
        [InlineData("""{ "modules": { "demo": { "version": "bad" } } }""", "semantic version")]
        [InlineData("""{ "modules": { "demo": { "version": "1.0.0", "dependencies": [] } } }""", "dependencies")]
        public async Task Builder_RejectsMalformedManifest(string manifest, string message) {
            // Verify that builder rejects malformed manifest.
            using var files = new Files();
            files.Write("demo/manifest.jsonc", manifest);

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                new RepositoryIndexBuilder().BuildAsync(files.Root, TestContext.Current.CancellationToken));

            Assert.Contains(message, exception.Message);
        }
        [Fact]
        public async Task Builder_RejectsAmbiguousManifestFormats() {
            // Verify that builder rejects ambiguous manifest formats.
            using var files = new Files();
            const string manifest = "{ \"modules\": { \"demo\": { \"version\": \"1.0.0\" } } }";
            files.Write("demo/manifest.json", manifest);
            files.Write("demo/manifest.jsonc", manifest);

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                new RepositoryIndexBuilder().BuildAsync(files.Root, TestContext.Current.CancellationToken));

            Assert.Contains("both manifest.json and manifest.jsonc", exception.Message);
        }
    }
}
