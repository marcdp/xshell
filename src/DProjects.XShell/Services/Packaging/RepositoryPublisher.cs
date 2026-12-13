using DProjects.XShell.Services.Modules;

namespace DProjects.XShell.Services.Packaging {

    // Installs completed generations and commits repository selections under the publication lock.
    internal sealed class RepositoryPublisher {

        // fields
        private const string IndexName = "index.json";
        private const int WindowsAccessDenied = unchecked((int)0x80070005);
        private const int WindowsSharingViolation = unchecked((int)0x80070020);
        private const int WindowsLockViolation = unchecked((int)0x80070021);

        // methods
        internal async Task<IReadOnlyList<BuiltPackage>> PublishAsync(string repositoryPath,
            Func<string, CancellationToken, Task<IReadOnlyList<BuiltPackage>>> buildPackages, CancellationToken cancellationToken,
            RepositoryMetadata? metadata = null, bool keepGenerations = false, Func<string, Task>? reportWarning = null, string? sourcePath = null) {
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
            var previous = previousContent == null ? null : RepositoryIndexBuilder.ParseProduction(previousContent, readTags: metadata == null);
            var directories = Directory.Exists(repositoryPath) ? Directory.GetDirectories(repositoryPath) : [];
            if ((previous == null || previous.Modules.Count == 0) && directories.Any(directory => ModuleIds.IsValid(Path.GetFileName(directory))
                && File.Exists(Path.Combine(directory, IndexName)))) {
                throw new InvalidOperationException(RepositoryIndexBuilder.LegacyIndexError);
            }

            // Recover only the reserved sibling and allocate a private workspace for this execution.
            var staging = new DirectoryInfo(Path.Combine(parent, $".{Path.GetFileName(repositoryPath)}.pack.tmp"));
            // Resolve system temp aliases before reserving the XShell workspace hierarchy.
            var systemTemp = PhysicalPaths.ResolveLinks(new DirectoryInfo(Path.GetTempPath()));
            var workspaceRoot = new DirectoryInfo(Path.Combine(systemTemp, "xshell", "pack"));
            if (sourcePath != null) sourcePath = PhysicalPaths.ResolveLinks(new DirectoryInfo(sourcePath));
            if (PathsOverlap(workspaceRoot.FullName, repositoryPath) || PathsOverlap(workspaceRoot.FullName, staging.FullName) ||
                (sourcePath != null && (PathsOverlap(staging.FullName, sourcePath) || PathsOverlap(workspaceRoot.FullName, sourcePath)))) {
                throw new IOException("Pack source and repository paths must be separate from the reserved temporary directories.");
            }
            await DeleteTemporaryDirectoryAsync(staging, publication: true, cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            RequireUnredirectedDirectory(workspaceRoot);
            var workspace = workspaceRoot.CreateSubdirectory(Guid.NewGuid().ToString("N"));
            var stagingCreated = false;
            try {
                var packages = await buildPackages(workspace.FullName, cancellationToken);
                return await PublishPackagesAsync(packages);
            } finally {
                if (stagingCreated) await CleanupTemporaryDirectoryAsync(staging, publication: true, reportWarning);
                await CleanupTemporaryDirectoryAsync(workspace, publication: false, reportWarning);
            }

            async Task<IReadOnlyList<BuiltPackage>> PublishPackagesAsync(IReadOnlyList<BuiltPackage> packages) {
                // Install completed packages before publishing their catalog selections.
                cancellationToken.ThrowIfCancellationRequested();

                // Validate every incoming target and resolve its actual manifest digest before merging the catalog.
                var builder = new PackageBuilder();
                var directoryNames = directories.Select(path => Path.GetFileName(path)).ToHashSet(StringComparer.Ordinal);
                var pendingPackages = new List<BuiltPackage>();
                var validatedPackages = new HashSet<string>(StringComparer.Ordinal);
                var publishedPackages = new List<BuiltPackage>(packages.Count);
                foreach (var package in packages) {
                    cancellationToken.ThrowIfCancellationRequested();
                    RepositoryIndexBuilder.ValidatePackageIdentity(package);
                    var modulePath = Path.Combine(repositoryPath, package.Id);
                    if (File.Exists(modulePath) || (Directory.Exists(modulePath) && !directoryNames.Contains(package.Id))) {
                        throw new IOException($"Cannot publish module '{package.Id}': its directory path '{modulePath}' is occupied by a conflicting entry.");
                    }
                    var target = Path.Combine(repositoryPath, package.RelativeDirectory);
                    if (Directory.Exists(target)) {
                        var selected = previous?.Modules.GetValueOrDefault(package.Id)?.GetValueOrDefault(package.Version);
                        var indexedIntegrity = selected != null && selected.Hash == package.Hash ? selected.Published["/" + ManifestFileNames.Json] : null;
                        var (manifestIntegrity, zipIntegrity) = await builder.ValidateExistingPackageAsync(target, package, indexedIntegrity, cancellationToken);
                        publishedPackages.Add(package with { ManifestIntegrity = manifestIntegrity, ZipIntegrity = zipIntegrity });
                        validatedPackages.Add(package.RelativeDirectory);
                        continue;
                    }
                    if (File.Exists(target)) throw new IOException($"Cannot publish immutable package '{target}': a file occupies its path.");
                    PackageBuilder.ValidatePackageFiles(package.StagedDirectory, package.PublishedFiles);
                    pendingPackages.Add(package);
                    publishedPackages.Add(package);
                }
                var merged = RepositoryIndexBuilder.MergeProduction(previous, publishedPackages, metadata);
                var catalog = RepositoryIndexBuilder.CreateJson(merged);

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

                // Reserve destination-local staging for completed packages or a changed catalog.
                var catalogChanged = catalog != previousContent;
                if (pendingPackages.Count != 0 || catalogChanged) {
                    // Reject mounts and redirections that could turn a sibling catalog move into a copy.
                    RequireUnredirectedDirectory(new DirectoryInfo(repositoryPath));
                    if (!OperatingSystem.IsWindows() && DriveInfo.GetDrives().Any(drive =>
                        string.Equals(Path.TrimEndingDirectorySeparator(drive.Name), repositoryPath,
                            OperatingSystem.IsMacOS() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal))) {
                        throw new IOException($"Cannot publish repository '{repositoryPath}': its reserved sibling staging must be on the same filesystem.");
                    }
                    if (RequireUnredirectedDirectory(staging)) throw new IOException($"Pack publication staging already exists: '{staging.FullName}'.");
                    staging.Create();
                    stagingCreated = true;
                }

                // Copy complete packages across filesystems and validate the whole batch before installing any of it.
                foreach (var package in pendingPackages) {
                    cancellationToken.ThrowIfCancellationRequested();
                    var source = new DirectoryInfo(package.StagedDirectory);
                    if (PhysicalPaths.HasRedirectedPath(source) || ContainsRedirectedEntry(source)) {
                        throw new IOException($"Cannot copy redirected package artifacts from '{source.FullName}'.");
                    }
                    var copy = staging.CreateSubdirectory(package.RelativeDirectory).FullName;
                    // Finish the manifest first so recovery can identify any later partial artifacts.
                    await CopyArtifactAsync(source.FullName, copy, ManifestFileNames.Json, cancellationToken);
                    if (package.PublishedFiles.Count != 0 &&
                        await ArtifactIntegrity.ComputeFileAsync(Path.Combine(copy, ManifestFileNames.Json), cancellationToken) != package.ManifestIntegrity) {
                        throw new InvalidOperationException($"Copied package manifest integrity does not match the repository index: {copy}");
                    }
                    await CopyArtifactAsync(source.FullName, copy, PackageBuilder.ArchiveName, cancellationToken);
                    foreach (var file in package.PublishedFiles) {
                        cancellationToken.ThrowIfCancellationRequested();
                        Directory.CreateDirectory(Path.GetDirectoryName(Path.Combine(copy, file))!);
                        await CopyArtifactAsync(source.FullName, copy, file, cancellationToken);
                    }
                    await builder.ValidateCopiedPackageAsync(copy, package, cancellationToken);
                }

                // Install with same-filesystem moves before the only catalog write.
                cancellationToken.ThrowIfCancellationRequested();
                if (stagingCreated) RequireUnredirectedDirectory(new DirectoryInfo(repositoryPath));
                Directory.CreateDirectory(repositoryPath);
                foreach (var package in pendingPackages) {
                    cancellationToken.ThrowIfCancellationRequested();
                    var target = Path.Combine(repositoryPath, package.RelativeDirectory);
                    var module = new DirectoryInfo(Path.GetDirectoryName(target)!);
                    RequireUnredirectedDirectory(module);
                    module.Create();
                    await InstallGenerationAsync(Path.Combine(staging.FullName, package.RelativeDirectory), target, cancellationToken);
                }
                cancellationToken.ThrowIfCancellationRequested();
                if (catalogChanged) await WriteIndexAsync(catalogPath, Path.Combine(staging.FullName, IndexName), catalog, cancellationToken);
                if (!keepGenerations) await CleanupGenerationsAsync(repositoryPath, merged, publishedPackages, reportWarning, cancellationToken);
                return publishedPackages;
            }
        }
        internal static async Task InstallGenerationAsync(string source, string target, CancellationToken cancellationToken) {
            // Windows can report access denied when even one file in the staged directory is briefly open.
            const int retryLimit = 6;
            for (var attempt = 0; ; attempt++) {
                cancellationToken.ThrowIfCancellationRequested();
                try {
                    Directory.Move(source, target);
                    return;
                } catch (IOException exception) when (OperatingSystem.IsWindows() && attempt < retryLimit &&
                    (exception.HResult is WindowsAccessDenied or WindowsSharingViolation or WindowsLockViolation) &&
                    Directory.Exists(source) && !Path.Exists(target)) {
                    await Task.Delay(100 << attempt, cancellationToken);
                } catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) {
                    throw new IOException($"Cannot install immutable package from '{source}' to '{target}': {exception.Message}", exception);
                }
            }
        }

