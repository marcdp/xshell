using System.Text.Json;

using DProjects.XShell.Services.Packaging;

namespace DProjects.XShell.Test {
    public sealed class RepositoryIndexBuilderTests {

        // inner classes
        private sealed class Files : IDisposable {

            // props
            public string Root { get; } = Path.Combine(Path.GetTempPath(), "DProjects.XShell.Test", Guid.NewGuid().ToString("N"));

            // methods
            public string PathFor(string name) => Path.Combine(Root, name.Replace('/', Path.DirectorySeparatorChar));
            public void Write(string name, string content) {
                var path = PathFor(name);
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                File.WriteAllText(path, content);
            }
            public void Dispose() { if (Directory.Exists(Root)) Directory.Delete(Root, true); }
        }

        // methods
        [Fact]
        public async Task EmptyRepository_ProducesEmptyModules() {
            using var files = new Files();
            Directory.CreateDirectory(files.Root);

            using var index = JsonDocument.Parse(await new RepositoryIndexBuilder().BuildAsync(files.Root, TestContext.Current.CancellationToken));

            Assert.Empty(index.RootElement.GetProperty("modules").EnumerateObject());
            Assert.Empty(index.RootElement.GetProperty("tags").EnumerateArray());
        }
        [Fact]
        public void Catalog_PreservesTagOrder() {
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
            var metadata = default(RepositoryMetadata) with { Tags = ["framework", tag!] };

            var exception = Assert.Throws<InvalidOperationException>(() => RepositoryIndexBuilder.CreateJson(new(metadata, [])));

            Assert.Contains($"Repository metadata 'tags' contains {error} tag", exception.Message);
        }
        [Fact]
        public async Task Builder_IncludesSortedModulesAndFramework() {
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
                Assert.Equal($"{id}/{version}.dev/manifest.json", generation.Value.GetProperty("url").GetString());
                Assert.Equal("dev", generation.Value.GetProperty("hash").GetString());
                Assert.Empty(generation.Value.GetProperty("dependencies").EnumerateObject());
            }
        }
        [Fact]
        public async Task Builder_AdvertisesModuleWithPrereleaseVersion() {
            using var files = new Files();
            files.Write("demo/manifest.jsonc", "{ \"modules\": { \"demo\": { \"version\": \"1.0.0-rc.1\" } } }");

            using var index = JsonDocument.Parse(await new RepositoryIndexBuilder().BuildAsync(files.Root, TestContext.Current.CancellationToken));
            var demo = index.RootElement.GetProperty("modules").GetProperty("demo");

            var generation = Assert.Single(demo.GetProperty("versions").EnumerateObject());
            Assert.Equal("1.0.0-rc.1", generation.Name);
            Assert.Equal("demo/1.0.0-rc.1.dev/manifest.json", generation.Value.GetProperty("url").GetString());
        }
        [Fact]
        public async Task Builder_IgnoresDirectoriesWithoutManifestOrValidId() {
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
            using var files = new Files();
            files.Write("demo/manifest.jsonc", manifest);

            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                new RepositoryIndexBuilder().BuildAsync(files.Root, TestContext.Current.CancellationToken));

            Assert.Contains(message, exception.Message);
        }
        [Fact]
        public async Task Builder_RejectsAmbiguousManifestFormats() {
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
