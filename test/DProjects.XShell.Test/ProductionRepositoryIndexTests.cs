using System.Text.Json;
using DProjects.XShell.Services.Modules;
using DProjects.XShell.Services.Packaging;

namespace DProjects.XShell.Test {
    // Verifies parsing, validation, and merging of production catalogs and immutable generation selections.
    public sealed class ProductionRepositoryIndexTests {

        // fields
        private const string FirstHash = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        private const string SecondHash = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        private const string FileHash = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        private static readonly KeyValuePair<string, string>[] Dependencies = [
            new("z-base", "module:z-base:latest"), new("a-override", "module:a-override:^1.0.0")
        ];

        // methods
        [Fact]
        public void Production_UsesDefaultsForOmittedAndNonStringDescriptiveFields() {
            // A published catalog can omit descriptive fields and tags. Preserve the strings it supplies.
            var index = RepositoryIndexBuilder.ParseProduction("""
                { "type": "repository", "id": 123, "label": "Existing", "description": null, "author": [], "website": false, "modules": {} }
                """);

            Assert.Equal(default(RepositoryMetadata) with { Label = "Existing" }, index.Metadata);
            using var catalog = JsonDocument.Parse(RepositoryIndexBuilder.CreateJson(index));
            Assert.Equal("Existing", catalog.RootElement.GetProperty("label").GetString());
            foreach (var name in new[] { "id", "description", "author", "website", "icon" }) {
                Assert.Equal("", catalog.RootElement.GetProperty(name).GetString());
            }
            Assert.Empty(catalog.RootElement.GetProperty("tags").EnumerateArray());
        }
        [Theory]
        [InlineData("2.0.0-beta.1")]
        [InlineData("2.0.0+build.1")]
        public void Production_RetainsValidPrereleaseAndBuildMetadataVersions(string version) {
            // Verify that the production catalog retains valid prerelease and build metadata in version strings.
            var index = RepositoryIndexBuilder.MergeProduction(null, [CreatePackage("demo", version, FirstHash)]);
            var parsed = RepositoryIndexBuilder.ParseProduction(RepositoryIndexBuilder.CreateJson(index));
            Assert.Equal(version, Assert.Single(parsed.Modules["demo"]).Version);
        }
        [Theory]
        [InlineData("demo")]
        [InlineData("xshell")]
        public void Production_UsesTheSameRelativeEntryFormatForModulesAndFramework(string module) {
            // Verify that production uses the same relative entry format for modules and framework.
            var package = CreatePackage(module, "0.9.0", FirstHash);
            var index = RepositoryIndexBuilder.MergeProduction(null, [package]);
            var json = RepositoryIndexBuilder.CreateJson(index);

            using var document = JsonDocument.Parse(json);
            var entry = Assert.Single(document.RootElement.GetProperty("modules").GetProperty(module).GetProperty("versions").EnumerateArray());
            Assert.Equal(["version", "dependencies", "files"], entry.EnumerateObject().Select(property => property.Name));
            Assert.Equal($"0.9.0.{FirstHash}", entry.GetProperty("version").GetString());
            var files = entry.GetProperty("files").EnumerateArray().ToArray();
            Assert.Equal(["/index.json", "/module.zip"], files.Select(file => file.GetProperty("path").GetString()));
            Assert.All(files, file => {
                Assert.Equal(FileHash, file.GetProperty("hash").GetString());
                Assert.Equal(10, file.GetProperty("size").GetInt64());
            });
            Assert.Empty(entry.GetProperty("dependencies").EnumerateObject());
            Assert.Equal(json, RepositoryIndexBuilder.CreateJson(RepositoryIndexBuilder.ParseProduction(json)));
        }
        [Fact]
        public void Production_MergesSelectionsAndPreservesOrderedDependencies() {
            // Verify that production merges selections and preserves ordered dependencies.
            var original = CreatePackage("demo", "1.0.0", FirstHash, Dependencies);
            var newest = CreatePackage("demo", "2.0.0", FirstHash);
            var framework = CreatePackage("xshell", "1.0.0", SecondHash);
            var existing = RepositoryIndexBuilder.MergeProduction(null, [framework, newest, original]);
            var json = RepositoryIndexBuilder.CreateJson(existing);
            var parsed = RepositoryIndexBuilder.ParseProduction(json);

            // Preserve publication order and retain the entry on an identical repack.
            Assert.Equal(["demo", "xshell"], parsed.Modules.Keys);
            Assert.Equal(["2.0.0", "1.0.0"], parsed.Modules["demo"].Select(entry => entry.Version));
            Assert.Equal(Dependencies, parsed.Modules["demo"].Last(entry => entry.Version == "1.0.0").Dependencies);
            var repeated = RepositoryIndexBuilder.MergeProduction(parsed, [original]);
            Assert.Same(parsed.Modules["demo"].Last(entry => entry.Version == "1.0.0"), repeated.Modules["demo"].Last(entry => entry.Version == "1.0.0"));
            Assert.Equal(json, RepositoryIndexBuilder.CreateJson(repeated));

            // a new hash selects the replacement and an older version adds a separate selection
            var older = CreatePackage("demo", "0.9.0", FirstHash);
            var replacement = CreatePackage("demo", "1.0.0", SecondHash, Dependencies.Reverse().ToArray());
            var merged = RepositoryIndexBuilder.MergeProduction(parsed, [replacement, older]);
            var roundTrip = RepositoryIndexBuilder.ParseProduction(RepositoryIndexBuilder.CreateJson(merged));
            Assert.Equal(["2.0.0", "1.0.0", "0.9.0"], roundTrip.Modules["demo"].Select(entry => entry.Version));
            Assert.Equal(SecondHash, roundTrip.Modules["demo"].Last(entry => entry.Version == "1.0.0").Hash);
            using var serialized = JsonDocument.Parse(RepositoryIndexBuilder.CreateJson(roundTrip));
            Assert.Equal($"1.0.0.{SecondHash}", serialized.RootElement.GetProperty("modules").GetProperty("demo").GetProperty("versions")[1].GetProperty("version").GetString());
            Assert.Equal(Dependencies.Reverse(), roundTrip.Modules["demo"].Last(entry => entry.Version == "1.0.0").Dependencies);
            Assert.Same(parsed.Modules["demo"].Last(entry => entry.Version == "2.0.0"), merged.Modules["demo"].Last(entry => entry.Version == "2.0.0"));
            Assert.Same(parsed.Modules["xshell"].Last(entry => entry.Version == "1.0.0"), merged.Modules["xshell"].Last(entry => entry.Version == "1.0.0"));
            Assert.Equal(json, RepositoryIndexBuilder.CreateJson(parsed));
        }
        [Fact]
        public void Production_RejectsAmbiguousSelectionsAndConflictingMetadata() {
            // Verify that production rejects ambiguous selections and conflicting metadata.
            var original = CreatePackage("demo", "1.0.0", FirstHash, Dependencies);
            var other = CreatePackage("demo", "1.0.0", SecondHash);

            Assert.Contains("Competing package selections", Assert.Throws<InvalidOperationException>(() =>
                RepositoryIndexBuilder.MergeProduction(null, [original, other])).Message);
            Assert.Contains("Competing package selections", Assert.Throws<InvalidOperationException>(() =>
                RepositoryIndexBuilder.MergeProduction(null, [original, original])).Message);

            var existing = RepositoryIndexBuilder.MergeProduction(null, [original]);
            foreach (var conflicting in new IReadOnlyList<KeyValuePair<string, string>>[] { Dependencies.Reverse().ToArray(), [] }) {
                var exception = Assert.Throws<InvalidOperationException>(() =>
                    RepositoryIndexBuilder.MergeProduction(existing, [original with { Dependencies = conflicting }]));
                Assert.Contains("Conflicting metadata", exception.Message);
            }
            Assert.Equal(Dependencies, existing.Modules["demo"].Last(entry => entry.Version == "1.0.0").Dependencies);
            Assert.Contains("Conflicting metadata", Assert.Throws<InvalidOperationException>(() =>
                RepositoryIndexBuilder.MergeProduction(existing, [original with { ModuleIndexFile = original.ModuleIndexFile with { Size = 30 } }])).Message);
        }
        [Theory]
        [InlineData("Demo", "1.0.0", FirstHash, "module id")]
        [InlineData("demo\n", "1.0.0", FirstHash, "module id")]
        [InlineData("demo", "01.0.0", FirstHash, "semantic version")]
        [InlineData("demo", "1.0.0\n", FirstHash, "semantic version")]
        [InlineData("demo", "1.0.0", "AAAAAAAAAAAAAAAA", "lowercase hexadecimal hash")]
        [InlineData("demo", "1.0.0", "abc", "lowercase hexadecimal hash")]
        public void Production_RejectsInvalidPackageIdentity(string module, string version, string hash, string message) {
            // Verify that production rejects invalid package identity.
            var exception = Assert.Throws<InvalidOperationException>(() =>
                RepositoryIndexBuilder.MergeProduction(null, [CreatePackage(module, version, hash)]));

            Assert.Contains(message, exception.Message);
        }
        [Fact]
        public void Production_RejectsInconsistentPackageMetadata() {
            // Verify that production rejects inconsistent package metadata.
            var package = CreatePackage("demo", "1.0.0", FirstHash);
            var invalid = new[] {
                (package with { Dependencies = [Dependencies[0], Dependencies[0]] }, "repeats dependency"),
                (package with { Dependencies = [new("Demo", "module:demo:latest")] }, "invalid dependency"),
                (package with { Dependencies = [new("demo", " ")] }, "invalid dependency"),
                (package with { Dependencies = [new("demo", "module:other:latest")] }, "invalid dependency")
            };
            foreach (var (candidate, message) in invalid) {
                Assert.Contains(message, Assert.Throws<InvalidOperationException>(() => RepositoryIndexBuilder.MergeProduction(null, [candidate])).Message);
            }
        }
        [Theory]
        [InlineData("""{"type":"repository"}""", "modules")]
        [InlineData("""{"modules":{}}""", "root-level type 'repository'")]
        [InlineData("""{"type":null,"modules":{}}""", "root-level type 'repository'")]
        [InlineData("""{"type":"application","modules":{}}""", "root-level type 'repository'")]
        [InlineData("[]", "contain an object")]
        [InlineData("""{"type":"repository","modules":{"Demo":{"versions":[]}}}""", "module id")]
        [InlineData("""{"type":"repository","modules":{"demo":{"url":"demo/index.json"}}}""", "Incompatible legacy repository index")]
        [InlineData("""{"type":"repository","modules":{"demo":{"versions":{}}}}""", "versions")]
        [InlineData("""{"type":"repository","modules":{"demo":{"versions":[{}]}}}""", "version")]
        [InlineData("""{"type":"repository","modules":{"demo":{"versions":{"1.0.0":{"url":"demo/1.0.0.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/index.json","hash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","dependencies":{}}}}}}""", "versions")]
        [InlineData("""{"type":"repository","modules":{"demo":{"versions":[{"version":"1.0.0.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]}}}""", "dependencies")]
        [InlineData("""{"type":"repository","modules":{"demo":{"versions":[{"version":"bad.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","dependencies":{},"files":[{"path":"/index.json","size":10,"hash":"0000000000000000000000000000000000000000000000000000000000000000"}]}]}}}""", "semantic version")]
        [InlineData("""{"type":"repository","modules":{"demo":{"versions":[{"version":"1.0.0.bad","dependencies":{},"files":[{"path":"/index.json","size":10,"hash":"0000000000000000000000000000000000000000000000000000000000000000"}]}]}}}""", "hexadecimal hash")]
        [InlineData("""{"type":"repository","modules":{"demo":{"versions":[{"version":"1.0.0.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","dependencies":{"x":[]},"files":[{"path":"/index.json","size":10,"hash":"0000000000000000000000000000000000000000000000000000000000000000"}]}]}}}""", "invalid dependency")]
        [InlineData("""{"type":"repository","modules":{"demo":{"versions":[{"version":"1.0.0.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","dependencies":{"x":"latest"},"files":[{"path":"/index.json","size":10,"hash":"0000000000000000000000000000000000000000000000000000000000000000"}]}]}}}""", "invalid dependency")]
        [InlineData("""{"type":"repository","modules":{"demo":{"versions":[{"version":"1.0.0.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","dependencies":{},"files":[]}]}}}""", "must list /index.json")]
        [InlineData("""{"type":"repository","modules":{"demo":{"versions":[{"version":"1.0.0.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","dependencies":{},"files":[{"path":"/index.json","size":10,"hash":"0000000000000000000000000000000000000000000000000000000000000000"},{"path":"/module.zip","size":10,"hash":"invalid"}]}]}}}""", "invalid published file metadata")]
        [InlineData("""{"type":"repository","modules":{"demo":{"versions":[{"version":"1.0.0.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","dependencies":{},"files":[{"path":"/index.json","size":10,"hash":"0000000000000000000000000000000000000000000000000000000000000000"},{"path":"/a/%2e.txt","size":10,"hash":"0000000000000000000000000000000000000000000000000000000000000000"}]}]}}}""", "invalid published file metadata")]
        [InlineData("""{"type":"repository","modules":{"demo":{"versions":[],"latest":"1.0.0"}}}""", "unexpected properties")]
        [InlineData("""{"type":"repository","modules":{},"modules":{}}""", "invalid JSON")]
        [InlineData("""{"type":"repository","modules":{"demo":{"versions":{"1.0.0":{},"1.0.0":{}}}}}""", "invalid JSON")]
        [InlineData("""{"type":"repository","modules":{},}""", "invalid JSON")]
        [InlineData("""{/* comment */"modules":{}}""", "invalid JSON")]
        public void Production_RejectsMalformedIndexes(string json, string message) {
            // Verify that production rejects malformed indexes.
            var exception = Assert.Throws<InvalidOperationException>(() => RepositoryIndexBuilder.ParseProduction(json));

            Assert.Contains(message, exception.Message);
        }
        [Theory]
        [InlineData(0, 'a', "64-character lowercase hexadecimal hash")]
        [InlineData(16, 'a', "legacy 16-character generation hash")]
        [InlineData(63, 'a', "64-character lowercase hexadecimal hash")]
        [InlineData(65, 'a', "64-character lowercase hexadecimal hash")]
        [InlineData(64, 'A', "64-character lowercase hexadecimal hash")]
        [InlineData(64, 'g', "64-character lowercase hexadecimal hash")]
        public void Production_RejectsInvalidGenerationHashes(int length, char digit, string message) {
            // Verify that production rejects invalid generation hashes.
            var hash = new string(digit, length);
            var json = $$"""
                { "type":"repository","modules": { "demo": { "versions": [
                    { "version": "1.0.0.{{hash}}", "dependencies": {}, "files": [{ "path": "/index.json", "size": 10, "hash": "{{FileHash}}" }, { "path": "/module.zip", "size": 10, "hash": "{{FileHash}}" }] }
                ] } } }
                """;
            var exception = Assert.Throws<InvalidOperationException>(() => RepositoryIndexBuilder.ParseProduction(json));

            Assert.Contains(message, exception.Message);
            if (length == 16) Assert.Contains("source versions into a new destination", exception.Message);
        }
        [Theory]
        [InlineData("")]
        [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]
        [InlineData("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")]
        [InlineData("gaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")]
        [InlineData("sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA_=")]
        [InlineData("sha256-AA==")]
        public void Production_RejectsNonCanonicalFileHashes(string hash) {
            // Verify that production rejects noncanonical module index hashes.
            var json = $$"""
                { "type":"repository","modules": { "demo": { "versions": [
                    { "version": "1.0.0.{{FirstHash}}", "dependencies": {}, "files": [{ "path": "/index.json", "size": 10, "hash": "{{hash}}" }, { "path": "/module.zip", "size": 10, "hash": "{{FileHash}}" }] }
                ] } } }
                """;
            Assert.Contains("invalid published file metadata", Assert.Throws<InvalidOperationException>(() => RepositoryIndexBuilder.ParseProduction(json)).Message);
        }
        [Theory]
        [InlineData("/manifest.json")]
        [InlineData("/Manifest.JSONC")]
        [InlineData("/MANIFEST.JSON/child.js")]
        [InlineData("/manifest.jsonc/child.js")]
        public void Production_ReportsLegacyDescriptorPaths(string path) {
            // Report migration guidance even when a catalog also includes the current index.
            var json = $$"""
                { "type":"repository","modules": { "demo": { "versions": [
                    { "version": "1.0.0.{{FirstHash}}", "dependencies": {}, "files": [
                        { "path": "/index.json", "size": 10, "hash": "{{FileHash}}" },
                        { "path": "/module.zip", "size": 10, "hash": "{{FileHash}}" },
                        { "path": "{{path}}", "size": 10, "hash": "{{FileHash}}" }
                    ] }
                ] } } }
                """;
            Assert.Contains(RepositoryIndexBuilder.LegacyIndexError,
                Assert.Throws<InvalidOperationException>(() => RepositoryIndexBuilder.ParseProduction(json)).Message);
        }
        [Fact]
        public void Production_RejectsDuplicateGenerationIdentitiesAndAuthoredUrls() {
            // Validate generation identity independently of other catalog entry fields.
            var package = CreatePackage("demo", "1.0.0", FirstHash);
            var catalog = RepositoryIndexBuilder.CreateJson(RepositoryIndexBuilder.MergeProduction(null, [package]));
            var root = System.Text.Json.Nodes.JsonNode.Parse(catalog)!;
            var versions = root["modules"]!["demo"]!["versions"]!.AsArray();
            var duplicate = versions[0]!.DeepClone();
            duplicate["files"]![0]!["size"] = 20;
            versions.Add(duplicate);
            Assert.Contains("duplicate generation identity", Assert.Throws<InvalidOperationException>(() => RepositoryIndexBuilder.ParseProduction(root.ToJsonString())).Message);

            versions.RemoveAt(1);
            versions[0]!["baseUrl"] = "https://cdn.example.test/demo/";
            Assert.Contains("contain only version, dependencies and files",
                Assert.Throws<InvalidOperationException>(() => RepositoryIndexBuilder.ParseProduction(root.ToJsonString())).Message);
        }
        [Theory]
        [InlineData(-1)]
        [InlineData(9_007_199_254_740_992L)]
        public void Production_RejectsUnsafeFileSizes(long size) {
            // Validate that Production sizes remain exact in browser consumers.
            var package = CreatePackage("demo", "1.0.0", FirstHash);
            var catalog = RepositoryIndexBuilder.CreateJson(RepositoryIndexBuilder.MergeProduction(null, [package]));
            var invalid = catalog.Replace("\"size\": 10", $"\"size\": {size}", StringComparison.Ordinal);

            Assert.Contains("invalid published file metadata", Assert.Throws<InvalidOperationException>(() => RepositoryIndexBuilder.ParseProduction(invalid)).Message);
        }
        [Fact]
        public void Production_RejectsDuplicatePathsAndThePreviousDictionaryFormat() {
            // Reject repeated paths even when their metadata differs.
            var package = CreatePackage("demo", "1.0.0", FirstHash);
            var catalog = RepositoryIndexBuilder.CreateJson(RepositoryIndexBuilder.MergeProduction(null, [package]));
            var duplicate = catalog.Replace("\"path\": \"/module.zip\"", "\"path\": \"/index.json\"", StringComparison.Ordinal);
            var legacy = catalog.Replace("\"files\":", "\"published\":", StringComparison.Ordinal);

            Assert.Contains("duplicate file path", Assert.Throws<InvalidOperationException>(() => RepositoryIndexBuilder.ParseProduction(duplicate)).Message);
            Assert.Contains("files", Assert.Throws<InvalidOperationException>(() => RepositoryIndexBuilder.ParseProduction(legacy)).Message);
        }

        // methods private
        private static BuiltPackage CreatePackage(string module, string version, string hash, IReadOnlyList<KeyValuePair<string, string>>? dependencies = null) {
            // Construct the package for use by the fixture.
            return new BuiltPackage(module, version, hash, dependencies ?? [], "private-staging",
                new FileIndexItem("/index.json", 10, FileHash), new FileIndexItem("/module.zip", 10, FileHash), [], []);
        }
    }
}
