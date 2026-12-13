using System.Text.Json;
using System.Text.Json.Nodes;

namespace DProjects.XShell.Services.Modules {

    internal enum DescriptorKind { Module, XShell }

    // Distinguishes framework and module descriptors by the directory that owns them.
    internal static class DescriptorClassifier {

        // methods
        public static DescriptorKind GetKind(string descriptorPath) {
            // Distinguish the framework descriptor from ordinary module descriptors by its parent directory.
            ArgumentException.ThrowIfNullOrWhiteSpace(descriptorPath);

            // Descriptor paths may be filesystem paths or slash-separated request paths.
            // Classification is deliberately path-only: the immediate parent owns the kind.
            var path = descriptorPath.TrimEnd('/', '\\');
            var fileSeparator = path.LastIndexOfAny(['/', '\\']);
            if (fileSeparator < 0) return DescriptorKind.Module;
            var parent = path[..fileSeparator].TrimEnd('/', '\\');
            var parentSeparator = parent.LastIndexOfAny(['/', '\\']);
            var parentName = parent[(parentSeparator + 1)..];
            return string.Equals(parentName, "xshell", StringComparison.OrdinalIgnoreCase) ?
                DescriptorKind.XShell : DescriptorKind.Module;
        }
    }

    // Generates a descriptor's current file inventory and resource metadata.
    internal sealed class DescriptorInventory {

        // fields
        private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

        // methods
        public async Task<string> CreateJsonAsync(string descriptorPath, DescriptorKind kind, CancellationToken cancellationToken) {
            // Generate a descriptor with the current resource inventory from the authored JSON or JSONC.
            var root = JsonNode.Parse(await File.ReadAllTextAsync(descriptorPath, cancellationToken), documentOptions: new JsonDocumentOptions {
                CommentHandling = JsonCommentHandling.Skip,
                AllowTrailingCommas = true
            }) as JsonObject ?? throw new InvalidOperationException($"Invalid configuration '{descriptorPath}'.");
            var directory = Path.GetDirectoryName(descriptorPath) ?? throw new InvalidOperationException($"Descriptor '{descriptorPath}' has no containing directory.");

            // Find the owner and validate packaging metadata before reading the Development resources.
            var id = "xshell";
            JsonObject owner;
            if (kind == DescriptorKind.Module) {
                var modules = root["modules"] as JsonObject ??
                    throw new InvalidOperationException($"Module configuration '{descriptorPath}' must contain a modules object.");
                var locals = modules.Where(item => item.Value is JsonObject value && !value.ContainsKey("configUrl")).ToArray();
                if (locals.Length != 1) {
                    throw new InvalidOperationException($"Module configuration '{descriptorPath}' must contain exactly one local module definition, but found {locals.Length}.");
                }
                id = locals[0].Key;
                owner = (JsonObject)locals[0].Value!;
            } else {
                owner = root["xshell"] as JsonObject ?? throw new InvalidOperationException($"XShell configuration '{descriptorPath}' must contain xshell.");
            }
            PackagePublication.Read(root, kind, id, descriptorPath);

            // Replace authored inventory metadata with the current physical inventory.
            var physicalInventory = await new FilesIndexer().CreateAsync(directory, cancellationToken, null, skipLinks: true);
            owner["files"] = CreateJsonArray(await new ResourceMetadataBuilder().EnrichAsync(directory, physicalInventory, cancellationToken));
            RemovePublicationIntegrity(root);
            return root.ToJsonString(JsonOptions);
        }
        internal static void RemovePublicationIntegrity(JsonObject root) {
            // Strip publication fields at asset ownership sites, including authored contributions.
            RemoveIntegrity(root["xshell"] as JsonObject);
            if (root["modules"] is JsonObject modules) {
                foreach (var item in modules) RemoveIntegrity(item.Value as JsonObject);
            }

            static void RemoveIntegrity(JsonObject? definition) {
                // Remove production-only integrity metadata from the descriptor copy.
                if (definition?["assets"] is JsonObject assets && assets.Remove("integrity") && assets.Count == 0) {
                    definition.Remove("assets");
                }
            }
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