        // methods private
        private static bool PathsOverlap(string first, string second) {
            // Detect when one path addresses the same location as another or one of its descendants.
            return PhysicalPaths.IsInside(first, second) || PhysicalPaths.IsInside(second, first);
        }
        private static bool RequireUnredirectedDirectory(DirectoryInfo directory) {
            // Check ancestors before looking up an entry, including dangling redirections.
            if (directory.Parent is DirectoryInfo parent && !RequireUnredirectedDirectory(parent)) return false;
            FileAttributes attributes;
            try {
                attributes = File.GetAttributes(directory.FullName);
            } catch (FileNotFoundException) {
                return false;
            } catch (DirectoryNotFoundException) {
                return false;
            }
            if ((attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != FileAttributes.Directory) {
                throw new IOException($"Reserved Pack path '{directory.FullName}' must be an ordinary directory. Move the conflicting entry before retrying.");
            }
            return true;
        }
        private static async Task DeleteTemporaryDirectoryAsync(DirectoryInfo directory, bool publication, CancellationToken cancellationToken) {
            // Callers supply only the reserved repository sibling or the current execution's workspace.
            if (!RequireUnredirectedDirectory(directory)) return;
            if (ContainsRedirectedEntry(directory)) {
                throw new IOException($"Pack temporary directory '{directory.FullName}' contains a filesystem redirection. Inspect it before retrying.");
            }
            if (publication) {
                // Accept a partial catalog, partial package copies, and empty staging directories.
                foreach (var module in directory.EnumerateFileSystemInfos()) {
                    cancellationToken.ThrowIfCancellationRequested();
                    if (module is FileInfo && module.Name == IndexName) continue;
                    if (module is not DirectoryInfo moduleDirectory || !ModuleIds.IsValid(module.Name)) throw UnexpectedStagingEntry(module);
                    foreach (var generation in moduleDirectory.EnumerateFileSystemInfos()) {
                        var separator = generation.Name.LastIndexOf('.');
                        if (generation is not DirectoryInfo generationDirectory || separator < 0 ||
                            !ModuleManifest.IsValidVersion(generation.Name[..separator]) ||
                            !RepositoryIndexBuilder.IsValidGenerationHash(generation.Name[(separator + 1)..])) throw UnexpectedStagingEntry(generation);
                        try {
                            await PackageBuilder.ValidateInterruptedPackageAsync(generationDirectory, module.Name, generation.Name[..separator],
                                generation.Name[(separator + 1)..], cancellationToken);
                        } catch (Exception exception) when (exception is IOException or InvalidOperationException or System.Text.Json.JsonException) {
                            throw new IOException($"Unexpected entry in Pack publication staging: '{generation.FullName}'. Inspect the staging directory and move the conflicting entry before retrying.", exception);
                        }
                    }
                }
            }
            directory.Delete(recursive: true);
        }
        private static IOException UnexpectedStagingEntry(FileSystemInfo entry) {
            // Report an unrecognized entry in the reserved package staging directory.
            return new($"Unexpected entry in Pack publication staging: '{entry.FullName}'. Inspect the staging directory and move the conflicting entry before retrying.");
        }
        private static async Task CleanupTemporaryDirectoryAsync(DirectoryInfo directory, bool publication, Func<string, Task>? reportWarning) {
            // Clear the reserved staging location so a later publication can start cleanly.
            try {
                await DeleteTemporaryDirectoryAsync(directory, publication, CancellationToken.None);
            } catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) {
                await WarnTemporaryCleanupAsync(directory.FullName, exception, reportWarning);
            }
        }
        private static async Task WarnTemporaryCleanupAsync(string path, Exception exception, Func<string, Task>? reportWarning) {
            // A diagnostic failure must not change the result of publication.
            try {
                if (reportWarning != null) await reportWarning($"Warning: Could not clean up Pack temporary path '{path}': {exception.Message}");
            } catch (Exception) { }
        }
        private static async Task CopyArtifactAsync(string source, string target, string name, CancellationToken cancellationToken) {
            // Copy a completed package artifact into repository staging.
            await using var input = File.OpenRead(Path.Combine(source, name));
            await using var output = new FileStream(Path.Combine(target, name), FileMode.CreateNew, FileAccess.Write, FileShare.None);
            await input.CopyToAsync(output, cancellationToken);
        }
        private static async Task CleanupGenerationsAsync(string repositoryPath, RepositoryIndex committed, IReadOnlyList<BuiltPackage> packages,
            Func<string, Task>? reportWarning, CancellationToken cancellationToken) {
            // Enumerate only the modules in this publication after the catalog has been committed or confirmed unchanged.
            foreach (var package in packages) {
                if (cancellationToken.IsCancellationRequested) return;
                var module = new DirectoryInfo(Path.Combine(repositoryPath, package.Id));
                DirectoryInfo[] generations;
                try {
                    if (PhysicalPaths.HasRedirectedPath(module)) throw new IOException("The module path contains a filesystem redirection.");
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
                        if (!PhysicalPaths.IsInside(generation.FullName, module.FullName) ||
                            PhysicalPaths.HasRedirectedPath(generation) || ContainsRedirectedEntry(generation)) {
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
        private static Task WarnCleanupAsync(Func<string, Task>? reportWarning, string path, string reason) {
            // Report a cleanup failure without replacing the publication outcome.
            return reportWarning?.Invoke($"Warning: Could not clean up superseded generations at '{path}': {reason}") ?? Task.CompletedTask;
        }
        private static FileStream AcquireLock(string lockPath) {
            // Serialize writers through the repository's publication lock.
            try {
                return new FileStream(lockPath, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            } catch (IOException exception) {
                throw new IOException($"Cannot acquire XShell package repository publication lock '{lockPath}'; another pack may be publishing.", exception);
            }
        }
        private static void RequireFilePath(string path) {
            // Reject repository paths that cannot safely hold the required file.
            if (Directory.Exists(path)) throw new IOException($"Cannot publish index '{path}': a directory occupies its path.");
        }
        private static async Task WriteIndexAsync(string path, string temporary, string content, CancellationToken cancellationToken) {
            // Write the complete catalog in publication staging before moving it into place.
            try {
                await using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                    await using var writer = new StreamWriter(stream);
                    await writer.WriteAsync(content.AsMemory(), cancellationToken);
                }
                cancellationToken.ThrowIfCancellationRequested();
                if (File.Exists(path)) File.Replace(temporary, path, destinationBackupFileName: null);
                else File.Move(temporary, path, overwrite: true);
            } catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) {
                throw new IOException($"Cannot publish index '{path}'.", exception);
            }
        }
    }
}
