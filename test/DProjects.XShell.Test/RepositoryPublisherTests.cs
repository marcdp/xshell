using System.Text.Json;

using DProjects.XShell.Services;

namespace DProjects.XShell.Test {

    public sealed class RepositoryPublisherTests {

        // methods
        [Theory]
        [InlineData("null", "must be an array of strings")]
        [InlineData("[1]", "must be an array of strings")]
        [InlineData("[\"UI\"]", "invalid tag")]
        [InlineData("[\"ui\", \"ui\"]", "duplicate tag")]
        public async Task InvalidCatalogTags_CanBeReplacedExplicitly(string tags, string error) {
            var workspace = Directory.CreateTempSubdirectory("xshell-publication-");
            try {
                // Preserve the catalog when omitted tags would retain invalid metadata.
                var repository = Directory.CreateDirectory(Path.Combine(workspace.FullName, "repository")).FullName;
                var catalogPath = Path.Combine(repository, "index.json");
                var original = $$"""{ "label": "Existing", "tags": {{tags}}, "modules": {} }""";
                File.WriteAllText(catalogPath, original);
                var publisher = new RepositoryPublisher();
                var token = TestContext.Current.CancellationToken;
                var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => publisher.PublishAsync(repository,
                    _ => throw new InvalidOperationException("The build must not run while retaining invalid tags."), token));
                Assert.Contains(error, exception.Message);
                Assert.Equal(original, File.ReadAllText(catalogPath));
                Assert.False(Directory.Exists(Path.Combine(repository, "demo")));

                // Preserve the existing label and publish valid replacement tags in the supplied order.
                var metadata = default(RepositoryMetadata) with { Tags = ["ui", "framework"] };
                await publisher.PublishAsync(repository, async _ => [await BuildAsync(workspace.FullName, "demo")], token, metadata);
                using var catalog = JsonDocument.Parse(File.ReadAllText(catalogPath));
                Assert.Equal("Existing", catalog.RootElement.GetProperty("label").GetString());
                Assert.Equal(metadata.Tags, catalog.RootElement.GetProperty("tags").EnumerateArray().Select(tag => tag.GetString()));
                Assert.True(catalog.RootElement.GetProperty("modules").TryGetProperty("demo", out _));
            } finally {
                workspace.Delete(recursive: true);
            }
        }

