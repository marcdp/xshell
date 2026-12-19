using System.IO.Compression;
using System.Text.Json;
using System.Text.Json.Nodes;

using DProjects.XShell.Services;
using DProjects.XShell.Services.Modules;
using DProjects.XShell.Services.Packaging;

namespace DProjects.XShell.Test {

    // Exercises publication locking, atomic catalog updates, staging recovery, and generation retention.
    public sealed class RepositoryPublisherTests {

        // inner classes
        private sealed class PackTestDirectory : IDisposable {
            private readonly DirectoryInfo _directory = Directory.CreateTempSubdirectory("xshell-publication-");

            public string Path => _directory.FullName;

            public void Dispose() {
                // Delete the fixture's temporary files when it leaves scope.
                _directory.Delete(recursive: true);
            }
        }

        // methods
        [Fact]
        public async Task PrivateWorkspacesAreIsolatedAndAbandonedPublicationStagingIsRecovered() {
            // Verify that private workspaces are isolated and abandoned publication staging is recovered.
            using var output = new PackTestDirectory();
            var repository = Path.Combine(output.Path, "repository");
            var staging = Path.Combine(output.Path, ".repository.pack.tmp");
            var legacy = Directory.CreateDirectory(Path.Combine(output.Path, ".repository-pack-previous.tmp"));
            var partial = Directory.CreateDirectory(Path.Combine(staging, "demo", "1.0.0." + new string('a', 64)));
            File.WriteAllText(Path.Combine(partial.FullName, "index.json"), "{\"modules\":");
            File.WriteAllText(Path.Combine(partial.FullName, "module.zip"), "partial");
            File.WriteAllText(Path.Combine(staging, "index.json"), "partial catalog");
            var token = TestContext.Current.CancellationToken;
            var publisher = new RepositoryPublisher();
            string? first = null, second = null;
            byte[]? manifest = null, archive = null;
            var result = await publisher.PublishAsync(repository, async (workspace, _) => {
                first = workspace;
                var systemTemp = PhysicalPaths.ResolveLinks(new DirectoryInfo(Path.GetTempPath()));
                Assert.Equal(Path.Combine(systemTemp, "xshell", "pack"), Path.GetDirectoryName(first));
                Assert.False(Directory.Exists(staging));
                Assert.Throws<IOException>(() => {
                    using var competingLock = File.Open(Path.Combine(output.Path, ".repository.pack.lock"), FileMode.Open, FileAccess.ReadWrite, FileShare.None);
                });
                await publisher.PublishAsync(Path.Combine(output.Path, "other"), (otherWorkspace, _) => {
                    second = otherWorkspace;
                    Assert.NotEqual(first, second);
                    return Task.FromResult<IReadOnlyList<BuiltPackage>>([]);
                }, token);
                Assert.True(Directory.Exists(first));
                Assert.False(Directory.Exists(second));

                var package = await BuildAsync(output.Path, "demo", stagingPath: workspace);
                manifest = File.ReadAllBytes(Path.Combine(package.StagedDirectory, "index.json"));
                archive = File.ReadAllBytes(Path.Combine(package.StagedDirectory, "module.zip"));
                Assert.True(Directory.Exists(Path.Combine(workspace, "work")));
                Assert.False(Directory.Exists(staging));
                return [package];
            }, token);
            var installed = Path.Combine(repository, Assert.Single(result).RelativeDirectory);
            Assert.Equal(manifest, File.ReadAllBytes(Path.Combine(installed, "index.json")));
            Assert.Equal(archive, File.ReadAllBytes(Path.Combine(installed, "module.zip")));
            Assert.False(Directory.Exists(first));
            Assert.False(Directory.Exists(staging));
            Assert.True(legacy.Exists);
        }
        [Theory]
        [InlineData(false, false)]
        [InlineData(true, false)]
        [InlineData(false, true)]
        [InlineData(true, true)]
        public async Task RecoveryChecksPartiallyCopiedPublishedArtifacts(bool unexpected, bool bootstrap) {
            // Recover declared partial copies and preserve unexpected entries for inspection.
            using var output = new PackTestDirectory();
            var repository = Path.Combine(output.Path, "repository");
            var staging = Path.Combine(output.Path, ".repository.pack.tmp");
            var hash = new string('a', 64);
            var generation = Path.Combine(staging, "demo", "1.0.0." + hash);
            Directory.CreateDirectory(Path.Combine(generation, "scripts", "helpers"));
            var definition = new { version = "1.0.0", hash, package = new {
                publish = new[] { "/scripts/site.js", "/scripts/helpers/utility.js" },
                bootstraps = new { @default = new { repositories = new[] { "/repository/index.json" } } }
            } };
            File.WriteAllText(Path.Combine(generation, "index.json"), JsonSerializer.Serialize(new { type = "module", id = "demo", definition.version, definition.hash, definition.package }));
            var partial = Path.Combine(generation, bootstrap
                ? (unexpected ? "bootstrap.unknown.zip" : "bootstrap.default.zip")
                : (unexpected ? "scripts/unknown.js" : "scripts/site.js"));
            File.WriteAllText(partial, "partial");

            var publisher = new RepositoryPublisher();
            var token = TestContext.Current.CancellationToken;
            if (unexpected) {
                var failure = await Assert.ThrowsAsync<IOException>(() => publisher.PublishAsync(repository,
                    (_, _) => throw new InvalidOperationException("The build must not run."), token));
                Assert.Contains(generation, failure.Message);
                Assert.Equal("partial", File.ReadAllText(partial));
                return;
            }
            await publisher.PublishAsync(repository, (workspace, _) => {
                Assert.False(Directory.Exists(staging));
                return Task.FromResult<IReadOnlyList<BuiltPackage>>([]);
            }, token);
            Assert.False(Directory.Exists(staging));
            Assert.False(Directory.Exists(Path.Combine(repository, "demo")));
        }
        [Fact]
        public async Task ACorruptStagedExternalCopyCannotReplaceTheCatalog() {
            // Verify that destination staging compares external bytes before installing any new generation.
            using var output = new PackTestDirectory();
            var repository = Path.Combine(output.Path, "repository");
            var publisher = new RepositoryPublisher();
            var token = TestContext.Current.CancellationToken;
            var original = await BuildAsync(output.Path, "demo");
            await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([original]), token);
            var catalog = Path.Combine(repository, "index.json");
            var previous = File.ReadAllBytes(catalog);

