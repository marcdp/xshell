using System.Text.Json;

using DProjects.XShell.Services;

namespace DProjects.XShell.Test {
    public sealed class RepositoryIndexBuilderTests {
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
            using var index = JsonDocument.Parse(RepositoryIndexBuilder.CreateJson(["demo"], metadata));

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

            var exception = Assert.Throws<InvalidOperationException>(() => RepositoryIndexBuilder.CreateJson(["demo"], metadata));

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
            Assert.Equal("x-demo/index.json", modules.GetProperty("x-demo").GetProperty("url").GetString());
            Assert.Equal("x-filesystem/index.json", modules.GetProperty("x-filesystem").GetProperty("url").GetString());
            Assert.Equal("xshell/index.json", modules.GetProperty("xshell").GetProperty("url").GetString());
            Assert.All(modules.EnumerateObject(), module => Assert.Equal("url", Assert.Single(module.Value.EnumerateObject()).Name));
        }
        [Fact]
        public async Task Builder_AdvertisesModuleWithPrereleaseVersion() {
            using var files = new Files();
            files.Write("demo/manifest.jsonc", "{ \"modules\": { \"demo\": { \"version\": \"1.0.0-rc.1\" } } }");

            using var index = JsonDocument.Parse(await new RepositoryIndexBuilder().BuildAsync(files.Root, TestContext.Current.CancellationToken));
            var demo = index.RootElement.GetProperty("modules").GetProperty("demo");

            Assert.Equal("demo/index.json", demo.GetProperty("url").GetString());
            Assert.Equal("url", Assert.Single(demo.EnumerateObject()).Name);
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

        [Fact]
        public void CatalogUsesOnlySortedModuleIndexUrls() {
            var modules = new[] { "xshell", "shared", "my-app" };
            var json = RepositoryIndexBuilder.CreateJson(modules);

            Assert.Equal(json, RepositoryIndexBuilder.CreateJson(modules.Reverse()));
            using var index = JsonDocument.Parse(json);
            var entries = index.RootElement.GetProperty("modules");
            Assert.Equal(["my-app", "shared", "xshell"], entries.EnumerateObject().Select(item => item.Name));
            foreach (var entry in entries.EnumerateObject()) {
                var url = Assert.Single(entry.Value.EnumerateObject());
                Assert.Equal("url", url.Name);
                Assert.Equal($"{entry.Name}/index.json", url.Value.GetString());
            }
        }

        private sealed class Files : IDisposable {
            public string Root { get; } = Path.Combine(Path.GetTempPath(), "DProjects.XShell.Test", Guid.NewGuid().ToString("N"));
            public string PathFor(string name) => Path.Combine(Root, name.Replace('/', Path.DirectorySeparatorChar));
            public void Write(string name, string content) {
                var path = PathFor(name);
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                File.WriteAllText(path, content);
            }
            public void Dispose() { if (Directory.Exists(Root)) Directory.Delete(Root, true); }
        }
    }
}
