using System.Text.Json;
using System.Text.Json.Nodes;

using DProjects.XShell.Services.Modules;

namespace DProjects.XShell.Services.Packaging {

    internal readonly record struct RepositoryMetadata(string? Id, string? Label, string? Description, string? Author, string? Website, string? Icon,
        IReadOnlyList<string>? Tags);

    internal sealed record RepositoryFile(string Path, long? Size, string? Hash);
    internal sealed record RepositoryVersionEntry(string Hash, IReadOnlyList<KeyValuePair<string, string>> Dependencies,
        IReadOnlyDictionary<string, RepositoryFile> Files);
    internal sealed record RepositoryIndex(RepositoryMetadata Metadata, Dictionary<string, Dictionary<string, RepositoryVersionEntry>> Modules);

    // Builds development catalogs and composes and validates production package selections.
    internal sealed class RepositoryIndexBuilder {

        // fields
        internal const string LegacyIndexError = "Incompatible legacy repository index. " + RegenerationGuidance;
        internal const string ModuleIndexPath = "/" + ModuleIndexFileNames.Json;
        internal const string ArchivePath = "/" + PackagePublication.ArchiveName;
        private const long MaximumFileSize = 9_007_199_254_740_991L;
        private const string RegenerationGuidance = "Regenerate the production repository from its source versions into a new destination.";
        private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

