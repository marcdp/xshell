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
        private const string WorkerRepositories = "/* xshell-repositories */ []";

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
                type = "application", root = options.Root, environment, repositories = options.Repositories, @params = options.Params, xshell
            }, JsonOptions);
        }
        internal static string RenderWorker(string template, string[] repositories) {
            // Embed the same repository inputs as the application index, including relative references.
            if (!template.Contains(WorkerRepositories, StringComparison.Ordinal)) {
                throw new InvalidOperationException("The bundled sw.js is missing its repository configuration placeholder.");
            }
            return template.Replace(WorkerRepositories, JsonSerializer.Serialize(repositories), StringComparison.Ordinal);
        }
        internal static string WorkerContentSecurityPolicy(string[] repositories, Uri appBaseUrl) {
            // Restrict script imports to configured origins. Physical assets retain their independent repository URLs.
            var origins = new HashSet<string>(StringComparer.Ordinal);
            foreach (var reference in repositories) {
                if (!Uri.TryCreate(appBaseUrl, reference, out var url) || url.Scheme is not ("http" or "https") || url.UserInfo.Length != 0) continue;
                if (url.Scheme == appBaseUrl.Scheme && url.IdnHost == appBaseUrl.IdnHost && url.Port == appBaseUrl.Port) {
                    origins.Add("'self'");
                    continue;
                }
                if (url.HostNameType is not (UriHostNameType.Dns or UriHostNameType.IPv4 or UriHostNameType.IPv6)) continue;
                var host = url.HostNameType == UriHostNameType.IPv6 ? url.Host : url.IdnHost;
                origins.Add(url.Scheme + "://" + host + (url.IsDefaultPort ? "" : ":" + url.Port));
            }
            var scriptSources = origins.Count == 0 ? "'none'" : string.Join(" ", origins);
            return $"default-src 'none'; script-src {scriptSources}; connect-src https: http:";
        }

        // methods private
        [GeneratedRegex(@"\{(?:description|basePath|contentSecurityPolicy)\}")]
        private static partial Regex Placeholder();
    }
}
