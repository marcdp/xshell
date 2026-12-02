using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using DProjects.XShell.Middlewares;

namespace DProjects.XShell.Services {

    internal static partial class BootstrapFilesBuilder {

        // methods
        internal static Dictionary<string, string> Load(string bootstrapPath) {
            // Cache bundled files at startup and exclude linked files and directories.
            var result = new Dictionary<string, string>(StringComparer.Ordinal);
            var enumeration = new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint, IgnoreInaccessible = false };
            foreach (var file in Directory.EnumerateFiles(bootstrapPath, "*", enumeration)) {
                var relativePath = "/" + Path.GetRelativePath(bootstrapPath, file).Replace(Path.DirectorySeparatorChar, '/');
                result.Add(relativePath, File.ReadAllText(file));
            }
            return result;
        }

        internal static string RenderIndex(string template, XShellWebMiddleware.Options options, string publicBasePath, string environment,
            IReadOnlyDictionary<string, JsonElement> client) {
            // Substitute only tokens in the bundled template. Authored values are data even if they contain a token.
            return Placeholder().Replace(template, match => match.Value switch {
                "{config.App.Description}" => WebUtility.HtmlEncode(options.Description),
                "{config.Server.ContentSecurityPolicy}" => WebUtility.HtmlEncode(options.ContentSecurityPolicy),
                "{config.App.BasePath}" => WebUtility.HtmlEncode(publicBasePath),
                "{config.App.Module}" => WebUtility.HtmlEncode(options.Module),
                "{config.App.Params}" => WebUtility.HtmlEncode(string.Join("&", options.Params.Select(item =>
                    Uri.EscapeDataString(item.Key) + "=" + Uri.EscapeDataString(item.Value)))),
                "{environment}" => WebUtility.HtmlEncode(environment),
                "{config.App.Sources}" => string.Join("\n", options.Sources.Select(source =>
                    $"<meta name=\"xshell:app.source\" content=\"{WebUtility.HtmlEncode(source)}\">")),
                "{config.Overrides}" => string.Join("\n", client.Select(item =>
                    $"<meta name=\"xshell:{WebUtility.HtmlEncode(item.Key)}\" content=\"{WebUtility.HtmlEncode(item.Value.GetRawText())}\">")),
                _ => match.Value
            });
        }

        [GeneratedRegex(@"\{(?:config\.[\w.]+|environment)\}")]
        private static partial Regex Placeholder();
    }
}
