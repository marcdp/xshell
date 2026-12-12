using System.Security.Cryptography;
using DProjects.XShell.Services.Modules;

namespace DProjects.XShell.Test {

    // Checks deterministic file inventories, normalized paths, content hashes, and cancellation.
    public sealed class FilesIndexerTests {

        // inner classes
        private sealed class TemporaryDirectory : IDisposable {
            public string Root { get; } = Path.Combine(Path.GetTempPath(), "DProjects.XShell.Test", Guid.NewGuid().ToString("N"));

            public string PathFor(string name) {
                // Resolve a fixture path within the temporary workspace.
                return Path.Combine(Root, name.Replace('/', Path.DirectorySeparatorChar));
            }
            public void Dispose() {
                // Delete the fixture's temporary files when it leaves scope.
                if (Directory.Exists(Root)) Directory.Delete(Root, recursive: true);
            }
        }

        // methods
        [Fact]
        public async Task CreateAsync_IndexesNestedFilesWithNormalizedLogicalPaths() {
            // Verify that the file indexer indexes nested files with normalized logical paths.
            using var workspace = new TemporaryDirectory();
            var root = workspace.PathFor("source");
            WriteFile(root, "root.txt", [1]);
            WriteFile(root, "folder/nested.txt", [2]);

            var files = await new FilesIndexer().CreateAsync(root, TestContext.Current.CancellationToken);

            Assert.Equal(["/folder/nested.txt", "/root.txt"], files.Select(file => file.Path));
            Assert.All(files, file => {
                Assert.StartsWith("/", file.Path);
                Assert.DoesNotContain('\\', file.Path);
            });
        }
        [Fact]
        public async Task CreateAsync_ReportsExactByteSizeAndLowercaseSha256() {
            // Verify that the file indexer reports exact byte size and lowercase SHA-256.
            using var workspace = new TemporaryDirectory();
            var root = workspace.PathFor("source");
            byte[] contents = [0, 1, 127, 128, 255];
            WriteFile(root, "bytes.bin", contents);

            var file = Assert.Single(await new FilesIndexer().CreateAsync(root, TestContext.Current.CancellationToken));

            Assert.Equal("/bytes.bin", file.Path);
            Assert.Equal(contents.LongLength, file.Size);
            Assert.Equal(Convert.ToHexString(SHA256.HashData(contents)).ToLowerInvariant(), file.Hash);
            Assert.Matches("^[0-9a-f]{64}$", file.Hash);
        }
        [Fact]
        public async Task CreateAsync_ExcludesRootDescriptorsIgnoringCase() {
            // Verify that the file indexer excludes root descriptors ignoring case.
            using var workspace = new TemporaryDirectory();
            var root = workspace.PathFor("source");
            WriteFile(root, "manifest.jsonc", [1]);
            WriteFile(root, "MANIFEST.JSON", [2]);
            WriteFile(root, "file.txt", [3]);
            WriteFile(root, "nested/keep.txt", [4]);

            var files = await new FilesIndexer().CreateAsync(root, TestContext.Current.CancellationToken);

            Assert.Equal(["/file.txt", "/nested/keep.txt"], files.Select(file => file.Path));
        }
        [Fact]
        public async Task CreateAsync_SortsByOrdinalLogicalPathRegardlessOfCreationOrder() {
            // Verify that the file indexer sorts by ordinal logical path regardless of creation order.
            using var workspace = new TemporaryDirectory();
            var root = workspace.PathFor("source");
            WriteFile(root, "z.txt", [1]);
            WriteFile(root, "folder/c.txt", [2]);
            WriteFile(root, "a.txt", [3]);
            WriteFile(root, "folder/b.txt", [4]);
            WriteFile(root, "B.txt", [5]);

            var files = await new FilesIndexer().CreateAsync(root, TestContext.Current.CancellationToken);

            Assert.Equal(["/B.txt", "/a.txt", "/folder/b.txt", "/folder/c.txt", "/z.txt"], files.Select(file => file.Path));
        }
        [Fact]
        public async Task CreateAsync_IdenticalLogicalTreesProduceIdenticalInventoriesAcrossLocationsAndCreationOrders() {
            // Verify that the same logical files yield identical inventories regardless of location or creation order.
            using var workspace = new TemporaryDirectory();
            var firstRoot = workspace.PathFor("first/source");
            var secondRoot = workspace.PathFor("second/source");
            var files = new (string Path, byte[] Contents)[] {
                ("z.txt", [0, 255]),
                ("folder/b.txt", [1, 2, 3]),
                ("a.txt", [4])
            };
            foreach (var file in files) WriteFile(firstRoot, file.Path, file.Contents);
            foreach (var file in files.Reverse()) WriteFile(secondRoot, file.Path, file.Contents);

            var first = await new FilesIndexer().CreateAsync(firstRoot, TestContext.Current.CancellationToken);
            var second = await new FilesIndexer().CreateAsync(secondRoot, TestContext.Current.CancellationToken);

            Assert.NotEqual(firstRoot, secondRoot);
            Assert.Equal(first, second);
        }
        [Fact]
        public async Task CreateAsync_EmptyDirectoryProducesEmptyArray() {
            // Require an empty inventory for a directory with no files.
            using var workspace = new TemporaryDirectory();
            var root = workspace.PathFor("empty");
            Directory.CreateDirectory(root);

            var files = await new FilesIndexer().CreateAsync(root, TestContext.Current.CancellationToken);

            Assert.Empty(files);
        }
        [Fact]
        public async Task CreateAsync_AlreadyCancelledTokenThrows() {
            // Check that indexing honors cancellation before reading fixture files.
            using var workspace = new TemporaryDirectory();
            var root = workspace.PathFor("source");
            WriteFile(root, "file.txt", [1]);
            using var cancellation = new CancellationTokenSource();
            cancellation.Cancel();

            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => new FilesIndexer().CreateAsync(root, cancellation.Token));
        }

        // methods private
        private static void WriteFile(string root, string relativePath, byte[] contents) {
            // Write the file to the temporary fixture workspace.
            var path = Path.Combine(root, relativePath.Replace('/', Path.DirectorySeparatorChar));
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllBytes(path, contents);
        }
    }
}
