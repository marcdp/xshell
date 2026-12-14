using System.Text.Json;
using System.Text.Json.Nodes;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Modules;

namespace DProjects.XShell.Services {

    // Renders a native Web App Manifest and identifies the local files needed by the application.
    internal sealed class BootstrapManifest {

        // fields
        internal const string Path = "/manifest.webmanifest";
        private readonly JsonObject mContent;
        private readonly string[] mIconSources;

        // ctor
        internal BootstrapManifest(JsonElement manifest, string field) {
            if (manifest.ValueKind != JsonValueKind.Object || !XShellConfigurationContributions.IsSafeValue(manifest)) {
                throw new ServerConfigurationException($"{field} must be a JSON object with safe property names.");
            }
            foreach (var member in new[] { "id", "name", "short_name", "start_url", "scope", "description", "display", "orientation", "theme_color", "background_color" }) {
                if (manifest.TryGetProperty(member, out var value) && value.ValueKind != JsonValueKind.String) {
                    throw new ServerConfigurationException($"{field}.{member} must be a string.");
                }
            }
            var sources = new List<string>();
            if (manifest.TryGetProperty("icons", out var icons)) {
                if (icons.ValueKind != JsonValueKind.Array) throw new ServerConfigurationException($"{field}.icons must be an array.");
                foreach (var icon in icons.EnumerateArray()) {
                    if (icon.ValueKind != JsonValueKind.Object || !icon.TryGetProperty("src", out var src) ||
                        src.ValueKind != JsonValueKind.String || string.IsNullOrWhiteSpace(src.GetString()) ||
                        new[] { "sizes", "type", "purpose" }.Any(key => icon.TryGetProperty(key, out var member) && member.ValueKind != JsonValueKind.String)) {
                        throw new ServerConfigurationException($"{field}.icons must contain objects with a nonempty src and string icon properties.");
                    }
                    sources.Add(src.GetString()!);
                }
            }
            mIconSources = sources.ToArray();
            mContent = JsonObject.Create(manifest)!;
        }

        // methods
        internal string Render(string basePath, string defaultName) {
            // Use the canonical scope URL as the default application identity and launch URL.
            var manifest = (JsonObject)mContent.DeepClone();
            foreach (var member in new[] { "id", "start_url", "scope" }) {
                if (!manifest.ContainsKey(member)) manifest[member] = basePath + "/";
            }
            if (!manifest.ContainsKey("name")) manifest["name"] = defaultName;
            return manifest.ToJsonString();
        }
        internal string[] LocalIcons(string basePath, string field) {
            // Keep each local icon at the application-relative path requested by the browser.
            var paths = new HashSet<string>(StringComparer.Ordinal);
            foreach (var source in mIconSources) {
                if (source != source.Trim() || source.Any(char.IsControl) || source.Contains('\\')) {
                    throw new ServerConfigurationException($"{field}.icons contains an invalid URL.");
                }
                if (source.StartsWith("//", StringComparison.Ordinal) || (!source.StartsWith('/') && Uri.TryCreate(source, UriKind.Absolute, out _))) {
                    if (!Uri.TryCreate(new Uri("https://localhost/"), source, out var remote) || remote.Scheme is not ("http" or "https") || remote.UserInfo.Length != 0) {
                        throw new ServerConfigurationException($"{field}.icons must use local paths or HTTP(S) URLs without credentials.");
                    }
                    continue;
                }
                var mount = basePath + "/";
                var path = source.Split('?', '#')[0];
                if (path.StartsWith('/')) {
                    if (!path.StartsWith(mount, StringComparison.Ordinal)) {
                        throw new ServerConfigurationException($"{field}.icons contains a path outside the application mount.");
                    }
                    path = path[mount.Length..];
                } else if (path.StartsWith("./", StringComparison.Ordinal)) {
                    path = path[2..];
                }
                var segments = path.Split('/').Select(Uri.UnescapeDataString).ToArray();
                var relative = "/" + string.Join('/', segments);
                if (segments.Any(segment => segment.Contains('/')) || !PackagePublication.IsArtifactPath(relative) ||
                    new[] { "/index.html", "/index.js", "/sw.js", "/favicon.svg", "/index.json", Path }
                        .Contains("/" + segments[0], StringComparer.OrdinalIgnoreCase)) {
                    throw new ServerConfigurationException($"{field}.icons contains an unsafe path or collides with an application file.");
                }
                paths.Add(relative);
            }
            PackagePublication.ValidateArtifactPaths(paths, field + ".icons");
            return paths.Order(StringComparer.Ordinal).ToArray();
        }
    }
}
