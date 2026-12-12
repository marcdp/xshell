using System.Text.Json;
using System.Text.Json.Nodes;

using DProjects.XShell.Services.Modules;

namespace DProjects.XShell.Services.Packaging {

    internal readonly record struct RepositoryMetadata(string? Id, string? Label, string? Description, string? Author, string? Website, string? Icon,
        IReadOnlyList<string>? Tags);

    internal sealed record RepositoryVersionEntry(string Hash, IReadOnlyList<KeyValuePair<string, string>> Dependencies, string? Integrity = null);
    internal sealed record RepositoryIndex(RepositoryMetadata Metadata, Dictionary<string, Dictionary<string, RepositoryVersionEntry>> Modules);

    // Builds development catalogs and composes and validates production package selections.
    internal sealed class RepositoryIndexBuilder {

        // fields
        internal const string LegacyIndexError = "Incompatible legacy repository index. " + RegenerationGuidance;
        private const string MissingIntegrityError = "Production repository index lacks manifest integrity metadata. " + RegenerationGuidance;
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

                var manifest = ModuleManifest.FindManifest(directory);
                if (manifest == null || isContained?.Invoke(manifest) == false) continue;
                var info = await ModuleManifest.ReadManifestAsync(manifest, cancellationToken);
                modules.Add(info.Module, new(StringComparer.Ordinal) { [info.Version] = new("dev", info.Dependencies) });
            }
            return CreateJson(new(metadata ?? default, modules));
        }
        internal static async Task<RepositoryMetadata?> ReadAuthoredMetadataAsync(string repositoryPath, CancellationToken cancellationToken) {
            // Locate the optional source file inside the physical repository root.
            cancellationToken.ThrowIfCancellationRequested();
            var root = PhysicalPaths.ResolveLinks(new DirectoryInfo(repositoryPath));
            var file = new FileInfo(Path.Combine(root, "index.json"));
            var context = $"Authored repository index '{file.FullName}'";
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
                        var url = RequireProperty(version.Value, "url", JsonValueKind.String, versionContext).GetString()!;
                        var hash = RequireProperty(version.Value, "hash", JsonValueKind.String, versionContext).GetString()!;
                        var dependencies = ModuleManifest.ReadDependencies(RequireProperty(version.Value, "dependencies", JsonValueKind.Object, versionContext), versionContext);
                        ValidateVersionIdentity(version.Name, hash, versionContext);
                        var expectedUrl = GetManifestUrl(module.Name, version.Name, hash);
                        if (url != expectedUrl) throw new InvalidOperationException($"{versionContext} must use the relative manifest URL '{expectedUrl}'.");
                        if (!version.Value.TryGetProperty("integrity", out var declaredIntegrity)) throw new InvalidOperationException(MissingIntegrityError);
                        var integrity = declaredIntegrity.ValueKind == JsonValueKind.String ? declaredIntegrity.GetString() : null;
                        if (!ArtifactIntegrity.IsValid(integrity)) throw new InvalidOperationException($"{versionContext} must supply valid SHA-256 manifest integrity.");
                        if (version.Value.GetPropertyCount() != 4) throw new InvalidOperationException($"{versionContext} contains unexpected properties.");
                        versions.Add(version.Name, new(hash, dependencies, integrity));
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
                if (!ArtifactIntegrity.IsValid(package.ManifestIntegrity)) throw new InvalidOperationException($"{context} must supply valid SHA-256 manifest integrity.");
                ModuleManifest.ValidateDependencies(package.Dependencies, context);
                if (!incoming.Add((package.Id, package.Version))) {
                    throw new InvalidOperationException($"Competing package selections for '{package.Id}' version '{package.Version}'.");
                }

                // Preserve matching metadata or select a different immutable generation.
                if (!modules.TryGetValue(package.Id, out var versions)) modules.Add(package.Id, versions = new(StringComparer.Ordinal));
                if (versions.TryGetValue(package.Version, out var previous) && previous.Hash == package.Hash) {
                    if (previous.Integrity != package.ManifestIntegrity || !previous.Dependencies.SequenceEqual(package.Dependencies)) {
                        throw new InvalidOperationException($"Conflicting metadata for '{package.Id}' version '{package.Version}' and hash '{package.Hash}'.");
                    }
                    continue;
                }
                versions[package.Version] = new(package.Hash, package.Dependencies.ToArray(), package.ManifestIntegrity);
            }
            return new(metadata ?? existing?.Metadata ?? default, modules);
        }
        internal static string CreateJson(RepositoryIndex index) {
            // Sort module and version keys ordinally while retaining authored dependency order.
            var modules = new JsonObject();
            foreach (var (id, entries) in index.Modules.OrderBy(module => module.Key, StringComparer.Ordinal)) {
                var versions = new JsonObject();
                foreach (var (version, entry) in entries.OrderBy(item => item.Key, StringComparer.Ordinal)) {
                    var value = new JsonObject {
                        ["url"] = GetManifestUrl(id, version, entry.Hash),
                        ["hash"] = entry.Hash
                    };
                    if (entry.Integrity != null) value["integrity"] = entry.Integrity;
                    value["dependencies"] = new JsonObject(entry.Dependencies.Select(dependency =>
                        new KeyValuePair<string, JsonNode?>(dependency.Key, JsonValue.Create(dependency.Value))));
                    versions[version] = value;
                }
                modules[id] = new JsonObject { ["versions"] = versions };
            }

            // Preserve repository metadata and authored tag order.
            var metadata = index.Metadata;
            var tags = metadata.Tags ?? [];
            MetadataTags.Validate(tags, "Repository metadata 'tags'");
            return new JsonObject {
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
            ValidateVersionIdentity(package.Version, package.Hash, $"Production module '{package.Id}' version '{package.Version}'");
        }

        // methods private
        private static string GetManifestUrl(string id, string version, string hash) {
            // Resolve the selected version's manifest URL from its catalog entry.
            return $"{id}/{version}.{hash}/{ManifestFileNames.Json}";
        }
        private static void ValidateModuleId(string id) {
            // Reject invalid catalog keys before identifying module paths.
            if (!ModuleIds.IsValid(id)) throw new InvalidOperationException($"Invalid production module id '{id}'.");
        }
        private static void ValidateVersionIdentity(string version, string hash, string context) {
            // Check that the chosen generation belongs to the advertised version.
            if (!ModuleManifest.IsValidVersion(version)) throw new InvalidOperationException($"{context} must use a valid semantic version.");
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
            // Share field validation while retaining compatibility with older published catalogs.
            if (root.ValueKind != JsonValueKind.Object) throw new InvalidOperationException($"{context} must contain an object.");
            foreach (var property in root.EnumerateObject()) {
                if (property.Name is "id" or "label" or "description" or "author" or "website" or "icon" or "tags") continue;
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
