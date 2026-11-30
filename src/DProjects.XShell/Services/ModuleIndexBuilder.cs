using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace DProjects.XShell.Services {

    internal sealed record ProductionVersionEntry(string Url, string Hash, IReadOnlyList<KeyValuePair<string, string>> Dependencies);
    internal sealed record ProductionModuleIndex(string Module, IReadOnlyDictionary<string, ProductionVersionEntry> Versions);

    internal sealed class ModuleIndexBuilder {

        // vars
        private static readonly Regex VersionPattern = new(@"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$",
            RegexOptions.Compiled | RegexOptions.CultureInvariant);
        private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

        // inner classes
        internal sealed record ManifestInfo(string Module, string Version, IReadOnlyList<KeyValuePair<string, string>> Dependencies);

        // methods
        internal static bool IsValidVersion(string version) => VersionPattern.IsMatch(version);

        public async Task<string> BuildAsync(string manifestPath, CancellationToken cancellationToken = default) {
            // read the authored module identity and dependencies
            var info = await ReadManifestAsync(manifestPath, cancellationToken);

            // serialize the version-specific repository index entry
            var index = new JsonObject {
                ["module"] = info.Module,
                ["versions"] = new JsonObject {
                    [info.Version] = new JsonObject {
                        ["url"] = $"{info.Version}.dev/manifest.json",
                        ["dependencies"] = WriteDependencies(info.Dependencies)
                    }
                }
            };
            return index.ToJsonString(JsonOptions);
        }

        internal static ProductionModuleIndex MergeProduction(ProductionModuleIndex? existing, IEnumerable<BuiltPackage> packages) {
            ArgumentNullException.ThrowIfNull(packages);
            if (existing != null) ValidateProduction(existing);

            // require one explicit selection per version from the caller
            var module = existing?.Module;
            var versions = existing == null ? new Dictionary<string, ProductionVersionEntry>(StringComparer.Ordinal)
                : new Dictionary<string, ProductionVersionEntry>(existing.Versions, StringComparer.Ordinal);
            var incoming = new HashSet<string>(StringComparer.Ordinal);
            foreach (var package in packages) {
                ValidateProductionModuleId(package.Id);
                var isFramework = package.Id == "xshell";
                if (package.Kind != (isFramework ? DescriptorKind.XShell : DescriptorKind.Module)) {
                    throw new InvalidOperationException($"Package '{package.Id}' has the wrong descriptor kind; the xshell identity is reserved for the framework.");
                }
                module ??= package.Id;
                if (package.Id != module) throw new InvalidOperationException($"Package '{package.Id}' does not belong to module index '{module}'.");
                if (!incoming.Add(package.Version)) {
                    throw new InvalidOperationException($"Competing package selections for '{module}' version '{package.Version}'.");
                }

                // validate the package's repository-relative path without inspecting its staged directory
                var generation = $"{package.Version}.{package.Hash}";
                var entry = new ProductionVersionEntry($"{generation}/{ManifestFileNames.Json}", package.Hash, package.Dependencies);
                ValidateProductionVersion(module, package.Version, entry);
                if (package.RelativeDirectory?.Replace(Path.DirectorySeparatorChar, '/') != $"{module}/{generation}") {
                    throw new InvalidOperationException($"Package '{module}' version '{package.Version}' has an inconsistent relative directory '{package.RelativeDirectory}'.");
                }

                // preserve an identical selection or switch to the new immutable generation
                if (versions.TryGetValue(package.Version, out var previous) && previous.Hash == entry.Hash) {
                    if (previous.Url != entry.Url || !previous.Dependencies.SequenceEqual(entry.Dependencies)) {
                        throw new InvalidOperationException($"Conflicting metadata for '{module}' version '{package.Version}' and hash '{entry.Hash}'.");
                    }
                    continue;
                }
                versions[package.Version] = entry with { Dependencies = entry.Dependencies.ToArray() };
            }
            if (module == null) throw new InvalidOperationException("A new production module index requires at least one package.");
            return new ProductionModuleIndex(module, versions);
        }

        internal static ProductionModuleIndex ParseProduction(string json, string expectedModule) {
            // local production indexes use strict JSON, including unique names in every object
            ValidateProductionModuleId(expectedModule);
            var context = $"Production module index for '{expectedModule}'";
            JsonDocument document;
            try {
                document = JsonDocument.Parse(json, new JsonDocumentOptions { AllowDuplicateProperties = false });
            } catch (JsonException exception) {
                throw new InvalidOperationException($"{context} contains invalid JSON: {exception.Message}", exception);
            }
            using (document) {
                var root = document.RootElement;
                if (root.ValueKind != JsonValueKind.Object) throw new InvalidOperationException($"{context} must contain an object.");
                var module = RequireProperty(root, "module", JsonValueKind.String, context).GetString()!;
                ValidateProductionModuleId(module);
                if (module != expectedModule) throw new InvalidOperationException($"{context} declares a different module '{module}'.");
                var declaredVersions = RequireProperty(root, "versions", JsonValueKind.Object, context);
                if (root.GetPropertyCount() != 2) throw new InvalidOperationException($"{context} contains unexpected properties.");

                // retain the declared dependency sequence and validate each local package URL
                var versions = new Dictionary<string, ProductionVersionEntry>(StringComparer.Ordinal);
                foreach (var version in declaredVersions.EnumerateObject()) {
                    var versionContext = $"{context}, version '{version.Name}'";
                    if (version.Value.ValueKind != JsonValueKind.Object) throw new InvalidOperationException($"{versionContext} must contain an object.");
                    var url = RequireProperty(version.Value, "url", JsonValueKind.String, versionContext).GetString()!;
                    var hash = RequireProperty(version.Value, "hash", JsonValueKind.String, versionContext).GetString()!;
                    var dependencies = ReadDependencies(RequireProperty(version.Value, "dependencies", JsonValueKind.Object, versionContext), versionContext);
                    if (version.Value.GetPropertyCount() != 3) throw new InvalidOperationException($"{versionContext} contains unexpected properties.");
                    var entry = new ProductionVersionEntry(url, hash, dependencies);
                    ValidateProductionVersion(module, version.Name, entry);
                    versions.Add(version.Name, entry);
                }
                return new ProductionModuleIndex(module, versions);
            }
        }

        internal static string CreateProductionJson(ProductionModuleIndex index) {
            // canonicalize module-index fields while preserving ordered dependencies
            ValidateProduction(index);
            var versions = new JsonObject();
            foreach (var (version, entry) in index.Versions.OrderBy(item => item.Key, StringComparer.Ordinal)) {
                versions[version] = new JsonObject {
                    ["url"] = entry.Url,
                    ["hash"] = entry.Hash,
                    ["dependencies"] = WriteDependencies(entry.Dependencies)
                };
            }
            return new JsonObject { ["module"] = index.Module, ["versions"] = versions }.ToJsonString(JsonOptions);
        }

        internal static void ValidateProduction(ProductionModuleIndex index) {
            // verify supplied in-memory indexes before using their selections
            ValidateProductionModuleId(index.Module);
            if (index.Versions == null) throw new InvalidOperationException($"Production module index for '{index.Module}' must contain versions.");
            foreach (var (version, entry) in index.Versions) ValidateProductionVersion(index.Module, version, entry);
        }

        // private methods
        private static void ValidateProductionModuleId(string id) {
            if (!IsProductionModuleId(id)) throw new InvalidOperationException($"Invalid production module id '{id}'.");
        }
        private static bool IsProductionModuleId(string id) => !string.IsNullOrEmpty(id) && !id.EndsWith('\n') && ModuleIds.IsValid(id);

        private static void ValidateProductionVersion(string module, string version, ProductionVersionEntry entry) {
            // enforce the local immutable package layout independently of browser URL support
            var context = $"Production module '{module}' version '{version}'";
            if (string.IsNullOrEmpty(version) || version.EndsWith('\n') || !IsValidVersion(version)) {
                throw new InvalidOperationException($"{context} must use a valid semantic version.");
            }
            if (entry == null) throw new InvalidOperationException($"{context} must contain a version entry.");
            if (entry.Hash is not { Length: 16 } || entry.Hash.Any(character => !char.IsAsciiHexDigitLower(character))) {
                throw new InvalidOperationException($"{context} must have a 16-character lowercase hexadecimal hash.");
            }
            var expectedUrl = $"{version}.{entry.Hash}/{ManifestFileNames.Json}";
            if (entry.Url != expectedUrl) throw new InvalidOperationException($"{context} must use the relative manifest URL '{expectedUrl}'.");

            // validate requirements in declaration order without resolving them
            if (entry.Dependencies == null) throw new InvalidOperationException($"{context} must contain dependencies.");
            var ids = new HashSet<string>(StringComparer.Ordinal);
            foreach (var (id, requirement) in entry.Dependencies) {
                if (!IsProductionModuleId(id) || string.IsNullOrWhiteSpace(requirement)) {
                    throw new InvalidOperationException($"{context} contains an invalid dependency '{id}'.");
                }
                if (!ids.Add(id)) throw new InvalidOperationException($"{context} repeats dependency '{id}'.");
            }
        }

        private static JsonElement RequireProperty(JsonElement element, string name, JsonValueKind kind, string context) {
            if (!element.TryGetProperty(name, out var property) || property.ValueKind != kind) {
                throw new InvalidOperationException($"{context} must contain a '{name}' property of type {kind}.");
            }
            return property;
        }

        private static JsonObject WriteDependencies(IReadOnlyList<KeyValuePair<string, string>> dependencies) {
            return new JsonObject(dependencies.Select(entry => new KeyValuePair<string, JsonNode?>(entry.Key, JsonValue.Create(entry.Value))));
        }

        internal static string? FindManifest(string directory) {
            var json = Path.Combine(directory, ManifestFileNames.Json);
            var jsonc = Path.Combine(directory, ManifestFileNames.Jsonc);
            if (File.Exists(json) && File.Exists(jsonc)) {
                throw new InvalidOperationException($"Source '{directory}' contains both manifest.json and manifest.jsonc.");
            }
            return File.Exists(json) ? json : File.Exists(jsonc) ? jsonc : null;
        }

        internal static async Task<ManifestInfo> ReadManifestAsync(string manifestPath, CancellationToken cancellationToken = default) {
            var directory = Path.GetDirectoryName(Path.GetFullPath(manifestPath)) ?? throw new InvalidOperationException("Manifest has no containing directory.");
            if (FindManifest(directory) is not string selected || !Path.GetFullPath(selected).Equals(Path.GetFullPath(manifestPath), OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal)) {
                throw new InvalidOperationException($"Manifest '{manifestPath}' is missing or ambiguous.");
            }
            return ReadManifest(await ReadManifestDocumentAsync(manifestPath, cancellationToken), manifestPath, DescriptorClassifier.GetKind(manifestPath));
        }

        internal static async Task<JsonElement> ReadManifestDocumentAsync(string manifestPath, CancellationToken cancellationToken) {
            // read a JSON or JSONC source manifest once for identity validation and descriptor generation
            try {
                using var document = JsonDocument.Parse(await File.ReadAllTextAsync(manifestPath, cancellationToken), new JsonDocumentOptions {
                    CommentHandling = JsonCommentHandling.Skip,
                    AllowTrailingCommas = true
                });
                return document.RootElement.Clone();
            } catch (JsonException exception) {
                throw new InvalidOperationException($"Manifest '{manifestPath}' contains invalid JSON.", exception);
            }
        }

        internal static ManifestInfo ReadManifest(JsonElement root, string manifestPath, DescriptorKind kind, bool requireMatchingDirectoryName = true) {
            // validate the owned identity and the shape of authored dependency requirements
            if (root.ValueKind != JsonValueKind.Object) throw new InvalidOperationException($"Manifest '{manifestPath}' must contain an object.");
            JsonElement definition;
            string module;
            if (kind == DescriptorKind.XShell) {
                module = "xshell";
                if (!root.TryGetProperty("xshell", out definition) || definition.ValueKind != JsonValueKind.Object) {
                    throw new InvalidOperationException($"XShell manifest '{manifestPath}' must contain an xshell object.");
                }
            } else {
                if (!root.TryGetProperty("modules", out var modules) || modules.ValueKind != JsonValueKind.Object) {
                    throw new InvalidOperationException($"Module manifest '{manifestPath}' must contain a modules object.");
                }
                var locals = new List<JsonProperty>();
                foreach (var entry in modules.EnumerateObject()) {
                    if (entry.Value.ValueKind != JsonValueKind.Object) throw new InvalidOperationException($"Module '{entry.Name}' must be an object.");
                    if (!entry.Value.TryGetProperty("configUrl", out _)) locals.Add(entry);
                }
                if (locals.Count != 1) throw new InvalidOperationException($"Module manifest '{manifestPath}' must contain exactly one local module definition, but found {locals.Count}.");
                module = locals[0].Name;
                definition = locals[0].Value;
                var directoryName = Path.GetFileName(Path.GetDirectoryName(manifestPath));
                var validId = ModuleIds.IsValid(module) && module != "xshell";
                if (requireMatchingDirectoryName && (!validId || module != directoryName)) {
                    throw new InvalidOperationException($"Local module ID '{module}' must match its directory name '{directoryName}'.");
                }
                if (!validId) throw new InvalidOperationException($"Invalid or reserved module id '{module}' in '{manifestPath}'.");
            }
            if (!definition.TryGetProperty("version", out var versionValue) || versionValue.ValueKind != JsonValueKind.String ||
                versionValue.GetString() is not string version || !VersionPattern.IsMatch(version)) {
                throw new InvalidOperationException($"Manifest '{manifestPath}' must declare a valid semantic version.");
            }
            var dependencies = definition.TryGetProperty("dependencies", out var declared) ? ReadDependencies(declared, $"Manifest '{manifestPath}'") : [];
            return new ManifestInfo(module, version, dependencies);
        }

        private static IReadOnlyList<KeyValuePair<string, string>> ReadDependencies(JsonElement declared, string context) {
            // preserve authored order for dependency-first composition in the browser
            if (declared.ValueKind != JsonValueKind.Object) throw new InvalidOperationException($"{context} dependencies must be an object.");
            var dependencies = new OrderedDictionary<string, string>();
            foreach (var dependency in declared.EnumerateObject()) {
                if (!ModuleIds.IsValid(dependency.Name) || dependency.Value.ValueKind != JsonValueKind.String || string.IsNullOrWhiteSpace(dependency.Value.GetString())) {
                    throw new InvalidOperationException($"{context} contains an invalid dependency '{dependency.Name}'.");
                }
                if (!dependencies.TryAdd(dependency.Name, dependency.Value.GetString()!)) {
                    throw new InvalidOperationException($"{context} repeats dependency '{dependency.Name}'.");
                }
            }
            return dependencies.ToArray();
        }
    }
}
