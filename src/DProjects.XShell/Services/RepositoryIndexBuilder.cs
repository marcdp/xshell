using System.Text.Json;
using System.Text.Json.Nodes;

namespace DProjects.XShell.Services {

    internal sealed class RepositoryIndexBuilder {

        // vars
        private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

        // methods
        public async Task<string> BuildAsync(string repositoryPath, CancellationToken cancellationToken = default, Func<string, bool>? isContained = null) {
            ArgumentException.ThrowIfNullOrWhiteSpace(repositoryPath);

            // discover modules with valid authored descriptors for the Development catalog
            var modules = new List<string>();
            foreach (var directory in Directory.EnumerateDirectories(repositoryPath)) {
                cancellationToken.ThrowIfCancellationRequested();
                if (!ModuleIds.IsValid(Path.GetFileName(directory)) || isContained?.Invoke(directory) == false) continue;

                var manifest = ModuleIndexBuilder.FindManifest(directory);
                if (manifest == null || isContained?.Invoke(manifest) == false) continue;
                var info = await ModuleIndexBuilder.ReadManifestAsync(manifest, cancellationToken);
                modules.Add(info.Module);
            }

            return CreateJson(modules);
        }

        internal static string CreateJson(IEnumerable<string> moduleIds) {
            ArgumentNullException.ThrowIfNull(moduleIds);

            // derive the same catalog from module identities in either environment
            var modules = new JsonObject();
            foreach (var id in moduleIds.Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal)) {
                if (!ModuleIds.IsValid(id)) throw new InvalidOperationException($"Invalid repository module id '{id}'.");
                modules[id] = new JsonObject { ["url"] = $"{id}/index.json" };
            }
            return new JsonObject { ["modules"] = modules }.ToJsonString(JsonOptions);
        }
    }
}
