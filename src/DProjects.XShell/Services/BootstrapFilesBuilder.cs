using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using DProjects.XShell.Middlewares;

namespace DProjects.XShell.Services {

    // Loads bundled bootstrap files and renders the application entry page with host-provided settings.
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
        internal static string RenderIndex(string template, AppMiddleware.Options options, string publicBasePath, string environment,
            IReadOnlyDictionary<string, JsonElement> client) {
            // Substitute only tokens in the bundled template. Authored values are data even if they contain a token.
            return Placeholder().Replace(template, match => match.Value switch {
                "{description}" => WebUtility.HtmlEncode(options.Description),
                "{contentSecurityPolicy}" => WebUtility.HtmlEncode(options.ContentSecurityPolicy),
                "{basePath}" => WebUtility.HtmlEncode(publicBasePath),
                "{module}" => WebUtility.HtmlEncode(options.Module),
                "{params}" => WebUtility.HtmlEncode(string.Join("&", options.Params.Select(item =>
                    Uri.EscapeDataString(item.Key) + "=" + Uri.EscapeDataString(item.Value)))),
                "{environment}" => WebUtility.HtmlEncode(environment),
                "{repositories}" => string.Join("\n", options.Repositories.Select(repositoryUrl =>
                    $"<meta name=\"xshell:app.repository\" content=\"{WebUtility.HtmlEncode(repositoryUrl)}\">")),
                "{client}" => string.Join("\n", client.Select(item =>
                    $"<meta name=\"xshell:{WebUtility.HtmlEncode(item.Key)}\" content=\"{WebUtility.HtmlEncode(item.Value.GetRawText())}\">")),
                _ => match.Value
            });
        }

        // methods private
        [GeneratedRegex(@"\{(?:description|basePath|module|params|repositories|contentSecurityPolicy|client|environment)\}")]
        private static partial Regex Placeholder();
    }
}
