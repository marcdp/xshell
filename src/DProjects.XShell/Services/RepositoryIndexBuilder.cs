using System.Text.Json;
using System.Text.Json.Nodes;

namespace DProjects.XShell.Services {

    internal readonly record struct RepositoryMetadata(string? Id, string? Label, string? Description, string? Author, string? Website, string? Icon,
        IReadOnlyList<string>? Tags);

    internal sealed class RepositoryIndexBuilder {

        // vars
        private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

        // methods
        public async Task<string> BuildAsync(string repositoryPath, CancellationToken cancellationToken = default, Func<string, bool>? isContained = null,
            RepositoryMetadata metadata = default) {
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

            return CreateJson(modules, metadata);
        }

        internal static string CreateJson(IEnumerable<string> moduleIds, RepositoryMetadata metadata = default) {
            ArgumentNullException.ThrowIfNull(moduleIds);

            // derive the same catalog from module identities in either environment
            var modules = new JsonObject();
            foreach (var id in moduleIds.Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal)) {
                if (!ModuleIds.IsValid(id)) throw new InvalidOperationException($"Invalid repository module id '{id}'.");
                modules[id] = new JsonObject { ["url"] = $"{id}/index.json" };
            }

            // Write every repository metadata field and preserve authored tag order.
            var tags = metadata.Tags ?? [];
            MetadataTags.Validate(tags, "Repository metadata 'tags'");
            var catalog = new JsonObject {
                ["id"] = metadata.Id ?? "",
                ["label"] = metadata.Label ?? "",
                ["description"] = metadata.Description ?? "",
                ["author"] = metadata.Author ?? "",
                ["website"] = metadata.Website ?? "",
                ["icon"] = metadata.Icon ?? "",
                ["tags"] = new JsonArray(tags.Select(tag => JsonValue.Create(tag)).ToArray()),
                ["modules"] = modules
            };
            return catalog.ToJsonString(JsonOptions);
        }
    }
}
