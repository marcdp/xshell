using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using DProjects.XShell.Middlewares;

namespace DProjects.XShell.Services {

    // Loads bundled startup files and embeds browser-facing settings into the application scripts.
    internal static partial class BootstrapFilesBuilder {

        // inner classes
        internal sealed record ApplicationConfiguration(string Root, string Environment, string[] Repositories, Dictionary<string, string> Params,
            [property: JsonPropertyName("xshell")] JsonObject XShell);

        // fields
        private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
        private const string BootstrapConfiguration = "/* xshell-application */ \"{}\"";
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
        internal static ApplicationConfiguration CreateConfiguration(AppMiddleware.Options options, string environment, JsonObject xshell) {
            // Snapshot only the browser-facing inputs shared by the generated scripts.
            return new(options.Root, environment, options.Repositories.ToArray(), new(options.Params), xshell);
        }
        internal static string RenderBootstrap(string template, ApplicationConfiguration application) {
            // Embed JSON text as a JavaScript string so property names retain JSON.parse semantics.
            if (!template.Contains(BootstrapConfiguration, StringComparison.Ordinal)) {
                throw new InvalidOperationException("The bundled index.js is missing its application configuration placeholder.");
            }
            return template.Replace(BootstrapConfiguration, JsonSerializer.Serialize(JsonSerializer.Serialize(application, JsonOptions)), StringComparison.Ordinal);
        }
        internal static string RenderWorker(string template, ApplicationConfiguration application) {
            // Embed only the repository locations needed to authorize executable worker sources.
            if (!template.Contains(WorkerRepositories, StringComparison.Ordinal)) {
                throw new InvalidOperationException("The bundled sw.js is missing its repository configuration placeholder.");
            }
            return template.Replace(WorkerRepositories, JsonSerializer.Serialize(application.Repositories), StringComparison.Ordinal);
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