        [Fact]
        public async Task CancellationBeforeAndDuringPreflightReleasesTheStableLock() {
            var workspace = Directory.CreateTempSubdirectory("xshell-publication-");
            try {
                var repository = Path.Combine(workspace.FullName, "repository");
                var lockPath = Path.Combine(workspace.FullName, ".repository.pack.lock");
                var publisher = new RepositoryPublisher();
                var package = await BuildAsync(workspace.FullName, "demo");
                using var cancelled = new CancellationTokenSource();

                // cancellation before publication leaves the destination and its lock untouched
                cancelled.Cancel();
                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => publisher.PublishAsync(repository, _ => Task.FromResult<IReadOnlyList<BuiltPackage>>([package]), cancelled.Token));
                Assert.False(File.Exists(lockPath));
                Assert.False(Directory.Exists(repository));

                // cancel while the publisher holds the lock and enumerates its incoming packages
                using var interrupted = new CancellationTokenSource();
                Task<IReadOnlyList<BuiltPackage>> Interrupt(CancellationToken _) {
                    Assert.Throws<IOException>(() => {
                        using var competingLock = new FileStream(lockPath, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
                    });
                    interrupted.Cancel();
                    return Task.FromResult<IReadOnlyList<BuiltPackage>>([package]);
                }
                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => publisher.PublishAsync(repository, Interrupt, interrupted.Token));
                Assert.True(File.Exists(lockPath));
                Assert.False(Directory.Exists(repository));
                Assert.True(Directory.Exists(package.StagedDirectory));

                // reuse the same lock and staged package on retry
                await publisher.PublishAsync(repository, _ => Task.FromResult<IReadOnlyList<BuiltPackage>>([package]), TestContext.Current.CancellationToken);
                Assert.True(File.Exists(Path.Combine(repository, "index.json")));
                Assert.True(File.Exists(Path.Combine(repository, package.RelativeDirectory, "module.zip")));
            } finally {
                workspace.Delete(recursive: true);
            }
        }

        [Fact]
        public async Task CompetingLockHandleRejectsPublicationUntilReleased() {
            var workspace = Directory.CreateTempSubdirectory("xshell-publication-");
            try {
                var repository = Path.Combine(workspace.FullName, "repository");
                var lockPath = Path.Combine(workspace.FullName, ".repository.pack.lock");
                var package = await BuildAsync(workspace.FullName, "demo");
                var publisher = new RepositoryPublisher();
                var token = TestContext.Current.CancellationToken;

                // use the actual sibling lock to force contention independently of writer timing
                using (var competingLock = new FileStream(lockPath, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None)) {
                    var exception = await Assert.ThrowsAsync<IOException>(() => publisher.PublishAsync(repository, _ => Task.FromResult<IReadOnlyList<BuiltPackage>>([package]), token));
                    Assert.Contains("publication lock", exception.Message);
                    Assert.False(Directory.Exists(repository));
                }

                await publisher.PublishAsync(repository, _ => Task.FromResult<IReadOnlyList<BuiltPackage>>([package]), token);
                Assert.Equal("index.json", Path.GetFileName(Assert.Single(Directory.GetFiles(repository, "index.json", SearchOption.AllDirectories))));
                Assert.True(File.Exists(lockPath));
            } finally {
                workspace.Delete(recursive: true);
            }
        }

        [Fact]
        public async Task BlockedCatalogReplacementPreservesOldSelectionsAndCanBeRetried() {
            Assert.SkipUnless(OperatingSystem.IsWindows(), "Windows file sharing can block replacing an index while allowing it to be read.");
            var workspace = Directory.CreateTempSubdirectory("xshell-publication-");
            try {
                var repository = Path.Combine(workspace.FullName, "repository");
                var catalogPath = Path.Combine(repository, "index.json");
                var publisher = new RepositoryPublisher();
                var token = TestContext.Current.CancellationToken;
                var original = await BuildAsync(workspace.FullName, "original");
                await publisher.PublishAsync(repository, _ => Task.FromResult<IReadOnlyList<BuiltPackage>>([original]), token);
                var oldCatalog = File.ReadAllBytes(catalogPath);
                var incoming = await BuildAsync(workspace.FullName, "incoming");

                // keep the old catalog readable and block the atomic replacement after the generation is installed
                using (var reader = new FileStream(catalogPath, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                    await Assert.ThrowsAsync<IOException>(() => publisher.PublishAsync(repository, _ => Task.FromResult<IReadOnlyList<BuiltPackage>>([incoming]), token));
                    Assert.Equal(oldCatalog, File.ReadAllBytes(catalogPath));
                    using var index = JsonDocument.Parse(File.ReadAllText(catalogPath));
                    Assert.False(index.RootElement.GetProperty("modules").TryGetProperty("incoming", out _));
                    Assert.True(File.Exists(Path.Combine(repository, incoming.RelativeDirectory, "manifest.json")));
                    Assert.Empty(Directory.GetFiles(repository, "*.tmp", SearchOption.AllDirectories));
                }

                // rebuild the staging tree and retry without rewriting the completed generation
                var installedManifest = Path.Combine(repository, incoming.RelativeDirectory, "manifest.json");
                var installedTime = File.GetLastWriteTimeUtc(installedManifest);
                var retried = await BuildAsync(workspace.FullName, "incoming");
                await publisher.PublishAsync(repository, _ => Task.FromResult<IReadOnlyList<BuiltPackage>>([retried]), token);
                using var catalog = JsonDocument.Parse(File.ReadAllText(catalogPath));
                var modules = catalog.RootElement.GetProperty("modules");
                Assert.Equal(["incoming", "original"], modules.EnumerateObject().Select(item => item.Name));
                Assert.Equal(incoming.Hash, modules.GetProperty("incoming").GetProperty("versions").GetProperty(incoming.Version).GetProperty("hash").GetString());
                Assert.Equal(installedTime, File.GetLastWriteTimeUtc(installedManifest));
            } finally {
                workspace.Delete(recursive: true);
            }
        }

        // private methods
        private static async Task<BuiltPackage> BuildAsync(string workspace, string id) {
            // prepare a fresh staging directory with an actual package from the builder
            var source = Path.Combine(workspace, $"source-{Guid.NewGuid():N}", id);
            Directory.CreateDirectory(source);
            var descriptor = Path.Combine(source, "manifest.json");
            File.WriteAllText(descriptor, $$"""{ "modules": { "{{id}}": { "version": "1.0.0" } } }""");
            var token = TestContext.Current.CancellationToken;
            var builder = new PackageBuilder();
            var module = await builder.ReadSourceAsync(descriptor, token);
            return await builder.BuildAsync(module, Path.Combine(workspace, $"stage-{Guid.NewGuid():N}"), token);
        }
    }
}
