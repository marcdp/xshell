using System.Text.Json;
using System.Text.Json.Nodes;

namespace DProjects.XShell.Services {

    internal sealed class RepositoryIndexBuilder {

        // vars
        private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

        // inner classes
        internal sealed record ModuleInfo(string Id, string Version);

        // methods
        public async Task<string> BuildAsync(string repositoryPath, CancellationToken cancellationToken = default) {
            ArgumentException.ThrowIfNullOrWhiteSpace(repositoryPath);

            // discover modules with valid repository descriptors
            var modules = new List<ModuleInfo>();
            foreach (var directory in Directory.EnumerateDirectories(repositoryPath)) {
                cancellationToken.ThrowIfCancellationRequested();

                var directoryName = Path.GetFileName(directory);
                if (!ModuleIds.IsValid(directoryName)) continue;

                var manifest = ModuleIndexBuilder.FindManifest(directory);
                if (manifest == null) continue;

                var info = await ModuleIndexBuilder.ReadManifestAsync(manifest, cancellationToken);
                modules.Add(new ModuleInfo(info.Module, info.Version));
            }

            return CreateJson(modules);
        }

        internal static string CreateJson(IEnumerable<ModuleInfo> modules) {
            ArgumentNullException.ThrowIfNull(modules);

            // retain Development's existing selection of versions with build metadata
            var entries = modules.GroupBy(module => module.Id, StringComparer.Ordinal).Select(group =>
                new ModuleInfo(group.Key, GetLatestVersion(group.Select(module => module.Version).Where(version => !IsPrerelease(version)))));
            return SerializeCatalog(entries);
        }

        internal static string CreateProductionJson(IEnumerable<ProductionModuleIndex> indexes) {
            ArgumentNullException.ThrowIfNull(indexes);

            // use the caller's full set of selections, with one supplied index per module
            var entries = new List<ModuleInfo>();
            var modules = new HashSet<string>(StringComparer.Ordinal);
            foreach (var index in indexes) {
                ModuleIndexBuilder.ValidateProduction(index);
                if (!modules.Add(index.Module)) throw new InvalidOperationException($"Multiple production indexes supplied for module '{index.Module}'.");

                // match bootstrap's plain major.minor.patch selection without integer parsing
                var latest = GetLatestVersion(index.Versions.Keys.Where(version => version.IndexOfAny(['-', '+']) < 0));
                entries.Add(new ModuleInfo(index.Module, latest));
            }
            return SerializeCatalog(entries);
        }

        // private methods
        private static string SerializeCatalog(IEnumerable<ModuleInfo> entries) {
            // use the same catalog contract for Development and Production
            var index = new JsonObject {
                ["modules"] = new JsonObject(entries.OrderBy(module => module.Id, StringComparer.Ordinal)
                    .Select(module => new KeyValuePair<string, JsonNode?>(module.Id, CreateModuleEntry(module))))
            };
            return index.ToJsonString(JsonOptions);
        }

        private static JsonObject CreateModuleEntry(ModuleInfo module) {
            // expose the descriptor URL and optional stable release version
            var entry = new JsonObject {
                ["url"] = $"{module.Id}/index.json"
            };
            if (module.Version.Length > 0) entry["latest"] = module.Version;
            return entry;
        }

        private static string GetLatestVersion(IEnumerable<string> versions) {
            var candidates = versions.ToArray();
            return candidates.Length == 0 ? "" : candidates.Aggregate((latest, candidate) =>
                CompareStableVersions(candidate, latest) > 0 ? candidate : latest);
        }
        private static int CompareStableVersions(string left, string right) {
            // compare semantic-version numeric identifiers without integer overflow
            var leftCore = WithoutBuildMetadata(left);
            var rightCore = WithoutBuildMetadata(right);
            var leftParts = leftCore.Split('.');
            var rightParts = rightCore.Split('.');
            for (var index = 0; index < 3; index++) {
                var comparison = CompareNumericIdentifiers(leftParts[index], rightParts[index]);
                if (comparison != 0) return comparison;
            }
            return string.CompareOrdinal(left, right);
        }
        private static string WithoutBuildMetadata(string version) {
            var buildSeparator = version.IndexOf('+');
            return buildSeparator < 0 ? version : version[..buildSeparator];
        }
        private static int CompareNumericIdentifiers(string left, string right) {
            left = left.TrimStart('0');
            right = right.TrimStart('0');
            if (left.Length != right.Length) return left.Length.CompareTo(right.Length);
            return string.CompareOrdinal(left, right);
        }

        private static bool IsPrerelease(string version) {
            var releaseEnd = version.IndexOfAny(['-', '+']);
            return releaseEnd >= 0 && version[releaseEnd] == '-';
        }
    }
}