            var incoming = await BuildAsync(output.Path, "other", publish: true);
            File.WriteAllText(Path.Combine(incoming.StagedDirectory, "nested", "file.txt"), "damaged");
            var failure = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([incoming]), token));
            Assert.Contains("does not match its canonical ZIP entry", failure.Message);
            Assert.Equal(previous, File.ReadAllBytes(catalog));
            Assert.False(Directory.Exists(Path.Combine(repository, incoming.RelativeDirectory)));
            Assert.False(Directory.Exists(Path.Combine(output.Path, ".repository.pack.tmp")));
        }
        [Fact]
        public async Task AnExternallyPublishedFileRequiresItsCanonicalZipEntry() {
            // Validate an unrelated selection whose digests are consistent but whose ZIP lacks the published file.
            using var output = new PackTestDirectory();
            var repository = Path.Combine(output.Path, "repository");
            var publisher = new RepositoryPublisher();
            var token = TestContext.Current.CancellationToken;
            var original = await BuildAsync(output.Path, "demo", publish: true);
            await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([original]), token);
            var generation = Path.Combine(repository, original.RelativeDirectory);
            var archivePath = Path.Combine(generation, "module.zip");
            using (var archive = ZipFile.Open(archivePath, ZipArchiveMode.Update)) {
                archive.GetEntry("nested/file.txt")!.Delete();
            }
            var manifestPath = Path.Combine(generation, "index.json");
            var manifest = JsonNode.Parse(File.ReadAllText(manifestPath))!;
            var zipFile = await FilesIndexer.ReadFileAsync(archivePath, "/module.zip", token);
            File.WriteAllText(manifestPath, manifest.ToJsonString());
            var catalogPath = Path.Combine(repository, "index.json");
            var catalog = JsonNode.Parse(File.ReadAllText(catalogPath))!;
            var files = catalog["modules"]!["demo"]!["versions"]![0]!["files"]!.AsArray();
            foreach (var item in new[] { zipFile, await FilesIndexer.ReadFileAsync(manifestPath, "/index.json", token) }) {
                var file = files.Single(file => file!["path"]!.GetValue<string>() == item.Path)!;
                file["size"] = item.Size;
                file["hash"] = item.Hash;
            }
            var previous = catalog.ToJsonString();
            File.WriteAllText(catalogPath, previous);

            var incoming = await BuildAsync(output.Path, "other");
            var failure = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([incoming]), token));
            Assert.Contains("must correspond to one canonical ZIP entry", failure.Message);
            Assert.Equal(previous, File.ReadAllText(catalogPath));
            Assert.False(Directory.Exists(Path.Combine(repository, incoming.RelativeDirectory)));
        }
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task CatalogChangesArePublishedWithoutNewGenerationCopies(bool reuseGeneration) {
            // Verify that catalog changes are published without new generation copies.
            using var output = new PackTestDirectory();
            var repository = Path.Combine(output.Path, "repository");
            var staging = Path.Combine(output.Path, ".repository.pack.tmp");
            var token = TestContext.Current.CancellationToken;
            var publisher = new RepositoryPublisher();
            var package = await BuildAsync(output.Path, "demo");
            var catalogPath = Path.Combine(repository, "index.json");
            var initial = new RepositoryMetadata("catalog", "Before", "Description", "Author", "https://example.test", "box", ["ui"]);
            await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([package]), token, initial);

            // Preserve the installed generation and any historical temporary files inside the repository.
            var manifest = Path.Combine(repository, package.RelativeDirectory, "index.json");
            var publishedBytes = File.ReadAllBytes(manifest);
            var modified = File.GetLastWriteTimeUtc(manifest);
            var historical = Path.Combine(repository, $".index.json.{Guid.NewGuid():N}.tmp");
            File.WriteAllText(historical, "preserve");
            await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>(reuseGeneration ? [package] : []),
                token, default(RepositoryMetadata) with { Label = "After" });

            var catalog = RepositoryIndexBuilder.ParseProduction(File.ReadAllText(catalogPath));
            Assert.Equal(package.Hash, catalog.Modules["demo"].Last(entry => entry.Version == package.Version).Hash);
            Assert.Equal("After", catalog.Metadata.Label);
            Assert.Equal("", catalog.Metadata.Id);
            Assert.Equal("", catalog.Metadata.Description);
            Assert.Equal("", catalog.Metadata.Author);
            Assert.Equal("", catalog.Metadata.Website);
            Assert.Equal("", catalog.Metadata.Icon);
            Assert.Empty(catalog.Metadata.Tags!);
            Assert.Equal(publishedBytes, File.ReadAllBytes(manifest));
            Assert.Equal(modified, File.GetLastWriteTimeUtc(manifest));
            Assert.False(Directory.Exists(staging));
            Assert.Equal(historical, Assert.Single(Directory.GetFiles(repository, "*.tmp", SearchOption.AllDirectories)));
            Assert.Equal("preserve", File.ReadAllText(historical));
        }
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task RecoveryPreservesUnexpectedStagingEntries(bool atRoot) {
            // Verify that recovery preserves unexpected staging entries.
            using var output = new PackTestDirectory();
            var staging = Path.Combine(output.Path, ".repository.pack.tmp");
            var conflict = staging;
            if (!atRoot) {
                Directory.CreateDirectory(staging);
                conflict = Path.Combine(staging, "unrelated.txt");
            }
            File.WriteAllText(conflict, "preserve");
            var failure = await Assert.ThrowsAsync<IOException>(() => new RepositoryPublisher().PublishAsync(Path.Combine(output.Path, "repository"),
                (_, _) => throw new InvalidOperationException("The build must not run."), TestContext.Current.CancellationToken));
            Assert.Contains(conflict, failure.Message);
            Assert.Equal("preserve", File.ReadAllText(conflict));
        }
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task RecoveryRejectsRedirectedStaging(bool atRoot) {
            // Verify that recovery rejects redirected staging.
            using var output = new PackTestDirectory();
            var staging = Path.Combine(output.Path, ".repository.pack.tmp");
            var protectedDirectory = Directory.CreateDirectory(Path.Combine(output.Path, "protected")).FullName;
            var file = Path.Combine(protectedDirectory, "index.json");
            File.WriteAllText(file, "preserve");
            var link = staging;
            if (!atRoot) {
                var module = Directory.CreateDirectory(Path.Combine(staging, "demo")).FullName;
                link = Path.Combine(module, "1.0.0." + new string('a', 64));
            }
            try {
                Directory.CreateSymbolicLink(link, protectedDirectory);
            } catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or PlatformNotSupportedException) {
                Assert.Skip($"Directory symbolic links are unavailable: {exception.Message}");
            }
            await Assert.ThrowsAsync<IOException>(() => new RepositoryPublisher().PublishAsync(Path.Combine(output.Path, "repository"),
                (_, _) => throw new InvalidOperationException("The build must not run."), TestContext.Current.CancellationToken));
            Assert.NotNull(new DirectoryInfo(link).LinkTarget);
            Assert.Equal("preserve", File.ReadAllText(file));
        }
        [Fact]
        public async Task RecoveryRejectsStagingThatContainsTheSourceEvenWithAnOrdinaryStagingLayout() {
            // Verify that recovery rejects staging that contains the source even with an ordinary staging layout.
            using var output = new PackTestDirectory();
            var staging = Path.Combine(output.Path, ".repository.pack.tmp");
            var source = Directory.CreateDirectory(Path.Combine(staging, "demo")).FullName;
            var error = await Assert.ThrowsAsync<IOException>(() => new RepositoryPublisher().PublishAsync(Path.Combine(output.Path, "repository"),
                (_, _) => throw new InvalidOperationException("The build must not run."), TestContext.Current.CancellationToken, sourcePath: source));
            Assert.Contains("reserved temporary directories", error.Message);
            Assert.True(Directory.Exists(source));
        }
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task WorkspaceCleanupErrorsWarnWithoutChangingPublicationResult(bool failBuild) {
            // Verify that workspace cleanup errors warn without changing publication result.
            Assert.SkipUnless(OperatingSystem.IsWindows(), "Windows file sharing can block deletion of an open file.");
            using var output = new PackTestDirectory();
            var repository = Path.Combine(output.Path, "repository");
            var warnings = new List<string>();
            var original = new InvalidOperationException("Build failed");
            FileStream? blocked = null;
            string? buildWorkspace = null;
            var warningHeldLock = false;
            try {
                var publish = new RepositoryPublisher().PublishAsync(repository, async (workspace, _) => {
                    buildWorkspace = workspace;
                    blocked = File.Create(Path.Combine(workspace, "locked"));
                    if (failBuild) throw original;
                    return [await BuildAsync(output.Path, "demo", stagingPath: workspace)];
                }, TestContext.Current.CancellationToken, reportWarning: warning => {
                    try {
                        using var competingLock = File.Open(Path.Combine(output.Path, ".repository.pack.lock"), FileMode.Open, FileAccess.ReadWrite, FileShare.None);
                    } catch (IOException) {
                        warningHeldLock = true;
                    }
                    warnings.Add(warning);
                    return Task.CompletedTask;
                });
                if (failBuild) Assert.Same(original, await Assert.ThrowsAsync<InvalidOperationException>(() => publish));
                else Assert.Single(await publish);
                Assert.Contains(buildWorkspace!, Assert.Single(warnings));
                Assert.True(warningHeldLock);
                Assert.Equal(!failBuild, File.Exists(Path.Combine(repository, "index.json")));
                using var releasedLock = File.Open(Path.Combine(output.Path, ".repository.pack.lock"), FileMode.Open, FileAccess.ReadWrite, FileShare.None);
            } finally {
                blocked?.Dispose();
                if (buildWorkspace != null) Directory.Delete(buildWorkspace, recursive: true);
            }
        }
        [Theory]
        [InlineData("null", "must be an array of strings")]
        [InlineData("[1]", "must be an array of strings")]
        [InlineData("[\"UI\"]", "invalid tag")]
        [InlineData("[\"ui\", \"ui\"]", "duplicate tag")]
        public async Task InvalidCatalogTags_CanBeReplacedExplicitly(string tags, string error) {
            // Verify that invalid catalog tags can be replaced explicitly.
            var workspace = Directory.CreateTempSubdirectory("xshell-publication-");
            try {
                // Preserve the catalog when no authored metadata can replace the invalid tags.
                var repository = Directory.CreateDirectory(Path.Combine(workspace.FullName, "repository")).FullName;
                var catalogPath = Path.Combine(repository, "index.json");
                var original = $$"""{ "type": "repository", "label": "Existing", "tags": {{tags}}, "modules": {} }""";
                File.WriteAllText(catalogPath, original);
                var publisher = new RepositoryPublisher();
                var token = TestContext.Current.CancellationToken;
                var exception = await Assert.ThrowsAsync<InvalidOperationException>(() => publisher.PublishAsync(repository,
                    (_, _) => throw new InvalidOperationException("The build must not run while retaining invalid tags."), token));
                Assert.Contains(error, exception.Message);
                Assert.Equal(original, File.ReadAllText(catalogPath));
                Assert.False(Directory.Exists(Path.Combine(repository, "demo")));

                // Replace the metadata and publish valid tags in the supplied order.
                var metadata = default(RepositoryMetadata) with { Tags = ["ui", "framework"] };
                await publisher.PublishAsync(repository, async (_, _) => [await BuildAsync(workspace.FullName, "demo")], token, metadata);
                using var catalog = JsonDocument.Parse(File.ReadAllText(catalogPath));
                Assert.Equal("", catalog.RootElement.GetProperty("label").GetString());
                Assert.Equal(metadata.Tags, catalog.RootElement.GetProperty("tags").EnumerateArray().Select(tag => tag.GetString()));
                Assert.True(catalog.RootElement.GetProperty("modules").TryGetProperty("demo", out _));
            } finally {
                workspace.Delete(recursive: true);
            }
        }
        [Fact]
        public async Task CancellationBeforeAndDuringPreflightReleasesTheStableLock() {
            // Verify that cancellation before and during preflight releases the stable lock.
            var workspace = Directory.CreateTempSubdirectory("xshell-publication-");
            try {
                var repository = Path.Combine(workspace.FullName, "repository");
                var lockPath = Path.Combine(workspace.FullName, ".repository.pack.lock");
                var publisher = new RepositoryPublisher();
                var package = await BuildAsync(workspace.FullName, "demo");
                using var cancelled = new CancellationTokenSource();

                // cancellation before publication leaves the destination and its lock untouched
                cancelled.Cancel();
                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([package]), cancelled.Token));
                Assert.False(File.Exists(lockPath));
                Assert.False(Directory.Exists(repository));

                // cancel while the publisher holds the lock and enumerates its incoming packages
                using var interrupted = new CancellationTokenSource();
                string? interruptedWorkspace = null;
                Task<IReadOnlyList<BuiltPackage>> Interrupt(string buildWorkspace, CancellationToken _) {
                    // Leave a partial build in the workspace while checking that publication still holds the lock.
                    interruptedWorkspace = buildWorkspace;
                    File.WriteAllText(Path.Combine(buildWorkspace, "partial"), "build");
                    Assert.Throws<IOException>(() => {
                        using var competingLock = new FileStream(lockPath, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
                    });
                    interrupted.Cancel();
                    return Task.FromResult<IReadOnlyList<BuiltPackage>>([package]);
                }
                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => publisher.PublishAsync(repository, Interrupt, interrupted.Token));
                Assert.NotNull(interruptedWorkspace);
                Assert.False(Directory.Exists(interruptedWorkspace));
                Assert.True(File.Exists(lockPath));
                Assert.False(Directory.Exists(repository));
                Assert.True(Directory.Exists(package.StagedDirectory));

                // reuse the same lock and staged package on retry
                await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([package]), TestContext.Current.CancellationToken);
                Assert.True(File.Exists(Path.Combine(repository, "index.json")));
                Assert.True(File.Exists(Path.Combine(repository, package.RelativeDirectory, "module.zip")));
            } finally {
                workspace.Delete(recursive: true);
            }
        }
        [Fact]
        public async Task CompetingLockHandleRejectsPublicationUntilReleased() {
            // Verify that competing lock handle rejects publication until released.
            var workspace = Directory.CreateTempSubdirectory("xshell-publication-");
            try {
                var repository = Path.Combine(workspace.FullName, "repository");
                var lockPath = Path.Combine(workspace.FullName, ".repository.pack.lock");
                var package = await BuildAsync(workspace.FullName, "demo");
                var publisher = new RepositoryPublisher();
                var token = TestContext.Current.CancellationToken;

                // use the actual sibling lock to force contention independently of writer timing
                using (var competingLock = new FileStream(lockPath, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None)) {
                    var exception = await Assert.ThrowsAsync<IOException>(() => publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([package]), token));
                    Assert.Contains("publication lock", exception.Message);
                    Assert.False(Directory.Exists(repository));
                }

                await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([package]), token);
                Assert.Equal("index.json", Path.GetFileName(Assert.Single(Directory.GetFiles(repository, "index.json", SearchOption.TopDirectoryOnly))));
                Assert.True(File.Exists(lockPath));
            } finally {
                workspace.Delete(recursive: true);
            }
        }
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task TemporarilyLockedStagedArchiveDelaysPublication(bool cancel) {
            // Verify how publication handles a staged archive that remains temporarily locked on Windows.
            Assert.SkipUnless(OperatingSystem.IsWindows(), "Windows file sharing can block renaming a directory with an open archive.");
            var workspace = Directory.CreateTempSubdirectory("xshell-publication-");
            try {
                var package = await BuildAsync(workspace.FullName, "demo");
                var target = Path.Combine(workspace.FullName, "installed");
                using var token = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);

                // Deny the first rename by withholding delete sharing on one of the staged files.
                Task publication;
                using (var reader = new FileStream(Path.Combine(package.StagedDirectory, "module.zip"), FileMode.Open, FileAccess.Read, FileShare.Read)) {
                    publication = RepositoryPublisher.InstallGenerationAsync(package.StagedDirectory, target, token.Token);
                    Assert.False(publication.IsCompleted);
                    Assert.False(Directory.Exists(target));
                    if (cancel) token.Cancel();
                }
                if (cancel) {
                    await Assert.ThrowsAnyAsync<OperationCanceledException>(() => publication);
                    Assert.False(Directory.Exists(target));
                    Assert.True(Directory.Exists(package.StagedDirectory));
                } else {
                    await publication;
                    Assert.True(File.Exists(Path.Combine(target, "module.zip")));
                }
            } finally {
                workspace.Delete(recursive: true);
            }
        }
        [Theory]
        [InlineData("demo", "1.0.0", "1.0.0-rc.1")]
        [InlineData("xshell", "1.0.0-rc.1", "1.0.0")]
        [InlineData("demo", "1.0.0+build.1", "1.0.0+build.2")]
        public async Task DefaultRetentionRemovesOnlySupersededGenerationsOfThePublishedVersion(string id, string version, string otherVersion) {
            // Verify that default retention removes only superseded generations of the published version.
            var workspace = Directory.CreateTempSubdirectory("xshell-publication-");
            try {
                var repository = Path.Combine(workspace.FullName, "repository");
                var catalogPath = Path.Combine(repository, "index.json");
                var module = Path.Combine(repository, id);
                var publisher = new RepositoryPublisher();
                var token = TestContext.Current.CancellationToken;

                // Accumulate two published generations, with a similarly named version selected separately.
                var first = await BuildAsync(workspace.FullName, id, version, "First");
                var other = await BuildAsync(workspace.FullName, id, otherVersion);
                await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([first, other]), token);
                var second = await BuildAsync(workspace.FullName, id, version, "Second");
                await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([second]), token, keepGenerations: true);
                Assert.True(File.Exists(Path.Combine(repository, first.RelativeDirectory, "module.zip")));
                var history = RepositoryIndexBuilder.ParseProduction(File.ReadAllText(catalogPath)).Modules[id];
                Assert.Equal([first.Hash, other.Hash, second.Hash], history.Select(entry => entry.Hash));

                // Reselect an indexed historical generation and keep its existing immutable bytes.
                await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([first]), token, keepGenerations: true);
                history = RepositoryIndexBuilder.ParseProduction(File.ReadAllText(catalogPath)).Modules[id];
                Assert.Equal([other.Hash, second.Hash, first.Hash], history.Select(entry => entry.Hash));
                Assert.True(File.Exists(Path.Combine(repository, second.RelativeDirectory, "module.zip")));

                // Include an abandoned generation, a similarly named generation of another version, and unrelated entries.
                var abandoned = Directory.CreateDirectory(Path.Combine(module, $"{version}.0000000000000000000000000000000000000000000000000000000000000000"));
                var otherHistory = Directory.CreateDirectory(Path.Combine(module, $"{otherVersion}.0000000000000000000000000000000000000000000000000000000000000000"));
                var unrelatedHistory = Directory.CreateDirectory(Path.Combine(repository, "unrelated", $"{version}.0000000000000000000000000000000000000000000000000000000000000000"));
                var unknown = Directory.CreateDirectory(Path.Combine(module, $"{version}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"));
                var legacy = Directory.CreateDirectory(Path.Combine(module, $"{version}.0000000000000000"));
                var legacyArtifact = Path.Combine(legacy.FullName, "index.json");
                File.WriteAllText(legacyArtifact, "legacy generation bytes");
                var unrelatedFile = Path.Combine(module, $"{version}.1111111111111111111111111111111111111111111111111111111111111111");
                File.WriteAllText(unrelatedFile, "preserve");

                // The default policy prunes all older hashes of the published version.
                var latest = await BuildAsync(workspace.FullName, id, version, "Latest");
                await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([latest]), token);
                var versions = RepositoryIndexBuilder.ParseProduction(File.ReadAllText(catalogPath)).Modules[id];
                Assert.Equal([other.Hash, latest.Hash], versions.Select(entry => entry.Hash));
                Assert.Equal([otherVersion, version], versions.Select(entry => entry.Version));
                Assert.True(File.Exists(Path.Combine(repository, latest.RelativeDirectory, "module.zip")));
                Assert.True(File.Exists(Path.Combine(repository, other.RelativeDirectory, "module.zip")));
                Assert.False(Directory.Exists(Path.Combine(repository, first.RelativeDirectory)));
                Assert.False(Directory.Exists(Path.Combine(repository, second.RelativeDirectory)));
                Assert.False(Directory.Exists(abandoned.FullName));
                Assert.True(Directory.Exists(otherHistory.FullName));
                Assert.True(Directory.Exists(unrelatedHistory.FullName));
                Assert.True(Directory.Exists(unknown.FullName));
                Assert.Equal("legacy generation bytes", File.ReadAllText(legacyArtifact));
                Assert.Equal("preserve", File.ReadAllText(unrelatedFile));
            } finally {
                workspace.Delete(recursive: true);
            }
        }
        [Fact]
        public async Task FailedBuildValidationAndCorruptedCopyPreservePreviouslyPublishedGenerations() {
            // Verify that failed build validation and corrupted copy preserve previously published generations.
            var workspace = Directory.CreateTempSubdirectory("xshell-publication-");
            try {
                var repository = Path.Combine(workspace.FullName, "repository");
                var catalogPath = Path.Combine(repository, "index.json");
                var publisher = new RepositoryPublisher();
                var token = TestContext.Current.CancellationToken;
                var original = await BuildAsync(workspace.FullName, "demo");
                await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([original]), token);
                var previous = File.ReadAllBytes(catalogPath);
                var history = Directory.CreateDirectory(Path.Combine(repository, "demo", "1.0.0.0000000000000000000000000000000000000000000000000000000000000000"));

                // A failed build never reaches cleanup.
                await Assert.ThrowsAsync<InvalidOperationException>(() => publisher.PublishAsync(repository,
                    (_, _) => throw new InvalidOperationException("Package build failed."), token));
                Assert.Equal(previous, File.ReadAllBytes(catalogPath));
                Assert.True(Directory.Exists(history.FullName));

                var incoming = await BuildAsync(workspace.FullName, "demo", label: "Replacement");
                var other = await BuildAsync(workspace.FullName, "other");

                // Deny the second package's read after preflight has found both files.
                if (OperatingSystem.IsWindows()) {
                    using var blockedCopy = new FileStream(Path.Combine(other.StagedDirectory, "module.zip"), FileMode.Open, FileAccess.Read, FileShare.None);
                    await Assert.ThrowsAnyAsync<IOException>(() => publisher.PublishAsync(repository, (_, _) =>
                        Task.FromResult<IReadOnlyList<BuiltPackage>>([incoming, other]), token));
                    Assert.Equal(previous, File.ReadAllBytes(catalogPath));
                    Assert.False(Directory.Exists(Path.Combine(repository, incoming.RelativeDirectory)));
                    Assert.False(Directory.Exists(Path.Combine(workspace.FullName, ".repository.pack.tmp")));
                }

                await Assert.ThrowsAsync<InvalidOperationException>(() => publisher.PublishAsync(repository, (_, _) =>
                    Task.FromResult<IReadOnlyList<BuiltPackage>>([incoming with { StagedDirectory = Path.Combine(workspace.FullName, "missing") }]), token));
                Assert.Equal(previous, File.ReadAllBytes(catalogPath));
                Assert.True(Directory.Exists(history.FullName));

                // Corrupt the second ZIP. No package in the batch can be installed before every copied artifact passes validation.
                File.WriteAllText(Path.Combine(other.StagedDirectory, "module.zip"), "damaged");
                var corruption = await Assert.ThrowsAsync<InvalidOperationException>(() => publisher.PublishAsync(repository, (_, _) =>
                    Task.FromResult<IReadOnlyList<BuiltPackage>>([incoming, other]), token));
                Assert.Contains("Copied package ZIP integrity", corruption.Message);
                Assert.Equal(previous, File.ReadAllBytes(catalogPath));
                Assert.True(File.Exists(Path.Combine(repository, original.RelativeDirectory, "module.zip")));
                Assert.False(Directory.Exists(Path.Combine(repository, incoming.RelativeDirectory)));
                Assert.False(Directory.Exists(Path.Combine(workspace.FullName, ".repository.pack.tmp")));
                Assert.True(Directory.Exists(history.FullName));
                Assert.False(Directory.Exists(Path.Combine(repository, other.RelativeDirectory)));
            } finally {
                workspace.Delete(recursive: true);
            }
        }
        [Theory]
        [InlineData("generation")]
        [InlineData("contents")]
        [InlineData("module")]
        [InlineData("repository")]
        public async Task CleanupLeavesFilesystemRedirectionsAndTheirTargetsAlone(string redirect) {
            // Verify that cleanup leaves filesystem redirections and their targets alone.
            var workspace = Directory.CreateTempSubdirectory("xshell-publication-");
            try {
                var repository = Path.Combine(workspace.FullName, "repository");
                var outside = Directory.CreateDirectory(Path.Combine(workspace.FullName, "outside")).FullName;
                var outsideFile = Path.Combine(outside, "unrelated.txt");
                File.WriteAllText(outsideFile, "preserve");
                var publisher = new RepositoryPublisher();
                var token = TestContext.Current.CancellationToken;
                var selected = await BuildAsync(workspace.FullName, "demo");
                await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([selected]), token);
                var module = Path.Combine(repository, "demo");
                var history = Path.Combine(module, "1.0.0.0000000000000000000000000000000000000000000000000000000000000000");

                // Redirect the generation, a child entry, or a parent on the path from the repository root.
                string linkPath, linkTarget;
                switch (redirect) {
                    case "generation":
                        linkPath = history;
                        linkTarget = outside;
                        break;
                    case "contents":
                        Directory.CreateDirectory(history);
                        linkPath = Path.Combine(history, "redirect");
                        linkTarget = outside;
                        break;
                    default:
                        Directory.CreateDirectory(history);
                        linkPath = redirect == "module" ? module : repository;
                        linkTarget = Path.Combine(outside, "redirected");
                        Directory.Move(linkPath, linkTarget);
                        break;
                }
                try {
                    Directory.CreateSymbolicLink(linkPath, linkTarget);
                } catch (Exception exception) when (exception is IOException or UnauthorizedAccessException or PlatformNotSupportedException) {
                    Assert.Skip($"Directory symbolic links are unavailable: {exception.Message}");
                }
                using var warnings = new StringWriter();
                var retry = await BuildAsync(workspace.FullName, "demo");
                await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([retry]), token,
                    reportWarning: warnings.WriteLineAsync);

                Assert.Contains("Warning:", warnings.ToString());
                Assert.Equal("preserve", File.ReadAllText(outsideFile));
                Assert.NotNull(new DirectoryInfo(linkPath).LinkTarget);
                Assert.True(Directory.Exists(history));
                Assert.True(File.Exists(Path.Combine(repository, selected.RelativeDirectory, "module.zip")));
            } finally {
                workspace.Delete(recursive: true);
            }
        }
        [Fact]
        public async Task BlockedCatalogReplacementPreservesOldSelectionsAndCanBeRetried() {
            // Verify that blocked catalog replacement preserves old selections and can be retried.
            Assert.SkipUnless(OperatingSystem.IsWindows(), "Windows file sharing can block replacing an index while allowing it to be read.");
            var workspace = Directory.CreateTempSubdirectory("xshell-publication-");
            try {
                var repository = Path.Combine(workspace.FullName, "repository");
                var catalogPath = Path.Combine(repository, "index.json");
                var publisher = new RepositoryPublisher();
                var token = TestContext.Current.CancellationToken;
                var original = await BuildAsync(workspace.FullName, "demo");
                await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([original]), token);
                var previous = await BuildAsync(workspace.FullName, "demo", label: "Previous");
                await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([previous]), token, keepGenerations: true);
                var oldCatalog = File.ReadAllBytes(catalogPath);
                var incoming = await BuildAsync(workspace.FullName, "demo", label: "Replacement");
                var originalDirectory = Path.Combine(repository, original.RelativeDirectory);
                var previousDirectory = Path.Combine(repository, previous.RelativeDirectory);

                // keep the old catalog readable and block the atomic replacement after the generation is installed
                using (var reader = new FileStream(catalogPath, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                    var error = await Assert.ThrowsAsync<IOException>(() => publisher.PublishAsync(repository,
                        (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([incoming]), token));
                    Assert.Contains("Cannot publish index", error.Message);
                    Assert.Equal(oldCatalog, File.ReadAllBytes(catalogPath));
                    Assert.True(File.Exists(Path.Combine(originalDirectory, "module.zip")));
                    Assert.True(File.Exists(Path.Combine(previousDirectory, "module.zip")));
                    Assert.True(File.Exists(Path.Combine(repository, incoming.RelativeDirectory, "index.json")));
                    Assert.Empty(Directory.GetFiles(repository, "*.tmp", SearchOption.AllDirectories));
                    Assert.False(Directory.Exists(Path.Combine(workspace.FullName, ".repository.pack.tmp")));
                }

                // rebuild the staging tree and retry without rewriting the completed generation
                var installedManifest = Path.Combine(repository, incoming.RelativeDirectory, "index.json");
                var installedTime = File.GetLastWriteTimeUtc(installedManifest);
                var retried = await BuildAsync(workspace.FullName, "demo", label: "Replacement");
                await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([retried]), token);
                var committed = RepositoryIndexBuilder.ParseProduction(File.ReadAllText(catalogPath));
                Assert.Equal(incoming.Hash, Assert.Single(committed.Modules["demo"]).Hash);
                Assert.Equal(installedTime, File.GetLastWriteTimeUtc(installedManifest));
                Assert.False(Directory.Exists(originalDirectory));
                Assert.False(Directory.Exists(previousDirectory));
            } finally {
                workspace.Delete(recursive: true);
            }
        }
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task CleanupFailureWarnsUnderTheLockAndCanBeRetried(bool cancelAfterCommit) {
            // Verify that cleanup failure warns under the lock and can be retried.
            Assert.SkipUnless(OperatingSystem.IsWindows(), "Windows file sharing can block deletion of an open archive.");
            var workspace = Directory.CreateTempSubdirectory("xshell-publication-");
            try {
                var repository = Path.Combine(workspace.FullName, "repository");
                var catalogPath = Path.Combine(repository, "index.json");
                var lockPath = Path.Combine(workspace.FullName, ".repository.pack.lock");
                var publisher = new RepositoryPublisher();
                var token = TestContext.Current.CancellationToken;
                var original = await BuildAsync(workspace.FullName, "demo");
                var incoming = await BuildAsync(workspace.FullName, "demo", label: "Replacement");
                await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([original]), token);
                var oldDirectory = Path.Combine(repository, original.RelativeDirectory);
                var history = Directory.CreateDirectory(Path.Combine(repository, "demo", "1.0.0.0000000000000000000000000000000000000000000000000000000000000000"));
                var warnings = new List<string>();
                using var cleanup = CancellationTokenSource.CreateLinkedTokenSource(token);

                // Force a real deletion failure and inspect the committed selection before the publisher releases its lock.
                using (var reader = new FileStream(Path.Combine(oldDirectory, "module.zip"), FileMode.Open, FileAccess.Read, FileShare.Read)) {
                    await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([incoming]), cleanup.Token, reportWarning: warning => {
                        Assert.Throws<IOException>(() => {
                            using var competingLock = new FileStream(lockPath, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
                        });
                        var committed = RepositoryIndexBuilder.ParseProduction(File.ReadAllText(catalogPath));
                        Assert.Equal(incoming.Hash, Assert.Single(committed.Modules["demo"]).Hash);
                        warnings.Add(warning);
                        if (cancelAfterCommit) cleanup.Cancel();
                        return Task.CompletedTask;
                    });
                    var warning = Assert.Single(warnings);
                    Assert.StartsWith("Warning:", warning);
                    Assert.Contains(oldDirectory, warning);
                    Assert.True(Directory.Exists(oldDirectory));
                    Assert.True(File.Exists(Path.Combine(repository, incoming.RelativeDirectory, "module.zip")));
                    if (!cancelAfterCommit) Assert.False(Directory.Exists(history.FullName));
                }

                // Repacking the identical selection completes cleanup without rewriting the index.
                var committed = File.ReadAllBytes(catalogPath);
                File.SetLastWriteTimeUtc(catalogPath, new DateTime(2001, 2, 3, 0, 0, 0, DateTimeKind.Utc));
                var writtenAt = File.GetLastWriteTimeUtc(catalogPath);
                var retry = await BuildAsync(workspace.FullName, "demo", label: "Replacement");
                await publisher.PublishAsync(repository, (_, _) => Task.FromResult<IReadOnlyList<BuiltPackage>>([retry]), token);
                Assert.False(Directory.Exists(oldDirectory));
                Assert.False(Directory.Exists(history.FullName));
                Assert.Equal(writtenAt, File.GetLastWriteTimeUtc(catalogPath));
                Assert.Equal(committed, File.ReadAllBytes(catalogPath));
            } finally {
                workspace.Delete(recursive: true);
            }
        }

        // methods private
        private static async Task<BuiltPackage> BuildAsync(string workspace, string id, string version = "1.0.0", string label = "Sample",
            string? stagingPath = null, bool publish = false) {
            // prepare a fresh staging directory with an actual package from the builder
            var source = Path.Combine(workspace, $"source-{Guid.NewGuid():N}", id);
            Directory.CreateDirectory(source);
            var descriptor = Path.Combine(source, "index.json");
            object configuration = new { type = "module", id, version, label };
            if (publish) {
                Directory.CreateDirectory(Path.Combine(source, "nested"));
                File.WriteAllText(Path.Combine(source, "nested", "file.txt"), "canonical");
                configuration = new { type = "module", id, version, label, package = new { publish = new[] { "/nested/file.txt" } } };
            }
            File.WriteAllText(descriptor, JsonSerializer.Serialize(configuration));
            var token = TestContext.Current.CancellationToken;
            var builder = new PackageBuilder();
            var module = await builder.ReadSourceAsync(descriptor, token);
            return await builder.BuildAsync(module, stagingPath ?? Path.Combine(workspace, $"stage-{Guid.NewGuid():N}"), token);
        }
    }
}