        // methods
        public async Task<string> BuildAsync(string repositoryPath, CancellationToken cancellationToken = default, Func<string, bool>? isContained = null) {
            // Build the repository catalog from the currently available module descriptors.
            ArgumentException.ThrowIfNullOrWhiteSpace(repositoryPath);
            var metadata = await ReadAuthoredMetadataAsync(repositoryPath, cancellationToken);

            // Discover the authored generation of every module in the Development repository.
            var modules = new Dictionary<string, Dictionary<string, RepositoryVersionEntry>>(StringComparer.Ordinal);
            foreach (var directory in Directory.EnumerateDirectories(repositoryPath)) {
                cancellationToken.ThrowIfCancellationRequested();
                if (!ModuleIds.IsValid(Path.GetFileName(directory)) || isContained?.Invoke(directory) == false) continue;

                var moduleIndex = ModuleIndex.FindIndex(directory);
                if (moduleIndex == null || isContained?.Invoke(moduleIndex) == false) continue;
                var info = await ModuleIndex.ReadIndexAsync(moduleIndex, cancellationToken);
                PackagePublication.ValidateSourceArchiveNames(directory);
                var files = info.PublishedFiles.Select(path => "/" + path).Append(ModuleIndexPath)
                    .ToDictionary(path => path, path => new RepositoryFile(path, null, null), StringComparer.Ordinal);
                modules.Add(info.Module, new(StringComparer.Ordinal) { [info.Version] = new("dev", info.Dependencies, files) });
            }
            return CreateJson(new(metadata ?? default, modules));
        }
        internal static async Task<RepositoryMetadata?> ReadAuthoredMetadataAsync(string repositoryPath, CancellationToken cancellationToken) {
            // Locate the optional source file inside the physical repository root.
            cancellationToken.ThrowIfCancellationRequested();
            var root = PhysicalPaths.ResolveLinks(new DirectoryInfo(repositoryPath));
            var file = new FileInfo(Path.Combine(root, "index.json"));
            var context = $"Authored repository index '{file.FullName}'";
            if (File.Exists(Path.Combine(root, ModuleIndexFileNames.Jsonc))) {
                throw new InvalidOperationException($"{context} must use strict index.json without a competing index.jsonc.");
            }
            FileAttributes attributes;
            try {
                attributes = File.GetAttributes(file.FullName);
            } catch (FileNotFoundException) {
                return null;
            }
            var resolved = PhysicalPaths.ResolveLinks(file);
            if ((attributes & FileAttributes.Directory) != 0 || !PhysicalPaths.IsStrictlyInside(resolved, root) || !File.Exists(resolved)) {
                throw new InvalidOperationException($"{context} must be a file within the source repository.");
            }

            // Validate present metadata independently of the generated module catalog.
            using var document = ParseIndex(await File.ReadAllTextAsync(resolved, cancellationToken), context);
            return ReadMetadata(document.RootElement, context, authored: true);
        }
        internal static RepositoryIndex ParseProduction(string json, bool readTags = true) {
            // Read the published selections and the metadata that may be retained.
            const string context = "Production repository index";
            using (var document = ParseIndex(json, context)) {
                var root = document.RootElement;
                var metadata = ReadMetadata(root, context, authored: false, readTags);
                var declaredModules = RequireProperty(root, "modules", JsonValueKind.Object, context);
                var modules = new Dictionary<string, Dictionary<string, RepositoryVersionEntry>>(StringComparer.Ordinal);
                foreach (var module in declaredModules.EnumerateObject()) {
                    ValidateModuleId(module.Name);
                    var moduleContext = $"Production module '{module.Name}'";
                    if (module.Value.ValueKind != JsonValueKind.Object) throw new InvalidOperationException($"{moduleContext} must contain an object.");
                    if (module.Value.TryGetProperty("url", out _) && !module.Value.TryGetProperty("versions", out _)) {
                        throw new InvalidOperationException(LegacyIndexError);
                    }
                    var declaredVersions = RequireProperty(module.Value, "versions", JsonValueKind.Object, moduleContext);
                    if (module.Value.GetPropertyCount() != 1) throw new InvalidOperationException($"{moduleContext} contains unexpected properties.");

                    // Validate the local immutable package address and retain dependency declaration order.
                    var versions = new Dictionary<string, RepositoryVersionEntry>(StringComparer.Ordinal);
                    foreach (var version in declaredVersions.EnumerateObject()) {
                        var versionContext = $"{moduleContext} version '{version.Name}'";
                        if (version.Value.ValueKind != JsonValueKind.Object) throw new InvalidOperationException($"{versionContext} must contain an object.");
                        if (version.Value.TryGetProperty("url", out _) || version.Value.TryGetProperty("hash", out _) ||
                            version.Value.TryGetProperty("integrity", out _) || version.Value.TryGetProperty("published", out _)) throw new InvalidOperationException(LegacyIndexError);
                        ValidateVersion(version.Name, versionContext);
                        var baseUrl = RequireProperty(version.Value, "baseUrl", JsonValueKind.String, versionContext).GetString()!;
                        var generationPrefix = $"{module.Name}/{version.Name}.";
                        if (!baseUrl.StartsWith(generationPrefix, StringComparison.Ordinal) || !baseUrl.EndsWith('/')) {
                            throw new InvalidOperationException($"{versionContext} must use a relative generation directory for its module and version.");
                        }
                        var hash = baseUrl[generationPrefix.Length..^1];
                        ValidateGenerationHash(hash, versionContext);
                        var dependencies = ModuleIndex.ReadDependencies(RequireProperty(version.Value, "dependencies", JsonValueKind.Object, versionContext), versionContext);
                        var files = new Dictionary<string, RepositoryFile>(StringComparer.Ordinal);
                        foreach (var file in RequireProperty(version.Value, "files", JsonValueKind.Array, versionContext).EnumerateArray()) {
                            if (file.ValueKind != JsonValueKind.Object || file.GetPropertyCount() != 3) {
                                throw new InvalidOperationException($"{versionContext} file entries must contain only path, size and hash.");
                            }
                            var path = RequireProperty(file, "path", JsonValueKind.String, versionContext).GetString()!;
                            if (path.StartsWith('/') && PackagePublication.IsLegacyDescriptorName(path[1..].Split('/')[0])) {
                                throw new InvalidOperationException(LegacyIndexError);
                            }
                            var fileHash = RequireProperty(file, "hash", JsonValueKind.String, versionContext).GetString();
                            var declaredSize = RequireProperty(file, "size", JsonValueKind.Number, versionContext);
                            if (!declaredSize.TryGetInt64(out var size) || !IsValidFileSize(size) || !IsValidGenerationHash(fileHash) ||
                                !PackagePublication.IsArtifactPath(path)) {
                                throw new InvalidOperationException($"{versionContext} contains invalid published file metadata for '{path}'.");
                            }
                            if (!files.TryAdd(path, new RepositoryFile(path, size, fileHash))) {
                                throw new InvalidOperationException($"{versionContext} contains duplicate file path '{path}'.");
                            }
                        }
                        if (!files.ContainsKey(ModuleIndexPath) || version.Value.GetPropertyCount() != 3) {
                            throw new InvalidOperationException($"{versionContext} must list /index.json and contain only baseUrl, dependencies and files. {RegenerationGuidance}");
                        }
                        if (!files.ContainsKey(ArchivePath)) {
                            throw new InvalidOperationException($"{versionContext} must list /module.zip. {RegenerationGuidance}");
                        }
                        PackagePublication.ValidateArtifactPaths(files.Keys.Where(path => path != ArchivePath), versionContext);
                        versions.Add(version.Name, new(hash, dependencies, files));
                    }
                    modules.Add(module.Name, versions);
                }
                return new(metadata, modules);
            }
        }
        internal static RepositoryIndex MergeProduction(RepositoryIndex? existing, IEnumerable<BuiltPackage> packages, RepositoryMetadata? metadata = null) {
            // Preserve all existing selections and require one incoming selection per module and version.
            var modules = existing?.Modules.ToDictionary(module => module.Key, module => new Dictionary<string, RepositoryVersionEntry>(module.Value, StringComparer.Ordinal),
                StringComparer.Ordinal) ?? new(StringComparer.Ordinal);
            var incoming = new HashSet<(string Module, string Version)>();
            foreach (var package in packages) {
                ValidatePackageIdentity(package);
                var context = $"Production module '{package.Id}' version '{package.Version}'";
                ModuleIndex.ValidateDependencies(package.Dependencies, context);
                if (!incoming.Add((package.Id, package.Version))) {
                    throw new InvalidOperationException($"Competing package selections for '{package.Id}' version '{package.Version}'.");
                }

                var files = new Dictionary<string, RepositoryFile>(StringComparer.Ordinal);
                foreach (var file in package.PublishedInventory.Append(package.ModuleIndexFile).Append(package.ZipFile)) {
                    if (!PackagePublication.IsArtifactPath(file.Path) ||
                        !IsValidFileSize(file.Size) || !IsValidGenerationHash(file.Hash) ||
                        !files.TryAdd(file.Path, new RepositoryFile(file.Path, file.Size, file.Hash))) {
                        throw new InvalidOperationException($"{context} contains invalid or duplicate file metadata for '{file.Path}'.");
                    }
                }
                PackagePublication.ValidateArtifactPaths(files.Keys.Where(path => path != ArchivePath), context);

                // Preserve matching metadata or select a different immutable generation.
                if (!modules.TryGetValue(package.Id, out var versions)) modules.Add(package.Id, versions = new(StringComparer.Ordinal));
                if (versions.TryGetValue(package.Version, out var previous) && previous.Hash == package.Hash) {
                    if (previous.Files.Count != files.Count || files.Any(file => previous.Files.GetValueOrDefault(file.Key) != file.Value) || !previous.Dependencies.SequenceEqual(package.Dependencies)) {
                        throw new InvalidOperationException($"Conflicting metadata for '{package.Id}' version '{package.Version}' and hash '{package.Hash}'.");
                    }
                    continue;
                }
                versions[package.Version] = new(package.Hash, package.Dependencies.ToArray(), files);
            }
            return new(metadata ?? existing?.Metadata ?? default, modules);
        }
        internal static string CreateJson(RepositoryIndex index) {
            // Sort module and version keys ordinally while retaining authored dependency order.
            var modules = new JsonObject();
            foreach (var (id, entries) in index.Modules.OrderBy(module => module.Key, StringComparer.Ordinal)) {
                var versions = new JsonObject();
                foreach (var (version, entry) in entries.OrderBy(item => item.Key, StringComparer.Ordinal)) {
                    versions[version] = new JsonObject {
                        ["baseUrl"] = GetBaseUrl(id, version, entry.Hash),
                        ["dependencies"] = new JsonObject(entry.Dependencies.Select(dependency =>
                            new KeyValuePair<string, JsonNode?>(dependency.Key, JsonValue.Create(dependency.Value)))),
                        ["files"] = new JsonArray(entry.Files.Values.OrderBy(file => file.Path, StringComparer.Ordinal).Select(file =>
                            (JsonNode)new JsonObject { ["path"] = file.Path, ["size"] = file.Size, ["hash"] = file.Hash }).ToArray())
                    };
                }
                modules[id] = new JsonObject { ["versions"] = versions };
            }

            // Preserve repository metadata and authored tag order.
            var metadata = index.Metadata;
            var tags = metadata.Tags ?? [];
            MetadataTags.Validate(tags, "Repository metadata 'tags'");
            return new JsonObject {
                ["type"] = "repository",
                ["id"] = metadata.Id ?? "",
                ["label"] = metadata.Label ?? "",
                ["description"] = metadata.Description ?? "",
                ["author"] = metadata.Author ?? "",
                ["website"] = metadata.Website ?? "",
                ["icon"] = metadata.Icon ?? "",
                ["tags"] = new JsonArray(tags.Select(tag => JsonValue.Create(tag)).ToArray()),
                ["modules"] = modules
            }.ToJsonString(JsonOptions);
        }
        internal static bool IsValidGenerationHash(string? hash) {
            // Require the full lowercase SHA-256 digest used for generation directories.
            return hash is { Length: 64 } && hash.All(char.IsAsciiHexDigitLower);
        }
        internal static void ValidatePackageIdentity(BuiltPackage package) {
            // Validate path components before the publisher uses them to inspect an immutable generation.
            ValidateModuleId(package.Id);
            var context = $"Production module '{package.Id}' version '{package.Version}'";
            ValidateVersion(package.Version, context);
            ValidateGenerationHash(package.Hash, context);
        }

