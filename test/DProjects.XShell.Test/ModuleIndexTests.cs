using System.Text.Json;
using DProjects.XShell.Services;

namespace DProjects.XShell.Test {
    public sealed class ModuleIndexTests {
        [Theory]
        [InlineData("manifest.json")]
        [InlineData("manifest.jsonc")]
        public async Task Builder_PreservesDirectDependencies(string fileName) {
            using var files = new Files();
            files.Write("demo/" + fileName, """
                // direct dependencies only
                { "modules": {
                    "demo": { "version": "0.9.0", "dependencies": { "xshell": "module:xshell:*", "x": "module:x:^1" } },
                    "x": { "configUrl": "url:../x/manifest.jsonc" }
                }, }
                """);

            using var index = JsonDocument.Parse(await new ModuleIndexBuilder().BuildAsync(files.PathFor("demo/" + fileName), TestContext.Current.CancellationToken));

            Assert.Equal("demo", index.RootElement.GetProperty("module").GetString());
            var generation = index.RootElement.GetProperty("versions").GetProperty("0.9.0");
            Assert.Equal("0.9.0.dev/manifest.json", generation.GetProperty("url").GetString());
            Assert.False(generation.TryGetProperty("hash", out _));
            Assert.False(generation.TryGetProperty("path", out _));
            Assert.Equal(["dependencies", "url"], generation.EnumerateObject().Select(property => property.Name).OrderBy(name => name));
            Assert.Equal("module:xshell:*", generation.GetProperty("dependencies").GetProperty("xshell").GetString());
            Assert.Equal("module:x:^1", generation.GetProperty("dependencies").GetProperty("x").GetString());
            Assert.Equal(2, generation.GetProperty("dependencies").EnumerateObject().Count());
        }
        [Fact]
        public async Task Builder_FrameworkAndEmptyDependencies() {
            using var files = new Files();
            files.Write("xshell/manifest.jsonc", "{ \"xshell\": { \"version\": \"0.9.0\" } }");
            using var index = JsonDocument.Parse(await new ModuleIndexBuilder().BuildAsync(files.PathFor("xshell/manifest.jsonc"), TestContext.Current.CancellationToken));
            Assert.Equal("xshell", index.RootElement.GetProperty("module").GetString());
            Assert.Empty(index.RootElement.GetProperty("versions").GetProperty("0.9.0").GetProperty("dependencies").EnumerateObject());
        }
        [Fact]
        public async Task Builder_FrameworkPreservesDirectDependencies() {
            using var files = new Files();
            files.Write("xshell/manifest.json", "{ \"xshell\": { \"version\": \"1.0.0-rc.1\", \"dependencies\": { \"tools\": \"module:tools:*\" } } }");
            using var index = JsonDocument.Parse(await new ModuleIndexBuilder().BuildAsync(files.PathFor("xshell/manifest.json"), TestContext.Current.CancellationToken));
            Assert.Equal("module:tools:*", index.RootElement.GetProperty("versions").GetProperty("1.0.0-rc.1").GetProperty("dependencies").GetProperty("tools").GetString());
        }
        [Theory]
        [InlineData("{ \"modules\": { \"demo\": {} } }", "semantic version")]
        [InlineData("{ \"modules\": { \"demo\": { \"version\": \"bad\" } } }", "semantic version")]
        [InlineData("{ \"modules\": { \"demo\": { \"version\": \"0.9.0\" }, \"other\": {} } }", "exactly one")]
        [InlineData("{ \"modules\": { \"other\": { \"version\": \"0.9.0\" } } }", "directory name")]
        [InlineData("{ \"modules\": { \"demo\": { \"version\": \"0.9.0\", \"dependencies\": [] } } }", "dependencies")]
        public async Task Builder_RejectsInvalidManifest(string source, string message) {
            using var files = new Files();
            files.Write("demo/manifest.json", source);
            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => new ModuleIndexBuilder().BuildAsync(files.PathFor("demo/manifest.json"), TestContext.Current.CancellationToken));
            Assert.Contains(message, exception.Message);
        }
        [Theory]
        [InlineData("demo\n", "1.0.0", "valid or reserved module id")]
        [InlineData("demo", "1.0.0\n", "semantic version")]
        public async Task Builder_RejectsAuthoredIdentitiesWithTrailingNewlines(string id, string version, string message) {
            using var files = new Files();
            files.Write("demo/manifest.json", JsonSerializer.Serialize(new { modules = new Dictionary<string, object> { [id] = new { version } } }));
            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                new ModuleIndexBuilder().BuildAsync(files.PathFor("demo/manifest.json"), TestContext.Current.CancellationToken));
            Assert.Contains(id.EndsWith('\n') ? "directory name" : message, exception.Message);
        }

        [Theory]
        [InlineData("2.0.0-beta.1")]
        [InlineData("2.0.0+build.1")]
        public void Production_RetainsValidPrereleaseAndBuildMetadataVersions(string version) {
            var index = ModuleIndexBuilder.MergeProduction(null, [CreatePackage("demo", version, FirstHash)]);
            var parsed = ModuleIndexBuilder.ParseProduction(ModuleIndexBuilder.CreateProductionJson(index), "demo");
            Assert.Equal(version, Assert.Single(parsed.Versions).Key);
        }
        [Fact]
        public async Task Builder_RejectsAmbiguousFormats() {
            using var files = new Files();
            const string source = "{ \"modules\": { \"demo\": { \"version\": \"0.9.0\" } } }";
            files.Write("demo/manifest.json", source);
            files.Write("demo/manifest.jsonc", source);
            var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => new ModuleIndexBuilder().BuildAsync(files.PathFor("demo/manifest.json"), TestContext.Current.CancellationToken));
            Assert.Contains("both manifest.json and manifest.jsonc", exception.Message);
        }
        [Theory]
        [InlineData("x")]
        [InlineData("x-demo")]
        [InlineData("x-filesystem")]
        [InlineData("xshell-docs")]
        public async Task Builder_AcceptsCanonicalModuleIds(string id) {
            using var files = new Files();
            files.Write(id + "/manifest.jsonc", $$"""{ "modules": { "{{id}}": { "version": "0.9.0" } } }""");
            using var index = JsonDocument.Parse(await new ModuleIndexBuilder().BuildAsync(files.PathFor(id + "/manifest.jsonc"), TestContext.Current.CancellationToken));
            Assert.Equal(id, index.RootElement.GetProperty("module").GetString());
        }
        [Theory]
        [InlineData("Demo")]
        [InlineData("demo_one")]
        [InlineData("1demo")]
        [InlineData("demo--one")]
        [InlineData("demo.one")]
        [InlineData("xshell")]
        public async Task Builder_RejectsNoncanonicalLocalIds(string id) {
            using var files = new Files();
            files.Write(id + "/manifest.jsonc", $$"""{ "modules": { "{{id}}": { "version": "0.9.0" } } }""");
            await Assert.ThrowsAsync<InvalidOperationException>(() => new ModuleIndexBuilder().BuildAsync(files.PathFor(id + "/manifest.jsonc"), TestContext.Current.CancellationToken));
        }
        [Theory]
        [InlineData("Demo")]
        [InlineData("demo_one")]
        [InlineData("1demo")]
        [InlineData("demo--one")]
        public async Task Builder_RejectsNoncanonicalDependencyIds(string id) {
            using var files = new Files();
            files.Write("demo/manifest.jsonc", $$"""{ "modules": { "demo": { "version": "0.9.0", "dependencies": { "{{id}}": "module:x:*" } } } }""");
            await Assert.ThrowsAsync<InvalidOperationException>(() => new ModuleIndexBuilder().BuildAsync(files.PathFor("demo/manifest.jsonc"), TestContext.Current.CancellationToken));
        }
        [Theory]
        [InlineData("demo")]
        [InlineData("xshell")]
        public void Production_UsesTheSameRelativeEntryFormatForModulesAndFramework(string module) {
            var package = CreatePackage(module, "0.9.0", FirstHash);
            var index = ModuleIndexBuilder.MergeProduction(null, [package]);
            var json = ModuleIndexBuilder.CreateProductionJson(index);

            using var document = JsonDocument.Parse(json);
            Assert.Equal(["module", "versions"], document.RootElement.EnumerateObject().Select(property => property.Name));
            Assert.Equal(module, document.RootElement.GetProperty("module").GetString());
            var entry = Assert.Single(document.RootElement.GetProperty("versions").EnumerateObject());
            Assert.Equal("0.9.0", entry.Name);
            Assert.Equal(["url", "hash", "dependencies"], entry.Value.EnumerateObject().Select(property => property.Name));
            Assert.Equal($"0.9.0.{FirstHash}/manifest.json", entry.Value.GetProperty("url").GetString());
            Assert.Equal(FirstHash, entry.Value.GetProperty("hash").GetString());
            Assert.Empty(entry.Value.GetProperty("dependencies").EnumerateObject());
            Assert.Equal(json, ModuleIndexBuilder.CreateProductionJson(ModuleIndexBuilder.ParseProduction(json, module)));
        }

        [Fact]
        public void Production_MergesSelectionsAndPreservesOrderedDependencies() {
            var original = CreatePackage("demo", "1.0.0", FirstHash, Dependencies);
            var newest = CreatePackage("demo", "2.0.0", FirstHash);
            var existing = ModuleIndexBuilder.MergeProduction(null, [newest, original]);
            var json = ModuleIndexBuilder.CreateProductionJson(existing);
            var parsed = ModuleIndexBuilder.ParseProduction(json, "demo");

            // package enumeration order has no effect, and a repeated merge retains the existing entry
            Assert.Equal(json, ModuleIndexBuilder.CreateProductionJson(ModuleIndexBuilder.MergeProduction(null, [original, newest])));
            Assert.Equal(["1.0.0", "2.0.0"], parsed.Versions.Keys);
            Assert.Equal(Dependencies, parsed.Versions["1.0.0"].Dependencies);
            var repeated = ModuleIndexBuilder.MergeProduction(parsed, [original]);
            Assert.Same(parsed.Versions["1.0.0"], repeated.Versions["1.0.0"]);
            Assert.Equal(json, ModuleIndexBuilder.CreateProductionJson(repeated));

            // a new hash selects the replacement and an older version adds a separate selection
            var older = CreatePackage("demo", "0.9.0", FirstHash);
            var replacement = CreatePackage("demo", "1.0.0", SecondHash, Dependencies.Reverse().ToArray());
            var merged = ModuleIndexBuilder.MergeProduction(parsed, [replacement, older]);
            var roundTrip = ModuleIndexBuilder.ParseProduction(ModuleIndexBuilder.CreateProductionJson(merged), "demo");
            Assert.Equal(["0.9.0", "1.0.0", "2.0.0"], roundTrip.Versions.Keys);
            Assert.Equal(SecondHash, roundTrip.Versions["1.0.0"].Hash);
            using var serialized = JsonDocument.Parse(ModuleIndexBuilder.CreateProductionJson(roundTrip));
            Assert.Equal($"1.0.0.{SecondHash}/manifest.json", serialized.RootElement.GetProperty("versions").GetProperty("1.0.0").GetProperty("url").GetString());
            Assert.Equal(Dependencies.Reverse(), roundTrip.Versions["1.0.0"].Dependencies);
            Assert.Same(parsed.Versions["2.0.0"], merged.Versions["2.0.0"]);
            Assert.Equal(json, ModuleIndexBuilder.CreateProductionJson(parsed));
        }

        [Fact]
        public void Production_RejectsAmbiguousSelectionsAndConflictingMetadata() {
            var original = CreatePackage("demo", "1.0.0", FirstHash, Dependencies);
            var other = CreatePackage("demo", "1.0.0", SecondHash);

            Assert.Contains("Competing package selections", Assert.Throws<InvalidOperationException>(() =>
                ModuleIndexBuilder.MergeProduction(null, [original, other])).Message);
            Assert.Contains("Competing package selections", Assert.Throws<InvalidOperationException>(() =>
                ModuleIndexBuilder.MergeProduction(null, [original, original])).Message);
            Assert.Contains("does not belong", Assert.Throws<InvalidOperationException>(() =>
                ModuleIndexBuilder.MergeProduction(null, [original, CreatePackage("xshell", "1.0.0", FirstHash)])).Message);

            var existing = ModuleIndexBuilder.MergeProduction(null, [original]);
            foreach (var conflicting in new IReadOnlyList<KeyValuePair<string, string>>[] { Dependencies.Reverse().ToArray(), [] }) {
                var exception = Assert.Throws<InvalidOperationException>(() =>
                    ModuleIndexBuilder.MergeProduction(existing, [original with { Dependencies = conflicting }]));
                Assert.Contains("Conflicting metadata", exception.Message);
            }
            Assert.Equal(Dependencies, existing.Versions["1.0.0"].Dependencies);
        }

        [Theory]
        [InlineData("Demo", "1.0.0", FirstHash, "module id")]
        [InlineData("demo\n", "1.0.0", FirstHash, "module id")]
        [InlineData("demo", "01.0.0", FirstHash, "semantic version")]
        [InlineData("demo", "1.0.0\n", FirstHash, "semantic version")]
        [InlineData("demo", "1.0.0", "AAAAAAAAAAAAAAAA", "lowercase hexadecimal hash")]
        [InlineData("demo", "1.0.0", "abc", "lowercase hexadecimal hash")]
        public void Production_RejectsInvalidPackageIdentity(string module, string version, string hash, string message) {
            var exception = Assert.Throws<InvalidOperationException>(() =>
                ModuleIndexBuilder.MergeProduction(null, [CreatePackage(module, version, hash)]));

            Assert.Contains(message, exception.Message);
        }

        [Fact]
        public void Production_RejectsInconsistentPackageMetadata() {
            var package = CreatePackage("demo", "1.0.0", FirstHash);
            var invalid = new[] {
                (package with { Dependencies = [Dependencies[0], Dependencies[0]] }, "repeats dependency"),
                (package with { Dependencies = [new("Demo", "module:demo:latest")] }, "invalid dependency"),
                (package with { Dependencies = [new("demo", " ")] }, "invalid dependency")
            };
            foreach (var (candidate, message) in invalid) {
                Assert.Contains(message, Assert.Throws<InvalidOperationException>(() => ModuleIndexBuilder.MergeProduction(null, [candidate])).Message);
            }
        }

        [Theory]
        [InlineData("{}", "module")]
        [InlineData("[]", "contain an object")]
        [InlineData("""{"module":"Demo","versions":{}}""", "module id")]
        [InlineData("""{"module":"other","versions":{}}""", "different module")]
        [InlineData("""{"module":"demo","versions":[]}""", "versions")]
        [InlineData("""{"module":"demo","versions":{"1.0.0":{}}}""", "url")]
        [InlineData("""{"module":"demo","versions":{"1.0.0":{"url":"1.0.0.aaaaaaaaaaaaaaaa/manifest.json","dependencies":{}}}}""", "hash")]
        [InlineData("""{"module":"demo","versions":{"1.0.0":{"url":"1.0.0.aaaaaaaaaaaaaaaa/manifest.json","hash":"aaaaaaaaaaaaaaaa"}}}""", "dependencies")]
        [InlineData("""{"module":"demo","versions":{"bad":{"url":"bad.aaaaaaaaaaaaaaaa/manifest.json","hash":"aaaaaaaaaaaaaaaa","dependencies":{}}}}""", "semantic version")]
        [InlineData("""{"module":"demo","versions":{"1.0.0":{"url":"1.0.0.bad/manifest.json","hash":"bad","dependencies":{}}}}""", "hexadecimal hash")]
        [InlineData("""{"module":"demo","versions":{"1.0.0":{"url":"1.0.0.aaaaaaaaaaaaaaaa/manifest.json","hash":"aaaaaaaaaaaaaaaa","dependencies":{"x":[]}}}}""", "invalid dependency")]
        [InlineData("""{"module":"demo","versions":{},"updatedAt":"2026-01-01"}""", "unexpected properties")]
        [InlineData("""{"module":"demo","module":"demo","versions":{}}""", "invalid JSON")]
        [InlineData("""{"module":"demo","versions":{"1.0.0":{},"1.0.0":{}}}""", "invalid JSON")]
        [InlineData("""{"module":"demo","versions":{"1.0.0":{"url":"one","url":"two","hash":"aaaaaaaaaaaaaaaa","dependencies":{}}}}""", "invalid JSON")]
        [InlineData("""{"module":"demo","versions":{"1.0.0":{"url":"1.0.0.aaaaaaaaaaaaaaaa/manifest.json","hash":"aaaaaaaaaaaaaaaa","dependencies":{"x":"one","x":"two"}}}}""", "invalid JSON")]
        [InlineData("""{"module":"demo","versions":{},}""", "invalid JSON")]
        [InlineData("""{/* comment */"module":"demo","versions":{}}""", "invalid JSON")]
        public void Production_RejectsMalformedIndexes(string json, string message) {
            var exception = Assert.Throws<InvalidOperationException>(() => ModuleIndexBuilder.ParseProduction(json, "demo"));

            Assert.Contains(message, exception.Message);
        }

        [Theory]
        [InlineData("https://cdn.example.test/demo/1.0.0.aaaaaaaaaaaaaaaa/manifest.json")]
        [InlineData("/1.0.0.aaaaaaaaaaaaaaaa/manifest.json")]
        [InlineData("../1.0.0.aaaaaaaaaaaaaaaa/manifest.json")]
        [InlineData("1.0.0.aaaaaaaaaaaaaaaa/manifest.json?query=1")]
        [InlineData("2.0.0.aaaaaaaaaaaaaaaa/manifest.json")]
        [InlineData("1.0.0.bbbbbbbbbbbbbbbb/manifest.json")]
        [InlineData("1.0.0.aaaaaaaaaaaaaaaa\\manifest.json")]
        public void Production_RejectsManifestUrlsOutsideTheExactLocalLayout(string url) {
            var json = $$"""
                { "module": "demo", "versions": {
                    "1.0.0": { "url": {{JsonSerializer.Serialize(url)}}, "hash": "{{FirstHash}}", "dependencies": {} }
                } }
                """;

            Assert.Contains("relative manifest URL", Assert.Throws<InvalidOperationException>(() => ModuleIndexBuilder.ParseProduction(json, "demo")).Message);
        }

        // private members
        private const string FirstHash = "aaaaaaaaaaaaaaaa";
        private const string SecondHash = "bbbbbbbbbbbbbbbb";
        private static readonly KeyValuePair<string, string>[] Dependencies = [
            new("z-base", "module:z-base:latest"), new("a-override", "module:a-override:^1.0.0")
        ];

        private static BuiltPackage CreatePackage(string module, string version, string hash, IReadOnlyList<KeyValuePair<string, string>>? dependencies = null) {
            return new BuiltPackage(module, version, hash, dependencies ?? [], "private-staging");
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
