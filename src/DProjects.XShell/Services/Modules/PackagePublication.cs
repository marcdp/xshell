using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace DProjects.XShell.Services.Modules {

    // Reads and validates the package publication declaration owned by a descriptor.
    internal static partial class PackagePublication {

        // fields
        internal const string ArchiveName = "module.zip";

        // methods
        internal static IReadOnlyList<string> Read(JsonObject root, string context) {
            // Publication is owned by the root definition.
            if (!root.TryGetPropertyValue("package", out var declared)) return [];
            if (declared is not JsonObject package || package.Any(entry => entry.Key != "publish")) {
                throw new InvalidOperationException($"Descriptor '{context}' package must be an object with only the optional publish property.");
            }
            if (!package.TryGetPropertyValue("publish", out var publish)) return [];
            if (publish is not JsonArray paths) throw new InvalidOperationException($"Descriptor '{context}' package.publish must be an array.");

            // Reserve descriptor and archive outputs and track every directory prefix for portable publication.
            var files = new List<string>(paths.Count);
            var entries = CreatePathRegistry();
            foreach (var item in paths) {
                if (item is not JsonValue value || !value.TryGetValue<string>(out var path) || !IsArtifactPath(path) || IsReservedRootName(path[1..].Split('/')[0])) {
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
            return path == "/" + ModuleIndexFileNames.Json || path == "/" + ArchiveName || !IsReservedRootName(path[1..].Split('/')[0]);
        }
        internal static bool IsReservedRootName(string name) {
            // Reserve descriptor and archive names regardless of case, including directory prefixes.
            return name.Equals(ModuleIndexFileNames.Json, StringComparison.OrdinalIgnoreCase) ||
                name.Equals(ModuleIndexFileNames.Jsonc, StringComparison.OrdinalIgnoreCase) ||
                name.Equals(ArchiveName, StringComparison.OrdinalIgnoreCase) || IsLegacyDescriptorName(name);
        }
        internal static bool IsLegacyDescriptorName(string name) {
            // Recognize retired descriptor names for migration diagnostics.
            return name.Equals("manifest.json", StringComparison.OrdinalIgnoreCase) || name.Equals("manifest.jsonc", StringComparison.OrdinalIgnoreCase);
        }
        internal static void ValidateArtifactPaths(IEnumerable<string> paths, string context) {
            // Apply the declaration's collision rules to additional catalog artifacts.
            var entries = CreatePathRegistry();
            foreach (var path in paths) {
                if (path != "/" + ModuleIndexFileNames.Json) RegisterPath(entries, path, context);
            }
        }

        // methods private
        private static Dictionary<string, (string Path, bool IsDirectory)> CreatePathRegistry() {
            // Reserve the generated index and archive at the package root.
            return new(StringComparer.OrdinalIgnoreCase) {
                [ModuleIndexFileNames.Json] = (ModuleIndexFileNames.Json, false),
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
