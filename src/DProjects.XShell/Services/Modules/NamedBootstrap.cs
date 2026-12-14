using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using DProjects.XShell.Configuration;

namespace DProjects.XShell.Services.Modules {

    // Reads a module-owned Bootstrap configuration and validates its deployment inputs.
    internal sealed partial record NamedBootstrap(string Name, string BasePath, string Description, string ContentSecurityPolicy,
        BootstrapFilesBuilder.ApplicationConfiguration Application, BootstrapManifest? Manifest, string[] LocalIcons) {

        // props
        internal string ArchiveName => $"bootstrap.{Name}.zip";

        // methods
        internal static NamedBootstrap Read(string name, JsonNode? value, string moduleId, string version, string description, string context) {
            // Accept only the named deployment vocabulary and derive the exact root from the owner.
            var field = $"{context}.bootstraps.{name}";
            if (!ModuleIds.IsValid(name) || name is "constructor" or "prototype") {
                throw new InvalidOperationException($"{context}.bootstraps requires canonical lowercase names with safe property names.");
            }
            if (value is not JsonObject config || config.Any(member => member.Key is not
                ("environment" or "basePath" or "description" or "repositories" or "params" or "xshell" or "contentSecurityPolicy" or "manifest"))) {
                throw new InvalidOperationException($"{field} must be a Bootstrap configuration object with only supported properties. Pack supplies root.");
            }

            // Check the JSON shape here and leave repository URL validation to the shared application builder.
            try {
                if (config["repositories"] is not JsonArray repositories || repositories.Any(item => item is not JsonValue url || !url.TryGetValue<string>(out _))) {
                    throw new InvalidOperationException($"{field}.repositories must be an array of repository index URLs.");
                }
                // Validate the authored mount first so repository references resolve against the deployment path.
                var mount = ReadString("basePath", "");
                if (!RequestPaths.IsMountPath(mount) || !MountPath().IsMatch(mount) || BootstrapFilesBuilder.HasAmbiguousPathEscape(mount) ||
                    mount.Split('/').Select(Uri.UnescapeDataString)
                    .Any(part => part is "." or ".." || part.IndexOfAny(['/', '\\', '?', '#', '%']) >= 0 || part.Any(char.IsControl))) {
                    throw new InvalidOperationException($"{field}.basePath must be an absolute mount path with URL-safe segments and no trailing slash.");
                }
                if (mount == "/") mount = "";
                var parameters = ReadObject("params")?.Deserialize<Dictionary<string, string>>() ?? new();
                var xshell = ReadObject("xshell")?.Deserialize<Dictionary<string, JsonElement>>() ?? new();
                var application = BootstrapFilesBuilder.CreateConfiguration($"module:{moduleId}:{version}", ReadString("environment", "Production"),
                    repositories.Select(url => url!.GetValue<string>()).ToArray(), parameters, xshell, new Dictionary<string, JsonElement>(), field, mount);
                var summary = ReadString("description", description);
                var csp = ReadString("contentSecurityPolicy", BootstrapFilesBuilder.DefaultContentSecurityPolicy);
                var manifest = config.TryGetPropertyValue("manifest", out var manifestNode)
                    ? new BootstrapManifest(JsonSerializer.SerializeToElement(manifestNode), field + ".manifest") : null;
                return new(name, mount, summary, csp, application, manifest, manifest?.LocalIcons(mount, field + ".manifest") ?? []);
            } catch (Exception exception) when (exception is JsonException or ServerConfigurationException) {
                throw new InvalidOperationException(exception is JsonException ? $"{field} contains an invalid property value." : exception.Message, exception);
            }

            string ReadString(string key, string fallback) {
                // Default only omitted fields.
                if (!config.TryGetPropertyValue(key, out var item)) return fallback;
                if (item is JsonValue scalar && scalar.TryGetValue<string>(out var text)) return text;
                throw new InvalidOperationException($"{field}.{key} must be a string.");
            }
            JsonObject? ReadObject(string key) {
                // Validate keys even when they are nested inside arrays.
                if (!config.TryGetPropertyValue(key, out var item)) return null;
                if (item is JsonObject obj && XShellConfigurationContributions.IsSafeValue(JsonSerializer.SerializeToElement(obj))) return obj;
                throw new InvalidOperationException($"{field}.{key} must be an object with safe property names.");
            }
        }

        // methods private
        [GeneratedRegex(@"\A(?:/|(?:/(?:[a-zA-Z0-9._~!$&'()+,;=:@-]|%[a-fA-F0-9]{2})+)*)\z", RegexOptions.CultureInvariant)]
        private static partial Regex MountPath();
    }
}
