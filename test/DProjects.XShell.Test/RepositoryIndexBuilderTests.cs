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
            Assert.Equal("1.2.3", modules.GetProperty("x-demo").GetProperty("latest").GetString());
            Assert.Equal("2.1.0", modules.GetProperty("x-filesystem").GetProperty("latest").GetString());
            Assert.Equal("0.9.0", modules.GetProperty("xshell").GetProperty("latest").GetString());
        }
        [Fact]
        public async Task PrereleaseOnlyModule_OmitsLatest() {
            using var files = new Files();
            files.Write("demo/manifest.jsonc", "{ \"modules\": { \"demo\": { \"version\": \"1.0.0-rc.1\" } } }");

            using var index = JsonDocument.Parse(await new RepositoryIndexBuilder().BuildAsync(files.Root, TestContext.Current.CancellationToken));
            var demo = index.RootElement.GetProperty("modules").GetProperty("demo");

            Assert.Equal("demo/index.json", demo.GetProperty("url").GetString());
            Assert.False(demo.TryGetProperty("latest", out _));
        }
        [Fact]
        public void CreateJson_UsesHighestStableVersion() {
            using var index = JsonDocument.Parse(RepositoryIndexBuilder.CreateJson([
                new RepositoryIndexBuilder.ModuleInfo("demo", "1.0.0-rc.1"),
                new RepositoryIndexBuilder.ModuleInfo("demo", "1.2.0"),
                new RepositoryIndexBuilder.ModuleInfo("demo", "1.10.0"),
                new RepositoryIndexBuilder.ModuleInfo("demo", "2.0.0-beta.1")
            ]));

            Assert.Equal("1.10.0", index.RootElement.GetProperty("modules").GetProperty("demo").GetProperty("latest").GetString());
        }
        [Fact]
        public async Task Builder_IgnoresDirectoriesWithoutManifestOrValidId() {
            using var files = new Files();
            Directory.CreateDirectory(files.PathFor("empty"));
            files.Write("Demo/manifest.jsonc", "{ \"modules\": { \"Demo\": { \"version\": \"1.0.0\" } } }");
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
        public void Production_EmptyCatalogUsesExistingContract() {
            Assert.Equal(RepositoryIndexBuilder.CreateJson([]), RepositoryIndexBuilder.CreateProductionJson([]));
        }

        [Fact]
        public void Production_CatalogUsesAllSelectedModuleIndexesInOrdinalOrder() {
            // supply the complete state, including the framework and a module untouched by the merge
            var shared = CreateProductionIndex("shared", "1.5.0");
            var framework = CreateProductionIndex("xshell", "0.9.0");
            var app = CreateProductionIndex("my-app", "1.0.0", "1.2.0", "1.10.0", "2.0.0-beta.1", "3.0.0+build.1");
            var complete = new[] { shared, framework, app };
            var json = RepositoryIndexBuilder.CreateProductionJson(complete);

            Assert.Equal(json, RepositoryIndexBuilder.CreateProductionJson(complete.Reverse()));
            using var index = JsonDocument.Parse(json);
            var modules = index.RootElement.GetProperty("modules");
            Assert.Equal(["my-app", "shared", "xshell"], modules.EnumerateObject().Select(item => item.Name));
            Assert.Equal("my-app/index.json", modules.GetProperty("my-app").GetProperty("url").GetString());
            Assert.Equal("1.10.0", modules.GetProperty("my-app").GetProperty("latest").GetString());
            Assert.Equal("1.5.0", modules.GetProperty("shared").GetProperty("latest").GetString());
            Assert.Equal("xshell/index.json", modules.GetProperty("xshell").GetProperty("url").GetString());
            Assert.Equal("0.9.0", modules.GetProperty("xshell").GetProperty("latest").GetString());
        }

        [Theory]
        [InlineData("2.0.0-beta.1")]
        [InlineData("2.0.0+build.1")]
        public void Production_CatalogOmitsLatestForUnselectableVersions(string version) {
            var module = CreateProductionIndex("demo", version);
            using var production = JsonDocument.Parse(RepositoryIndexBuilder.CreateProductionJson([module]));
            Assert.Equal("demo/index.json", production.RootElement.GetProperty("modules").GetProperty("demo").GetProperty("url").GetString());
            Assert.False(production.RootElement.GetProperty("modules").GetProperty("demo").TryGetProperty("latest", out _));

            using var versionIndex = JsonDocument.Parse(ModuleIndexBuilder.CreateProductionJson(module));
            Assert.True(versionIndex.RootElement.GetProperty("versions").TryGetProperty(version, out _));
        }

        [Fact]
        public void Production_LatestComparesUnboundedNumericComponents() {
            const string newer = "1.10000000000000000000000000000.0";
            var module = CreateProductionIndex("demo", "1.9999999999999999999999999999.0", newer);
            using var index = JsonDocument.Parse(RepositoryIndexBuilder.CreateProductionJson([module]));
            Assert.Equal(newer, index.RootElement.GetProperty("modules").GetProperty("demo").GetProperty("latest").GetString());
        }

        [Fact]
        public void Production_RejectsMultipleIndexesForTheSameModule() {
            var first = CreateProductionIndex("demo", "1.0.0");
            var second = CreateProductionIndex("demo", "2.0.0");

            Assert.Contains("Multiple production indexes", Assert.Throws<InvalidOperationException>(() =>
                RepositoryIndexBuilder.CreateProductionJson([first, second])).Message);
        }

        [Fact]
        public void Development_CatalogStillConsidersStableVersionsWithBuildMetadata() {
            using var index = JsonDocument.Parse(RepositoryIndexBuilder.CreateJson([
                new RepositoryIndexBuilder.ModuleInfo("demo", "1.0.0"),
                new RepositoryIndexBuilder.ModuleInfo("demo", "2.0.0+build.1")
            ]));

            Assert.Equal("2.0.0+build.1", index.RootElement.GetProperty("modules").GetProperty("demo").GetProperty("latest").GetString());
        }

        // private members
        private static ProductionModuleIndex CreateProductionIndex(string id, params string[] versions) {
            const string hash = "aaaaaaaaaaaaaaaa";
            return ModuleIndexBuilder.MergeProduction(null, versions.Select(version =>
                new BuiltPackage(id, version, hash, Path.Combine(id, $"{version}.{hash}"),
                    id == "xshell" ? DescriptorKind.XShell : DescriptorKind.Module, [], "private-staging")));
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
