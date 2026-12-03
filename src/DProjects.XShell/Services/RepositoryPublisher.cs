using System.Text.Json;

namespace DProjects.XShell.Services {

    internal sealed class RepositoryPublisher {

        // consts
        private const string IndexName = "index.json";

        // methods
        internal async Task PublishAsync(string repositoryPath, IEnumerable<BuiltPackage> packages, CancellationToken cancellationToken,
            RepositoryMetadata metadata = default) {
            // retain the same lock file across publications and hold its exclusive handle through the final catalog update
            cancellationToken.ThrowIfCancellationRequested();
            repositoryPath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(repositoryPath));
            var parent = Path.GetDirectoryName(repositoryPath) ?? throw new InvalidOperationException("The repository directory must have a parent for its publication lock.");
            Directory.CreateDirectory(parent);
            var lockPath = Path.Combine(parent, $".{Path.GetFileName(repositoryPath)}.pack.lock");
            using var publicationLock = AcquireLock(lockPath);
            if (File.Exists(repositoryPath)) throw new IOException($"Cannot publish repository '{repositoryPath}': a file occupies its path.");

            // load authoritative module indexes without reading selections from the root catalog or historical directories
            var directories = Directory.Exists(repositoryPath) ? Directory.GetDirectories(repositoryPath) : [];
            var directoryNames = directories.Select(path => Path.GetFileName(path)).ToHashSet(StringComparer.Ordinal);
            var existing = new Dictionary<string, (ProductionModuleIndex Index, string Content)>(StringComparer.Ordinal);
            foreach (var directory in directories.Order(StringComparer.Ordinal)) {
                cancellationToken.ThrowIfCancellationRequested();
                var id = Path.GetFileName(directory);
                var indexPath = Path.Combine(directory, IndexName);
                if (!ModuleIds.IsValid(id)) continue;
                RequireFilePath(indexPath);
                if (!File.Exists(indexPath)) continue;
                var content = await File.ReadAllTextAsync(indexPath, cancellationToken);
                existing.Add(id, (ModuleIndexBuilder.ParseProduction(content, id), content));
            }

            // prepare every affected index and validate any existing targets before installing packages
            var builder = new PackageBuilder();
            var moduleIds = existing.Keys.ToHashSet(StringComparer.Ordinal);
            var indexUpdates = new List<(string Path, string Content)>();
            var pendingPackages = new List<(string Source, string Target)>();
            var validatedPackages = new HashSet<string>(StringComparer.Ordinal);
            foreach (var group in packages.GroupBy(package => package.Id, StringComparer.Ordinal).OrderBy(group => group.Key, StringComparer.Ordinal)) {
                cancellationToken.ThrowIfCancellationRequested();
                var id = group.Key;
                existing.TryGetValue(id, out var previous);
                var merged = ModuleIndexBuilder.MergeProduction(previous.Index, group);
                var modulePath = Path.Combine(repositoryPath, id);
                if (File.Exists(modulePath) || (Directory.Exists(modulePath) && !directoryNames.Contains(id))) {
                    throw new IOException($"Cannot publish module '{id}': its directory path '{modulePath}' is occupied by a conflicting entry.");
                }
                var indexPath = Path.Combine(modulePath, IndexName);
                RequireFilePath(indexPath);
                var content = ModuleIndexBuilder.CreateProductionJson(merged);
                if (content != previous.Content) indexUpdates.Add((indexPath, content));
                moduleIds.Add(id);

                foreach (var package in group) {
                    cancellationToken.ThrowIfCancellationRequested();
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
            }

            // validate selected packages that were not already checked against a staged generation
            foreach (var (index, _) in existing.Values) {
                foreach (var (version, entry) in index.Versions) {
                    cancellationToken.ThrowIfCancellationRequested();
                    var relativePath = Path.Combine(index.Module, $"{version}.{entry.Hash}");
                    if (!validatedPackages.Contains(relativePath)) {
                        await builder.ValidateSelectedPackageAsync(Path.Combine(repositoryPath, relativePath), index.Module, version, entry, cancellationToken);
                    }
                }
            }

            // Retain omitted metadata from the old catalog and regenerate module entries from the selections.
            var catalogPath = Path.Combine(repositoryPath, IndexName);
            RequireFilePath(catalogPath);
            var existingCatalog = File.Exists(catalogPath) ? await File.ReadAllTextAsync(catalogPath, cancellationToken) : null;
            var previousMetadata = ReadMetadata(existingCatalog, readTags: metadata.Tags == null);
            var catalog = RepositoryIndexBuilder.CreateJson(moduleIds, new RepositoryMetadata(
                metadata.Id ?? previousMetadata.Id, metadata.Label ?? previousMetadata.Label, metadata.Description ?? previousMetadata.Description,
                metadata.Author ?? previousMetadata.Author, metadata.Website ?? previousMetadata.Website, metadata.Icon ?? previousMetadata.Icon,
                metadata.Tags ?? previousMetadata.Tags));
            if (catalog != existingCatalog) indexUpdates.Add((catalogPath, catalog));

            // each installed package and index is independently valid if a later operation fails
            cancellationToken.ThrowIfCancellationRequested();
            Directory.CreateDirectory(repositoryPath);
            foreach (var (source, target) in pendingPackages) {
                cancellationToken.ThrowIfCancellationRequested();
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                Directory.Move(source, target);
            }
            foreach (var (path, content) in indexUpdates) {
                cancellationToken.ThrowIfCancellationRequested();
                await WriteIndexAsync(path, content, cancellationToken);
            }
        }

        // private methods
        private static RepositoryMetadata ReadMetadata(string? catalog, bool readTags) {
            // An invalid root catalog can still be rebuilt from the authoritative module indexes.
            if (catalog == null) return default;
            try {
                using var document = JsonDocument.Parse(catalog);
                var root = document.RootElement;
                if (root.ValueKind != JsonValueKind.Object) return default;

                // Read existing tags only when publication needs to preserve them.
                string[]? tags = null;
                if (readTags && root.TryGetProperty("tags", out var tagsElement)) {
                    if (tagsElement.ValueKind != JsonValueKind.Array || tagsElement.EnumerateArray().Any(tag => tag.ValueKind != JsonValueKind.String)) {
                        throw new InvalidOperationException("Repository metadata 'tags' must be an array of strings.");
                    }
                    tags = tagsElement.EnumerateArray().Select(tag => tag.GetString()!).ToArray();
                }

                string? ReadString(string name) =>
                    root.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
                return new RepositoryMetadata(ReadString("id"), ReadString("label"), ReadString("description"),
                    ReadString("author"), ReadString("website"), ReadString("icon"), tags);
            } catch (JsonException) {
                return default;
            }
        }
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
