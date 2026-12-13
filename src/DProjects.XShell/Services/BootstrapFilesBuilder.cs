using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using DProjects.XShell.Middlewares;

namespace DProjects.XShell.Services {

    // Loads bundled startup files and generates the browser-facing application documents.
    internal static partial class BootstrapFilesBuilder {

        // fields
        private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };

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
        internal static string RenderIndex(string template, AppMiddleware.Options options, string publicBasePath) {
            // Substitute only tokens in the bundled template. Authored values are data even if they contain a token.
            return Placeholder().Replace(template, match => match.Value switch {
                "{description}" => WebUtility.HtmlEncode(options.Description),
                "{contentSecurityPolicy}" => WebUtility.HtmlEncode(options.ContentSecurityPolicy),
                "{basePath}" => WebUtility.HtmlEncode(publicBasePath),
                _ => match.Value
            });
        }
        internal static byte[] BuildApplicationIndex(AppMiddleware.Options options, string environment, JsonObject xshell) {
            // Serialize only the browser-facing startup inputs.
            return JsonSerializer.SerializeToUtf8Bytes(new {
                type = "application", module = options.Module, environment, repositories = options.Repositories, @params = options.Params, xshell
            }, JsonOptions);
        }

        // methods private
        [GeneratedRegex(@"\{(?:description|basePath|contentSecurityPolicy)\}")]
        private static partial Regex Placeholder();
    }
}
