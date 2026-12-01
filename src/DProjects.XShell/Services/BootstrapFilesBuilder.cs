using System.Net;
using System.Text.Json;

namespace DProjects.XShell.Services {

    internal sealed class BootstrapFilesBuilder {

        // methods
        internal Dictionary<string, string> Build(Extensions.Configuration config, string environment, string bootstrapPath,
            IReadOnlyDictionary<string, JsonElement>? contributions = null) {
            var result = new Dictionary<string, string>();

            // scan bootstrap path for files
            foreach(var file in Directory.EnumerateFiles(bootstrapPath, "*", SearchOption.AllDirectories)) {
                var relativePath = "/" + Path.GetRelativePath(bootstrapPath, file).Replace("\\", "/");
                var content = File.ReadAllText(file);
                if (relativePath.Equals("/index.html")) {
                    content = ReplacePlaceHolders(content, config, environment, contributions);
                }
                result[relativePath] = content;
            }

            // return
            return result;
        }

        // private methods        
        private string ReplacePlaceHolders(string content, Extensions.Configuration config, string environment, IReadOnlyDictionary<string, JsonElement>? contributions) {
            content = content.Replace("{config.App.Description}", EncodeAttribute(config.App.Description));
            content = content.Replace("{config.Server.ContentSecurityPolicy}", EncodeAttribute(config.Server.ContentSecurityPolicy));
            content = content.Replace("{config.App.BasePath}", EncodeAttribute(config.App.BasePath));
            content = content.Replace("{config.App.Module}", EncodeAttribute(config.App.Module));
            content = content.Replace("{config.App.Params}", EncodeAttribute(string.Join("&",
                config.App.Params.Select(kv => Uri.EscapeDataString(kv.Key) + "=" + Uri.EscapeDataString(kv.Value)))));
            content = content.Replace("{environment}", EncodeAttribute(environment));
            content = content.Replace("{config.App.Sources}", string.Join("\n", config.App.Sources.Select(s => $"<meta name=\"xshell:app.source\" content=\"{EncodeAttribute(s)}\">")));
            // Encode contributions as JSON. Keep explicit overrides in their existing format and apply them last.
            var metadata = contributions?.Where(item => !config.Overrides.ContainsKey(item.Key))
                .Select(item => new KeyValuePair<string, string>(item.Key, item.Value.GetRawText())) ?? [];
            content = content.Replace(
                "{config.Overrides}",
                string.Join("\n", metadata.Concat(config.Overrides).Select(item =>
                    $"<meta name=\"xshell:{EncodeAttribute(item.Key)}\" content=\"{EncodeAttribute(item.Value)}\">"
                ))
            );
            return content;
        }
        private string EncodeAttribute(string value) {
            return WebUtility.HtmlEncode(value);
        }
    }
}
