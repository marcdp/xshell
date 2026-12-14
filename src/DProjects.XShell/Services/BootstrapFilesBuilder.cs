using System.Net;
using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using DProjects.XShell.Configuration;

namespace DProjects.XShell.Services {

    // Loads bundled startup files and embeds browser-facing settings into the application scripts.
    internal static partial class BootstrapFilesBuilder {

        // inner classes
        internal sealed record ApplicationConfiguration(string Root, string Environment, string[] Repositories, Dictionary<string, string> Params,
            [property: JsonPropertyName("xshell")] JsonObject XShell);

        // fields
        internal const string TemplateResourceDirectory = "xshell/bootstrap/templates";
        internal const string DefaultContentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-src 'self' blob:";
        private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
        private static readonly string[] TemplateFiles = ["/index.html", "/index.js", "/sw.js", "/favicon.svg"];
        private static readonly Uri ValidationBaseUrl = new("https://localhost/");
        private const string BootstrapConfiguration = "/* xshell-application */ \"{}\"";
        private const string WorkerRepositories = "/* xshell-repositories */ []";

        // methods
        internal static string GetTemplatePath(bool development) {
            // Resolve application templates from the installed distribution or its Development source tree.
            return Path.Combine(GetResourcePath(development), TemplateResourceDirectory.Replace('/', Path.DirectorySeparatorChar));
        }
        internal static string GetResourcePath(bool development) {
            // Locate the resource tree beside the assembly or under the source project.
            var assembly = typeof(BootstrapFilesBuilder).Assembly;
            var directory = development
                ? assembly.GetCustomAttributes<AssemblyMetadataAttribute>().FirstOrDefault(attribute => attribute.Key == "ProjectDirectory")?.Value
                : Path.GetDirectoryName(assembly.Location);
            if (string.IsNullOrEmpty(directory)) throw new InvalidOperationException("Unable to determine the DProjects.XShell resource directory.");
            return Path.Combine(directory, "Resources", "DProjects.XShell");
        }
        internal static Dictionary<string, string> Load(string bootstrapPath, bool templatesOnly = false) {
            // Read the packaged template set or the full live hosting directory, excluding links.
            var enumeration = new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint, IgnoreInaccessible = false };
            var paths = templatesOnly ? TemplateFiles : Directory.EnumerateFiles(bootstrapPath, "*", enumeration)
                .Select(file => "/" + Path.GetRelativePath(bootstrapPath, file).Replace(Path.DirectorySeparatorChar, '/'));
            var result = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var path in paths) {
                var file = new FileInfo(Path.Combine(bootstrapPath, path[1..]));
                if (!file.Exists || (file.Attributes & FileAttributes.ReparsePoint) != 0) {
                    throw new InvalidOperationException($"The bundled application Bootstrap requires {path[1..]}.");
                }
                result.Add(path, File.ReadAllText(file.FullName));
            }
            return result;
        }
        internal static string RenderIndex(string template, string description, string contentSecurityPolicy, string publicBasePath, bool hasManifest = false) {
            // Substitute only tokens in the bundled template. Authored values are data even if they contain a token.
            return Placeholder().Replace(template, match => match.Value switch {
                "{description}" => WebUtility.HtmlEncode(description),
                "{contentSecurityPolicy}" => WebUtility.HtmlEncode(contentSecurityPolicy),
                "{basePath}" => WebUtility.HtmlEncode(publicBasePath),
                "<!-- xshell-manifest -->" => hasManifest
                    ? $"<link rel=\"manifest\" href=\"{WebUtility.HtmlEncode(publicBasePath)}/manifest.webmanifest\">" : "",
                _ => match.Value
            });
        }
        internal static ApplicationConfiguration CreateConfiguration(string root, string environment, string[] repositories,
            Dictionary<string, string> parameters, IReadOnlyDictionary<string, JsonElement>? xshell,
            IReadOnlyDictionary<string, JsonElement> contributions, string field, string mount = "") {
            // Validate deployment inputs and snapshot only the browser-facing configuration.
            if (!ModuleReference().IsMatch(root ?? "")) {
                throw new ServerConfigurationException($"{field}.root is required and must be a module reference, for example module:x-demo:0.9.0.");
            }
            if (string.IsNullOrWhiteSpace(environment)) throw new ServerConfigurationException($"{field}.environment must be a nonempty string.");
            if (repositories == null || repositories.Length == 0 || repositories.All(string.IsNullOrWhiteSpace)) {
                throw new ServerConfigurationException($"{field}.repositories must list at least one repository index URL, for example /repository/index.json.");
            }
            if (FindInvalidRepository(repositories, GetRepositoryValidationBase(ValidationBaseUrl, mount)) is int index) {
                throw new ServerConfigurationException($"{field}.repositories[{index}] must resolve to an HTTP(S) URL with a pathname ending in /index.json, " +
                    "without credentials, query strings, fragments, ambiguous path encodings, backslashes or surrounding whitespace.");
            }
            if (parameters == null || parameters.ContainsValue(null!)) throw new ServerConfigurationException($"{field}.params must contain string values.");
            return new(root!, environment, repositories.ToArray(), new(parameters), XShellConfigurationContributions.Compose(xshell, contributions, field + ".xshell"));
        }
        internal static bool HasAmbiguousPathEscape(string path) {
            // Check the raw URL path before System.Uri can unescape it.
            return AmbiguousPathEscape().IsMatch(path);
        }
        internal static Uri GetRepositoryValidationBase(Uri origin, string mount) {
            // Preserve a forbidden escape through System.Uri normalization so validation can detect inherited segments.
            // Relative parent traversal can still remove a segment, and rooted or absolute references ignore the mount.
            return new Uri(origin.GetLeftPart(UriPartial.Authority) + AmbiguousPathEscape().Replace(mount, "%25") + "/");
        }
        internal static int? FindInvalidRepository(string[] repositories, Uri appBaseUrl) {
            // Resolve each authored reference against the supplied application base without replacing it.
            for (var index = 0; index < repositories.Length; index++) {
                if (ResolveRepositoryIndex(repositories[index], appBaseUrl) == null) return index;
            }
            return null;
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
                var url = ResolveRepositoryIndex(reference, appBaseUrl);
                if (url == null) continue;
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
        private static Uri? ResolveRepositoryIndex(string? reference, Uri baseUrl) {
            // Check the authored spelling before URI normalization can erase ambiguous escapes or rewrite the file name.
            if (string.IsNullOrEmpty(reference) || reference != reference.Trim() || reference[0] == '\uFEFF' || reference[^1] == '\uFEFF' ||
                reference.Any(char.IsControl) || reference.IndexOfAny(['\\', '?', '#']) >= 0 || AmbiguousPathEscape().IsMatch(reference) ||
                (reference != "index.json" && !reference.EndsWith("/index.json", StringComparison.Ordinal))) return null;
            var authority = RepositoryAuthority().Match(reference);
            if (authority.Success && (authority.Groups[1].Length == 0 || authority.Groups[1].Value.Any(ch => ch is '@' or '%' || char.IsWhiteSpace(ch) || ch == '\uFEFF'))) {
                return null;
            }

            // Resolve relative references and check the same catalog path syntax required by the worker.
            if (!Uri.TryCreate(baseUrl, reference, out var url) || url.Scheme is not ("http" or "https") || url.UserInfo.Length != 0 ||
                url.Query.Length != 0 || url.Fragment.Length != 0 || !url.AbsolutePath.EndsWith("/index.json", StringComparison.Ordinal) ||
                AmbiguousPathEscape().IsMatch(url.AbsolutePath)) return null;

            // Browsers interpret numeric final host labels as IPv4, while System.Uri can accept them as DNS names.
            try {
                return url.HostNameType != UriHostNameType.IPv4 && NumericHostEnding().IsMatch(url.IdnHost) ? null : url;
            } catch (UriFormatException) {
                return null;
            }
        }
        [GeneratedRegex(@"\{(?:description|basePath|contentSecurityPolicy)\}|<!-- xshell-manifest -->")]
        private static partial Regex Placeholder();
        [GeneratedRegex(@"\Amodule:[a-z][a-z0-9]*(?:-[a-z0-9]+)*:(?:latest|[~^]?(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))\z")]
        private static partial Regex ModuleReference();
        [GeneratedRegex(@"\A(?:[A-Za-z][A-Za-z0-9+.-]*:|(?=//))(?://([^/]*))?")]
        private static partial Regex RepositoryAuthority();
        [GeneratedRegex(@"%(?![0-9a-f]{2})|%(?:0[0-9a-f]|1[0-9a-f]|25|2e|2f|5c|7f)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
        private static partial Regex AmbiguousPathEscape();
        [GeneratedRegex(@"(?:\A|\.)(?:[0-9]+|0[xX][0-9a-fA-F]*)\.?\z")]
        private static partial Regex NumericHostEnding();
    }
}
