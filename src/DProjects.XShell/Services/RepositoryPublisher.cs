namespace DProjects.XShell.Services {

    internal sealed class RepositoryPublisher {

        // consts
        private const string IndexName = "index.json";

        // methods
        internal async Task<IReadOnlyList<BuiltPackage>> PublishAsync(string repositoryPath,
            Func<CancellationToken, Task<IReadOnlyList<BuiltPackage>>> buildPackages, CancellationToken cancellationToken,
            RepositoryMetadata metadata = default, bool keepGenerations = false, Func<string, Task>? reportWarning = null) {
            // Hold the stable sibling lock from catalog read through post-commit cleanup.
            cancellationToken.ThrowIfCancellationRequested();
            repositoryPath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(repositoryPath));
            var parent = Path.GetDirectoryName(repositoryPath) ?? throw new InvalidOperationException("The repository directory must have a parent for its publication lock.");
            Directory.CreateDirectory(parent);
            var lockPath = Path.Combine(parent, $".{Path.GetFileName(repositoryPath)}.pack.lock");
            using var publicationLock = AcquireLock(lockPath);
            if (File.Exists(repositoryPath)) throw new IOException($"Cannot publish repository '{repositoryPath}': a file occupies its path.");

            // Read the root selection before building any packages. Legacy indexes require an explicit migration.
            var catalogPath = Path.Combine(repositoryPath, IndexName);
            RequireFilePath(catalogPath);
            var previousContent = File.Exists(catalogPath) ? await File.ReadAllTextAsync(catalogPath, cancellationToken) : null;
            var previous = previousContent == null ? null : RepositoryIndexBuilder.ParseProduction(previousContent, readTags: metadata.Tags == null);
            var directories = Directory.Exists(repositoryPath) ? Directory.GetDirectories(repositoryPath) : [];
            if ((previous == null || previous.Modules.Count == 0) && directories.Any(directory => ModuleIds.IsValid(Path.GetFileName(directory))
                && File.Exists(Path.Combine(directory, IndexName)))) {
                throw new InvalidOperationException(RepositoryIndexBuilder.LegacyIndexError);
            }

            // Build every incoming package and prepare the complete catalog in memory.
            var packages = await buildPackages(cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            var merged = RepositoryIndexBuilder.MergeProduction(previous, packages, metadata);
            var catalog = RepositoryIndexBuilder.CreateJson(merged);

            // Validate every incoming target before installing any generation.
            var builder = new PackageBuilder();
            var directoryNames = directories.Select(path => Path.GetFileName(path)).ToHashSet(StringComparer.Ordinal);
            var pendingPackages = new List<(string Source, string Target)>();
            var validatedPackages = new HashSet<string>(StringComparer.Ordinal);
            foreach (var package in packages) {
                cancellationToken.ThrowIfCancellationRequested();
                var modulePath = Path.Combine(repositoryPath, package.Id);
                if (File.Exists(modulePath) || (Directory.Exists(modulePath) && !directoryNames.Contains(package.Id))) {
                    throw new IOException($"Cannot publish module '{package.Id}': its directory path '{modulePath}' is occupied by a conflicting entry.");
                }
                var target = Path.Combine(repositoryPath, package.RelativeDirectory);
                if (Directory.Exists(target)) {
                    await builder.ValidateExistingPackageAsync(target, package, cancellationToken);
                    validatedPackages.Add(package.RelativeDirectory);
                    continue;
                }
                if (File.Exists(target)) throw new IOException($"Cannot publish immutable package '{target}': a file occupies its path.");
                PackageBuilder.ValidatePackageFiles(package.StagedDirectory);
                pendingPackages.Add((package.StagedDirectory, target));
            }

            // Validate previously indexed selections that were not already checked against a staged generation.
            if (previous != null) {
                foreach (var (id, versions) in previous.Modules) {
                    foreach (var (version, entry) in versions) {
                        cancellationToken.ThrowIfCancellationRequested();
                        var relativePath = Path.Combine(id, $"{version}.{entry.Hash}");
                        if (!validatedPackages.Contains(relativePath)) {
                            await builder.ValidateSelectedPackageAsync(Path.Combine(repositoryPath, relativePath), id, version, entry, cancellationToken);
                        }
                    }
                }
            }

            // Install all artifacts before the only catalog write. A retry can reuse already installed generations.
            cancellationToken.ThrowIfCancellationRequested();
            Directory.CreateDirectory(repositoryPath);
            foreach (var (source, target) in pendingPackages) {
                cancellationToken.ThrowIfCancellationRequested();
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                Directory.Move(source, target);
            }
            cancellationToken.ThrowIfCancellationRequested();
            if (catalog != previousContent) await WriteIndexAsync(catalogPath, catalog, cancellationToken);
            if (!keepGenerations) await CleanupGenerationsAsync(repositoryPath, merged, packages, reportWarning, cancellationToken);
            return packages;
        }

        // private methods
        private static async Task CleanupGenerationsAsync(string repositoryPath, RepositoryIndex committed, IReadOnlyList<BuiltPackage> packages,
            Func<string, Task>? reportWarning, CancellationToken cancellationToken) {
            // Enumerate only the modules in this publication after the catalog has been committed or confirmed unchanged.
            foreach (var package in packages) {
                if (cancellationToken.IsCancellationRequested) return;
                var module = new DirectoryInfo(Path.Combine(repositoryPath, package.Id));
                DirectoryInfo[] generations;
                try {
                    if (HasRedirectedPath(module)) throw new IOException("The module path contains a filesystem redirection.");
                    generations = module.GetDirectories();
                } catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) {
                    await WarnCleanupAsync(reportWarning, module.FullName, exception.Message);
                    continue;
                }

                // Split at the final dot so prerelease and build metadata stay part of the exact version.
                var selectedHash = committed.Modules[package.Id][package.Version].Hash;
                foreach (var generation in generations) {
                    if (cancellationToken.IsCancellationRequested) return;
                    var separator = generation.Name.LastIndexOf('.');
                    if (separator < 0 || generation.Name[..separator] != package.Version) continue;
                    var hash = generation.Name[(separator + 1)..];
                    if (!RepositoryIndexBuilder.IsValidGenerationHash(hash) || hash == selectedHash) continue;

                    // Skip redirected paths or contents before deleting the recognized generation.
                    try {
                        if (!ServerConfigurationContext.IsInside(generation.FullName, module.FullName) ||
                            HasRedirectedPath(generation) || ContainsRedirectedEntry(generation)) {
                            throw new IOException("The generation path or contents cannot be safely removed.");
                        }
                        if (cancellationToken.IsCancellationRequested) return;
                        generation.Delete(recursive: true);
                    } catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) {
                        await WarnCleanupAsync(reportWarning, generation.FullName, exception.Message);
                    }
                }
            }
        }

        private static bool HasRedirectedPath(DirectoryInfo directory) {
            // Check ancestors from the filesystem root before inspecting a child path.
            return (directory.Parent is DirectoryInfo parent && HasRedirectedPath(parent)) ||
                (File.GetAttributes(directory.FullName) & FileAttributes.ReparsePoint) != 0;
        }

        private static bool ContainsRedirectedEntry(DirectoryInfo directory) {
            // Inspect entries without descending into a redirected directory.
            var pending = new Stack<DirectoryInfo>();
            pending.Push(directory);
            while (pending.TryPop(out var folder)) {
                foreach (var entry in folder.EnumerateFileSystemInfos()) {
                    if ((entry.Attributes & FileAttributes.ReparsePoint) != 0) return true;
                    if (entry is DirectoryInfo child) pending.Push(child);
                }
            }
            return false;
        }

        private static Task WarnCleanupAsync(Func<string, Task>? reportWarning, string path, string reason) =>
            reportWarning?.Invoke($"Warning: Could not clean up superseded generations at '{path}': {reason}") ?? Task.CompletedTask;

        private static FileStream AcquireLock(string lockPath) {
            try {
                return new FileStream(lockPath, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            } catch (IOException exception) {
                throw new IOException($"Cannot acquire XShell package repository publication lock '{lockPath}'; another pack may be publishing.", exception);
            }
        }
        private static void RequireFilePath(string path) {
            if (Directory.Exists(path)) throw new IOException($"Cannot publish index '{path}': a directory occupies its path.");
        }
        private static async Task WriteIndexAsync(string path, string content, CancellationToken cancellationToken) {
            // rename a complete temporary file on the same filesystem to publish a single index atomically
            var temporary = Path.Combine(Path.GetDirectoryName(path)!, $".{IndexName}.{Guid.NewGuid():N}.tmp");
            try {
                await File.WriteAllTextAsync(temporary, content, cancellationToken);
                cancellationToken.ThrowIfCancellationRequested();
                File.Move(temporary, path, overwrite: true);
            } catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) {
                throw new IOException($"Cannot publish index '{path}'.", exception);
            } finally {
                File.Delete(temporary);
            }
        }
    }
}
