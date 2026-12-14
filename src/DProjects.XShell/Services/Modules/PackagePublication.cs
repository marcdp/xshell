using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace DProjects.XShell.Services.Modules {

    // Reads and validates the package publication declaration owned by a descriptor.
    internal static partial class PackagePublication {

        // inner classes
        internal sealed record Declaration(IReadOnlyList<string> Publish, IReadOnlyList<NamedBootstrap> Bootstraps) {
            public string[] ProductionFiles() {
                // Derive the physical publication set without changing either authored declaration.
                return Publish.Concat(Bootstraps.Select(bootstrap => bootstrap.ArchiveName)).ToArray();
            }
        }

        // fields
        internal const string ArchiveName = "module.zip";

        // methods
        internal static Declaration Read(JsonObject root, string context) {
            // Publication is owned by the root definition.
            if (!root.TryGetPropertyValue("package", out var declared)) return new([], []);
            if (declared is not JsonObject package || package.Any(entry => entry.Key is not ("publish" or "bootstraps"))) {
                throw new InvalidOperationException($"Descriptor '{context}' package must be an object with optional publish and bootstraps properties.");
            }
            var field = $"Descriptor '{context}' package";
            var files = package.TryGetPropertyValue("publish", out var publish) ? ReadPublish(publish, field) : [];
            if (!package.TryGetPropertyValue("bootstraps", out var authored)) return new(files, []);

            // Only exact browser-selectable versions can be embedded as application roots.
            var version = root["version"]!.GetValue<string>();
            if (!ModuleIndex.IsStableVersion(version) || authored is not JsonObject bootstraps) {
                throw new InvalidOperationException($"{field}.bootstraps must be a named object on a module with a stable major.minor.patch version.");
            }
            var id = root["id"]!.GetValue<string>();
            if (id == "xshell") throw new InvalidOperationException($"{field}.bootstraps requires an ordinary module that can be selected as the application root.");
            var description = root["description"] is JsonValue value && value.TryGetValue<string>(out var summary) ? summary : "";
            return new(files, bootstraps.OrderBy(item => item.Key, StringComparer.Ordinal)
                .Select(item => NamedBootstrap.Read(item.Key, item.Value, id, version, description, field)).ToArray());
        }
        internal static bool IsArtifactPath(string path) {
            // Reserve generated outputs and require decoded, portable paths for physical publication.
            if (!FilePath().IsMatch(path) || EncodedOctet().IsMatch(path)) return false;
            return path == "/" + ModuleIndexFileNames.Json || path == "/" + ArchiveName || BootstrapArchive().IsMatch(path[1..]) ||
                !IsReservedRootName(path[1..].Split('/')[0]);
        }
        internal static bool IsReservedRootName(string name) {
            // Reserve descriptor and archive names regardless of case, including directory prefixes.
            return name.Equals(ModuleIndexFileNames.Json, StringComparison.OrdinalIgnoreCase) ||
                name.Equals(ModuleIndexFileNames.Jsonc, StringComparison.OrdinalIgnoreCase) ||
                name.Equals(ArchiveName, StringComparison.OrdinalIgnoreCase) || IsLegacyDescriptorName(name) || IsBootstrapArchiveName(name);
        }
        internal static bool IsBootstrapArchiveName(string name) {
            // Recognize the reserved root archive namespace and its case aliases.
            return BootstrapArchive().IsMatch(name.ToLowerInvariant());
        }
        internal static void ValidateSourceArchiveNames(string directory) {
            // Check every immediate authored resource, including empty directories.
            foreach (var entry in Directory.EnumerateFileSystemEntries(directory)) ValidateSourceArchiveName(entry);
        }
        internal static void ValidateSourceArchiveName(string entry) {
            // Reject authored files, directories and case aliases in the generated namespace.
            if (IsBootstrapArchiveName(Path.GetFileName(entry))) {
                throw new InvalidOperationException($"Authored resource '{entry}' collides with the reserved Bootstrap archive namespace.");
            }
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
        private static IReadOnlyList<string> ReadPublish(JsonNode? publish, string field) {
            // Reserve descriptor and archive outputs and track directory prefixes for portable publication.
            if (publish is not JsonArray paths) throw new InvalidOperationException($"{field}.publish must be an array.");
            var files = new List<string>(paths.Count);
            var entries = CreatePathRegistry();
            foreach (var item in paths) {
                if (item is not JsonValue value || !value.TryGetValue<string>(out var path) || !IsArtifactPath(path) || IsReservedRootName(path[1..].Split('/')[0])) {
                    throw new InvalidOperationException($"{field}.publish contains an invalid module-root-relative file path: {item?.ToJsonString() ?? "null"}.");
                }
                RegisterPath(entries, path, field + ".publish");
                files.Add(path[1..]);
            }
            return files;
        }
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
        [GeneratedRegex(@"\Abootstrap\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*\.zip\z", RegexOptions.CultureInvariant)]
        private static partial Regex BootstrapArchive();
    }
}
