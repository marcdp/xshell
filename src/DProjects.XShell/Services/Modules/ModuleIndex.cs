using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace DProjects.XShell.Services.Modules {

    // Reads module identities and dependency declarations from their authored indexes.
    internal static class ModuleIndex {

        // inner classes
        internal sealed record IndexInfo(string Module, string Version, IReadOnlyList<KeyValuePair<string, string>> Dependencies,
            IReadOnlyList<string> PublishedFiles);

        // fields
        private static readonly Regex VersionPattern = new(@"\A(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?\z",
            RegexOptions.Compiled | RegexOptions.CultureInvariant);

        // methods
        internal static bool IsValidVersion(string? version) {
            // Check that a manifest version matches the supported version syntax.
            return version != null && VersionPattern.IsMatch(version);
        }
        internal static string? FindIndex(string directory, bool allowRepositoryMetadata = false) {
            // Locate the authored descriptor and reject competing module index files.
            var json = Path.Combine(directory, ModuleIndexFileNames.Json);
            var jsonc = Path.Combine(directory, ModuleIndexFileNames.Jsonc);
            if (File.Exists(json) && File.Exists(jsonc)) {
                throw new InvalidOperationException($"Source '{directory}' contains both index.json and index.jsonc.");
            }
            if (File.Exists(jsonc)) return jsonc;
            if (!File.Exists(json)) {
                if (File.Exists(Path.Combine(directory, "manifest.json")) || File.Exists(Path.Combine(directory, "manifest.jsonc"))) {
                    throw new InvalidOperationException($"Legacy module descriptor in '{directory}'. Migrate to index.json or index.jsonc with a root-level id.");
                }
                return null;
            }
            if (allowRepositoryMetadata) {
                // Metadata-only repository roots can share the filename but have no module version or owning fields.
                var root = PhysicalPaths.ResolveLinks(new DirectoryInfo(directory));
                if (!PhysicalPaths.IsStrictlyInside(PhysicalPaths.ResolveLinks(new FileInfo(json)), root)) {
                    throw new InvalidOperationException($"Index '{json}' must be a file within its source directory.");
                }
                using var document = JsonDocument.Parse(File.ReadAllText(json));
                var index = document.RootElement;
                if (index.ValueKind == JsonValueKind.Object && !index.TryGetProperty("version", out _) &&
                    (index.TryGetProperty("modules", out _) || index.EnumerateObject()
                        .All(property => property.Name is "id" or "label" or "description" or "author" or "website" or "icon" or "tags"))) return null;
            }
            return json;
        }
        internal static async Task<IndexInfo> ReadIndexAsync(string indexPath, CancellationToken cancellationToken = default) {
            // Read the module identity and dependencies from the authored descriptor.
            var directory = Path.GetDirectoryName(Path.GetFullPath(indexPath)) ?? throw new InvalidOperationException("Module index has no containing directory.");
            if (FindIndex(directory) is not string selected || !Path.GetFullPath(selected).Equals(Path.GetFullPath(indexPath), OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal)) {
                throw new InvalidOperationException($"Module index '{indexPath}' is missing or ambiguous.");
            }
            return ReadIndex(await ReadIndexDocumentAsync(indexPath, cancellationToken), indexPath);
        }
        internal static async Task<JsonElement> ReadIndexDocumentAsync(string indexPath, CancellationToken cancellationToken) {
            // Read a JSON or JSONC source index once for identity validation and descriptor generation
            try {
                using var document = JsonDocument.Parse(await File.ReadAllTextAsync(indexPath, cancellationToken), new JsonDocumentOptions {
                    CommentHandling = Path.GetExtension(indexPath).Equals(".jsonc", StringComparison.OrdinalIgnoreCase) ? JsonCommentHandling.Skip : JsonCommentHandling.Disallow,
                    AllowTrailingCommas = Path.GetExtension(indexPath).Equals(".jsonc", StringComparison.OrdinalIgnoreCase)
                });
                return document.RootElement.Clone();
            } catch (JsonException exception) {
                throw new InvalidOperationException($"Module index '{indexPath}' contains invalid JSON.", exception);
            }
        }
        internal static IndexInfo ReadIndex(JsonElement root, string indexPath, bool requireMatchingDirectoryName = true) {
            // Validate identity before reading the ordered dependency and publication declarations.
            if (root.ValueKind != JsonValueKind.Object) throw new InvalidOperationException($"Module index '{indexPath}' must contain an object.");
            var definition = JsonObject.Create(root)!;
            var module = ValidateDefinition(definition, indexPath);
            var directoryName = Path.GetFileName(Path.GetDirectoryName(indexPath));
            if ((module == "xshell") != string.Equals(directoryName, "xshell", StringComparison.OrdinalIgnoreCase)) {
                throw new InvalidOperationException($"Module id '{module}' has invalid placement in '{directoryName}'; the xshell directory is reserved for the framework.");
            }
            if (requireMatchingDirectoryName && module != directoryName) {
                throw new InvalidOperationException($"Module ID '{module}' must match its directory name '{directoryName}'.");
            }
            var dependencies = root.TryGetProperty("dependencies", out var declared) ? ReadDependencies(declared, $"Module index '{indexPath}'") : [];
            return new IndexInfo(module, definition["version"]!.GetValue<string>(), dependencies, PackagePublication.Read(definition, indexPath));
        }
        internal static string ValidateDefinition(JsonObject root, string indexPath) {
            // Keep the owning definition and shared XShell configuration separate.
            if (root.ContainsKey("modules") || root.ContainsKey("app")) {
                throw new InvalidOperationException($"Module index '{indexPath}' cannot define top-level modules or app. Migrate to a root-level owning definition.");
            }
            if (root["id"] is not JsonValue idNode || !idNode.TryGetValue<string>(out var id) || !ModuleIds.IsValid(id)) {
                throw new InvalidOperationException($"Module index '{indexPath}' must declare a valid root-level id.");
            }
            if (root["version"] is not JsonValue versionNode || !versionNode.TryGetValue<string>(out var version) || !IsValidVersion(version)) {
                throw new InvalidOperationException($"Module index '{indexPath}' must declare a valid semantic version.");
            }
            if (root.ContainsKey("configUrl") || root.ContainsKey("repositoryId")) {
                throw new InvalidOperationException($"Module index '{indexPath}' cannot define repository-derived configuration.");
            }
            if (root.ContainsKey("xshell") && root["xshell"] is not JsonObject) {
                throw new InvalidOperationException($"Module index '{indexPath}' xshell contribution must be an object.");
            }
            if (root["xshell"] is JsonObject shared && shared.Any(item => item.Key is
                "id" or "version" or "label" or "description" or "copyright" or "icon" or "tags" or "dependencies" or "requires" or "defaults" or
                "params" or "package" or "files" or "hash" or "builtAt" or "configUrl" or "repositoryId" or "modules" or "app")) {
                throw new InvalidOperationException($"Module index '{indexPath}' xshell contribution cannot define framework-owned metadata.");
            }
            ValidateAssets(root);
            if (root["xshell"] is JsonObject framework) ValidateAssets(framework, shared: true);
            return id;

            void ValidateAssets(JsonObject definition, bool shared = false) {
                // Physical metadata belongs to the repository and the virtual base belongs to the framework.
                foreach (var key in new[] { "assetsUrl", "assetsPath", "assetsBasePath" }) {
                    if (definition.ContainsKey(key)) throw new InvalidOperationException($"Module index '{indexPath}' uses obsolete {key}.");
                }
                if (!definition.ContainsKey("assets")) return;
                if (definition["assets"] is not JsonObject assets) throw new InvalidOperationException($"Module index '{indexPath}' assets must be an object.");
                foreach (var key in new[] { "url", "hash", "integrity", "path" }) {
                    if (assets.ContainsKey(key)) throw new InvalidOperationException($"Module index '{indexPath}' cannot define assets.{key}; it is repository-derived or generated.");
                }
                if (assets.ContainsKey("basePath") && !(shared && id == "xshell")) {
                    throw new InvalidOperationException($"Module index '{indexPath}' cannot define assets.basePath outside the framework configuration.");
                }
            }
        }
        internal static IReadOnlyList<KeyValuePair<string, string>> ReadDependencies(JsonElement declared, string context) {
            // preserve authored order for dependency-first composition in the browser
            if (declared.ValueKind != JsonValueKind.Object) throw new InvalidOperationException($"{context} dependencies must be an object.");
            var dependencies = declared.EnumerateObject().Select(dependency => {
                if (dependency.Value.ValueKind != JsonValueKind.String) {
                    throw new InvalidOperationException($"{context} contains an invalid dependency '{dependency.Name}'.");
                }
                return new KeyValuePair<string, string>(dependency.Name, dependency.Value.GetString()!);
            }).ToArray();
            ValidateDependencies(dependencies, context);
            return dependencies;
        }
        internal static void ValidateDependencies(IReadOnlyList<KeyValuePair<string, string>> dependencies, string context) {
            // validate ordered requirements without resolving them
            if (dependencies == null) throw new InvalidOperationException($"{context} must contain dependencies.");
            var ids = new HashSet<string>(StringComparer.Ordinal);
            foreach (var (id, requirement) in dependencies) {
                var prefix = $"module:{id}:";
                if (!ModuleIds.IsValid(id) || requirement == null || !requirement.StartsWith(prefix, StringComparison.Ordinal) ||
                    string.IsNullOrWhiteSpace(requirement[prefix.Length..])) {
                    throw new InvalidOperationException($"{context} contains an invalid dependency '{id}'.");
                }
                if (!ids.Add(id)) throw new InvalidOperationException($"{context} repeats dependency '{id}'.");
            }
        }
    }
}
