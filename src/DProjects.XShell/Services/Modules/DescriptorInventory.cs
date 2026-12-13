using System.Text.Json;
using System.Text.Json.Nodes;

namespace DProjects.XShell.Services.Modules {

    // Generates a descriptor's current file inventory and resource metadata.
    internal sealed class DescriptorInventory {

        // fields
        private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

        // methods
        public async Task<string> CreateJsonAsync(string descriptorPath, CancellationToken cancellationToken) {
            // Generate the Development index using the same owning contract as Pack.
            var document = await ModuleIndex.ReadIndexDocumentAsync(descriptorPath, cancellationToken);
            ModuleIndex.ReadIndex(document, descriptorPath);
            var root = JsonObject.Create(document)!;
            var directory = Path.GetDirectoryName(descriptorPath)!;

            // Replace generated metadata with the current resource inventory.
            root.Remove("hash");
            root.Remove("builtAt");
            if (root["assets"] is JsonObject { Count: 0 }) root.Remove("assets");
            var physicalInventory = await new FilesIndexer().CreateAsync(directory, cancellationToken, null, skipLinks: true);
            root["files"] = CreateJsonArray(await new ResourceMetadataBuilder().EnrichAsync(directory, physicalInventory, cancellationToken));
            return root.ToJsonString(JsonOptions);
        }
        public static JsonArray CreateJsonArray(IEnumerable<EnrichedFileIndexItem> files) {
            // keep the structured inventory authoritative until descriptor serialization
            return new JsonArray(files.Select(file => {
                var result = new JsonObject {
                    ["path"] = file.File.Path,
                    ["size"] = file.File.Size,
                    ["hash"] = file.File.Hash
                };
                if (file.Resource != null) result["resource"] = file.Resource;
                return (JsonNode?)result;
            }).ToArray());
        }
    }
}