        // methods private
        private static bool IsValidFileSize(long size) {
            // Keep the byte length exact in browser consumers.
            return size is >= 0 and <= MaximumFileSize;
        }
        private static string GetBaseUrl(string id, string version, string hash) {
            // Build the relative directory for a selected repository generation.
            return $"{id}/{version}.{hash}/";
        }
        private static void ValidateModuleId(string id) {
            // Reject invalid catalog keys before identifying module paths.
            if (!ModuleIds.IsValid(id)) throw new InvalidOperationException($"Invalid production module id '{id}'.");
        }
        private static void ValidateVersion(string version, string context) {
            // Validate the full semantic version key before parsing its directory.
            if (!ModuleIndex.IsValidVersion(version)) throw new InvalidOperationException($"{context} must use a valid semantic version.");
        }
        private static void ValidateGenerationHash(string hash, string context) {
            // Check the production hash used to address the immutable package.
            if (!IsValidGenerationHash(hash)) {
                if (hash is { Length: 16 } && hash.All(char.IsAsciiHexDigitLower)) {
                    throw new InvalidOperationException($"{context} uses a legacy 16-character generation hash. {RegenerationGuidance}");
                }
                throw new InvalidOperationException($"{context} must have a 64-character lowercase hexadecimal hash.");
            }
        }
        private static JsonElement RequireProperty(JsonElement element, string name, JsonValueKind kind, string context) {
            // Require catalog metadata before using its value.
            if (!element.TryGetProperty(name, out var property) || property.ValueKind != kind) {
                throw new InvalidOperationException($"{context} must contain a '{name}' property of type {kind}.");
            }
            return property;
        }
        private static JsonDocument ParseIndex(string json, string context) {
            // Require strict JSON, with unique names in every object.
            try {
                return JsonDocument.Parse(json, new JsonDocumentOptions { AllowDuplicateProperties = false });
            } catch (JsonException exception) {
                throw new InvalidOperationException($"{context} contains invalid JSON: {exception.Message}", exception);
            }
        }
        private static RepositoryMetadata ReadMetadata(JsonElement root, string context, bool authored, bool readTags = true) {
            // Validate the document type before reading the metadata shared by source and published repositories.
            if (root.ValueKind != JsonValueKind.Object) throw new InvalidOperationException($"{context} must contain an object.");
            if (!root.TryGetProperty("type", out var type) || type.ValueKind != JsonValueKind.String || type.GetString() != "repository") {
                var guidance = authored ? "Add the discriminator to the authored repository index." : RegenerationGuidance;
                throw new InvalidOperationException($"{context} must declare root-level type 'repository'. {guidance}");
            }
            foreach (var property in root.EnumerateObject()) {
                if (property.Name is "type" or "id" or "label" or "description" or "author" or "website" or "icon" or "tags") continue;
                if (!authored && property.Name == "modules") continue;
                throw new InvalidOperationException($"{context} contains unexpected property '{property.Name}'.");
            }
            string? ReadString(string name) {
                // Allow omitted strings and require supplied authored values to be strings.
                if (!root.TryGetProperty(name, out var value)) return null;
                if (value.ValueKind == JsonValueKind.String) return value.GetString();
                if (authored) throw new InvalidOperationException($"{context} property '{name}' must be a string.");
                return null;
            }
            string[]? tags = null;
            if (readTags && root.TryGetProperty("tags", out var declared)) {
                var tagContext = authored ? $"{context} property 'tags'" : "Repository metadata 'tags'";
                if (declared.ValueKind != JsonValueKind.Array || declared.EnumerateArray().Any(tag => tag.ValueKind != JsonValueKind.String)) {
                    throw new InvalidOperationException($"{tagContext} must be an array of strings.");
                }
                tags = declared.EnumerateArray().Select(tag => tag.GetString()!).ToArray();
                MetadataTags.Validate(tags, tagContext);
            }
            return new(ReadString("id"), ReadString("label"), ReadString("description"), ReadString("author"),
                ReadString("website"), ReadString("icon"), tags);
        }
    }
}
