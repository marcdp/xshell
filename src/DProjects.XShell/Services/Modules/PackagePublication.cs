using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace DProjects.XShell.Services.Modules {

    // Reads and validates the package publication declaration owned by a descriptor.
    internal static partial class PackagePublication {

        // fields
        internal const string ArchiveName = "module.zip";

        // methods
        internal static IReadOnlyList<string> Read(JsonObject root, DescriptorKind kind, string id, string context) {
            // Only the owning framework or local module definition may declare publication artifacts.
            var framework = root["xshell"] as JsonObject;
            var modules = root["modules"] as JsonObject;
            var foreignModulePackage = modules?.Any(entry => entry.Value is JsonObject definition && definition.ContainsKey("package") &&
                (kind == DescriptorKind.XShell || entry.Key != id || definition.ContainsKey("configUrl"))) == true;
            if (root.ContainsKey("package") || (kind == DescriptorKind.Module && framework?.ContainsKey("package") == true) || foreignModulePackage) {
                throw new InvalidOperationException($"Descriptor '{context}' declares package metadata outside its owning definition.");
            }
            var owner = kind == DescriptorKind.XShell ? framework : modules?[id] as JsonObject;
            if (owner == null || !owner.TryGetPropertyValue("package", out var declared)) return [];
            if (declared is not JsonObject package || package.Any(entry => entry.Key != "publish")) {
                throw new InvalidOperationException($"Descriptor '{context}' package must be an object with only the optional publish property.");
            }
            if (!package.TryGetPropertyValue("publish", out var publish)) return [];
            if (publish is not JsonArray paths) throw new InvalidOperationException($"Descriptor '{context}' package.publish must be an array.");

            // Reserve descriptor and archive outputs and track every directory prefix for portable publication.
            var files = new List<string>(paths.Count);
            var entries = CreatePathRegistry();
            foreach (var item in paths) {
                if (item is not JsonValue value || !value.TryGetValue<string>(out var path) || !IsArtifactPath(path)) {
                    throw new InvalidOperationException($"Descriptor '{context}' package.publish contains an invalid module-root-relative file path: {item?.ToJsonString() ?? "null"}.");
                }
                RegisterPath(entries, path, $"Descriptor '{context}' package.publish");
                files.Add(path[1..]);
            }
            return files;
        }

        internal static bool IsArtifactPath(string path) {
            // Reserve generated outputs and require decoded, portable paths for physical publication.
            if (!FilePath().IsMatch(path) || EncodedOctet().IsMatch(path)) return false;
            var first = path[1..].Split('/')[0];
            return !first.Equals(ArchiveName, StringComparison.OrdinalIgnoreCase) &&
                (path == "/manifest.json" || !first.Equals(ManifestFileNames.Json, StringComparison.OrdinalIgnoreCase));
        }
        internal static void ValidateArtifactPaths(IEnumerable<string> paths, string context) {
            // Apply the declaration's collision rules to additional catalog artifacts.
            var entries = CreatePathRegistry();
            foreach (var path in paths) {
                if (path != "/manifest.json") RegisterPath(entries, path, context);
            }
        }

        // methods private
        private static Dictionary<string, (string Path, bool IsDirectory)> CreatePathRegistry() {
            // Reserve the generated manifest and archive at the package root.
            return new(StringComparer.OrdinalIgnoreCase) {
                [ManifestFileNames.Json] = (ManifestFileNames.Json, false),
                [ArchiveName] = (ArchiveName, false)
            };
        }
        private static void RegisterPath(Dictionary<string, (string Path, bool IsDirectory)> entries, string path, string context) {
            // Keep each directory prefix portable and reject duplicate or case-aliased artifacts.
            var relative = path[1..];
            var prefix = "";
            foreach (var segment in relative.Split('/')) {
                prefix = prefix.Length == 0 ? segment : $"{prefix}/{segment}";
                var isDirectory = prefix.Length != relative.Length;
                if (entries.TryAdd(prefix, (prefix, isDirectory))) continue;
                var existing = entries[prefix];
                if (!isDirectory || !existing.IsDirectory || existing.Path != prefix) {
                    throw new InvalidOperationException($"{context} published artifact path '{path}' collides with '{existing.Path}'.");
                }
            }
        }
        [GeneratedRegex("\\A(?:/(?!(?i:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:[ .]|/|\\z))" +
            "[^/\\\\:*?\"<>|#\\[\\]{}\\x00-\\x1f\\x7f]*[^/\\\\:*?\"<>|#\\[\\]{}\\x00-\\x1f\\x7f. ])+\\z", RegexOptions.CultureInvariant)]
        private static partial Regex FilePath();
        [GeneratedRegex("%[0-9A-Fa-f]{2}")]
        private static partial Regex EncodedOctet();
    }
}
