using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using DProjects.Fs.Http;
using DProjects.Utils;

namespace DProjects.XShell.Services {

    internal sealed class ServerConfigurationException(string message) : Exception(message);

    internal static partial class ServerConfigurationLoader {

        // vars
        private static readonly JsonSerializerOptions SerializerOptions = new() {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            ReadCommentHandling = JsonCommentHandling.Skip,
            AllowTrailingCommas = true,
            UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
            RespectNullableAnnotations = true,
            Converters = { new EnvironmentStringConverter(), new ShareModeConverter() }
        };

        // methods
        internal static async Task<Extensions.Configuration> LoadAsync(string path, CancellationToken cancellationToken = default) {
            if (string.IsNullOrWhiteSpace(path) || path.StartsWith('-')) {
                throw new ServerConfigurationException("--config requires a filesystem path.");
            }

            // Read only the explicitly selected file and keep its location out of error output.
            string text;
            try {
                if (NonFilePath(path)) throw new ArgumentException();
                path = Path.GetFullPath(path);
                EnsurePrivate(path);
                text = await File.ReadAllTextAsync(path, cancellationToken);
            } catch (Exception exception) when (exception is FileNotFoundException or DirectoryNotFoundException) {
                throw new ServerConfigurationException("The file specified by --config does not exist.");
            } catch (Exception exception) when (exception is ArgumentException or NotSupportedException or PathTooLongException) {
                throw new ServerConfigurationException("--config must specify a valid filesystem path.");
            } catch (Exception exception) when (exception is IOException or UnauthorizedAccessException) {
                throw new ServerConfigurationException("Could not read the file specified by --config. Check that it is a readable file.");
            }

            // Parse JSONC before applying defaults so explicitly supplied values can be validated.
            JsonDocument document;
            try {
                document = JsonDocument.Parse(text, new JsonDocumentOptions {
                    CommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true, AllowDuplicateProperties = false
                });
            } catch (JsonException exception) {
                var location = exception.LineNumber is long line ? $" at line {line + 1}, byte {exception.BytePositionInLine + 1}" : "";
                throw new ServerConfigurationException($"Invalid JSONC or duplicate property{location}.");
            }
            using (document) {
                var root = document.RootElement;
                if (root.ValueKind != JsonValueKind.Object) throw new ServerConfigurationException("The configuration must be a JSON object.");
                if (!root.TryGetProperty("app", out var app) || app.ValueKind != JsonValueKind.Object) {
                    throw new ServerConfigurationException("app is required and must be an object containing module.");
                }

                var config = (Extensions.Configuration)Deserialize(root, typeof(Extensions.Configuration));
                return Normalize(config, root, Path.GetDirectoryName(path)!);
            }
        }

        internal static object Deserialize(JsonElement json, Type type, string? field = null) {
            // Share binding rules and report property locations without including input values.
            try {
                return json.Deserialize(type, SerializerOptions)!;
            } catch (EnvironmentReferenceException exception) {
                throw new ServerConfigurationException($"{GetPropertyPath(exception, field)}: {exception.Detail}");
            } catch (JsonException exception) {
                throw new ServerConfigurationException($"Unknown property or invalid value at {GetPropertyPath(exception, field)}. Check the property name and value.");
            }
        }

        // methods (private)
        private static string GetPropertyPath(JsonException exception, string? field) {
            var path = exception.Path;
            return field == null ? path ?? "$" : path?.StartsWith('$') == true ? field + path[1..] : field;
        }

        private static Extensions.Configuration Normalize(Extensions.Configuration config, JsonElement root, string directory) {
            // Match the root reference and source URL conventions used by browser bootstrap.
            var app = config.App;
            if (!ModuleReference().IsMatch(app.Module)) {
                throw new ServerConfigurationException("app.module is required and must be a module reference, for example module:x-demo:0.9.0.");
            }
            if (!Extensions.IsRequestBasePath(app.BasePath, true)) {
                throw new ServerConfigurationException("app.basePath must be empty or a rooted HTTP path without a trailing slash.");
            }
            if (app.Params.ContainsValue(null!)) throw new ServerConfigurationException("app.params values must be strings.");
            if (app.Sources.Any(source => source == null)) throw new ServerConfigurationException("app.sources entries must be repository index URLs.");
            var sources = app.Sources.All(string.IsNullOrWhiteSpace) ? [app.BasePath + "/_resources/" + Extensions.ResourceName + "/index.json"] : app.Sources;
            for (var index = 0; index < sources.Length; index++) {
                var source = sources[index];
                if (!source.EndsWith("index.json", StringComparison.Ordinal) || !Uri.TryCreate(new Uri("http://localhost/"), source, out var url) ||
                    url.Scheme is not ("http" or "https") || url.UserInfo.Length > 0) {
                    throw new ServerConfigurationException($"app.sources[{index}] must be an HTTP repository index URL ending in index.json, without credentials.");
                }
            }

            // Derive omitted Temp and share defaults from the selected root module and application base.
            root.TryGetProperty("temp", out var temp);
            root.TryGetProperty("shares", out var shares);
            var tempPath = HasProperty(temp, "path") ? ResolveTempPath(config.Temp.Path, directory) :
                Path.Combine(Path.GetTempPath(), app.Module.Replace(':', '-').Replace('*', '-'), "temp");
            var result = new Extensions.Configuration {
                App = new Extensions.AppConfig { Module = app.Module, BasePath = app.BasePath, Description = app.Description, Params = app.Params, Sources = sources },
                Temp = new Extensions.TempConfig {
                    Path = tempPath,
                    BasePath = HasProperty(temp, "basePath") ? config.Temp.BasePath : app.BasePath + "/temp",
                    ExpirationTime = config.Temp.ExpirationTime,
                    FileSizeLimit = config.Temp.FileSizeLimit
                },
                Shares = new Extensions.SharesConfig {
                    BasePath = HasProperty(shares, "basePath") ? config.Shares.BasePath : app.BasePath + "/shares", Shares = config.Shares.Shares
                },
                Server = config.Server, Middlewares = config.Middlewares, Overrides = config.Overrides
            };

            // Check host and client projection properties before registering middleware.
            ValidateShares(result.Shares);
            ValidateMiddlewares(result.Middlewares);
            foreach (var (key, value) in result.Overrides) {
                if (value == null || key.StartsWith("app.", StringComparison.Ordinal) || key.StartsWith("xshell.", StringComparison.Ordinal) ||
                    key.Split('.').Any(part => part.Length == 0 || part is "__proto__" or "prototype" or "constructor")) {
                    throw new ServerConfigurationException("overrides requires dotted paths relative to config.xshell with string values. Host app.* metadata is reserved.");
                }
            }
            try {
                Extensions.ValidateConfiguration(result);
            } catch (ArgumentException exception) {
                // The shared host validation uses fixed messages after the override paths have been checked.
                throw new ServerConfigurationException(exception.Message);
            }
            return result;
        }
        private static bool HasProperty(JsonElement section, string name) =>
            section.ValueKind == JsonValueKind.Object && section.TryGetProperty(name, out _);

        internal static void ValidateMiddlewares(Extensions.MiddlewareConfig[] middlewares) {
            // Validate declarations while leaving implementation-specific options opaque.
            if (middlewares == null) throw new ServerConfigurationException("middlewares must be an array.");
            for (var index = 0; index < middlewares.Length; index++) {
                var middleware = middlewares[index];
                if (middleware == null) throw new ServerConfigurationException($"middlewares[{index}] must be an object.");
                if (string.IsNullOrWhiteSpace(middleware.Implementation)) {
                    throw new ServerConfigurationException($"middlewares[{index}].implementation is required and must be a nonempty string.");
                }
                if (middleware.Options.ValueKind != JsonValueKind.Object) {
                    throw new ServerConfigurationException($"middlewares[{index}].options must be a JSON object.");
                }
            }
        }

        private static string ResolveTempPath(string path, string directory) {
            // Only Temp storage uses a native path. Share URLs and virtual paths are passed to their providers as authored.
            try {
                if (string.IsNullOrWhiteSpace(path) || NonFilePath(path) || path.Contains("://", StringComparison.Ordinal)) {
                    throw new ArgumentException();
                }
                var absolute = Path.GetFullPath(path, directory);
                if (absolute[Path.GetPathRoot(absolute)!.Length..].Split(Path.DirectorySeparatorChar)
                    .Any(part => part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)) throw new ArgumentException();
                return absolute;
            } catch (Exception exception) when (exception is ArgumentException or NotSupportedException or PathTooLongException) {
                throw new ServerConfigurationException("temp.path must be a valid physical filesystem path.");
            }
        }
        private static void ValidateShares(Extensions.SharesConfig config) {
            if (!Extensions.IsRequestBasePath(config.BasePath, false)) {
                throw new ServerConfigurationException("shares.basePath must be a rooted HTTP path without a trailing slash.");
            }
            for (var index = 0; index < config.Shares.Length; index++) {
                var share = config.Shares[index];
                var field = $"shares.shares[{index}]";
                if (share == null || string.IsNullOrWhiteSpace(share.FilesystemUrl)) {
                    throw new ServerConfigurationException($"{field}.filesystemUrl is required.");
                }
                if (share.UrlPath != "/" && !Extensions.IsRequestBasePath(share.UrlPath, true, true)) {
                    throw new ServerConfigurationException($"{field}.urlPath must be empty or a rooted HTTP path.");
                }
                ValidateVirtualPath(share.UrlPath == "" ? "/" : share.UrlPath, field + ".urlPath");
                ValidateVirtualPath(share.FilesystemPath, field + ".filesystemPath");
            }
        }
        private static void ValidateVirtualPath(string path, string field) {
            try {
                PathUtils.NormalizeStrict(path);
            } catch (ArgumentException) {
                throw new ServerConfigurationException($"{field} must be a rooted path without empty, '.' or '..' segments.");
            }
        }
        private static void EnsurePrivate(string path) {
            // Reject both paths under a public tree and links that point into one.
            var resolved = ResolveLinks(new FileInfo(path));
            foreach (var development in new[] { true, false }) {
                var root = Extensions.GetResourcePath(development);
                var realRoot = ResolveLinks(new DirectoryInfo(root));
                if (IsInside(path, root) || IsInside(resolved, realRoot)) {
                    throw new ServerConfigurationException("Place the server configuration outside the public XShell Resources directory.");
                }
            }
        }
        private static string ResolveLinks(FileSystemInfo item) {
            var parent = item is DirectoryInfo directory ? directory.Parent : ((FileInfo)item).Directory;
            if (parent == null) return item.FullName;
            if (item.Exists && item.LinkTarget != null && item.ResolveLinkTarget(true) is FileSystemInfo target) return ResolveLinks(target);
            return Path.Combine(ResolveLinks(parent), item.Name);
        }
        private static bool IsInside(string path, string root) {
            var comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
            return path.StartsWith(Path.TrimEndingDirectorySeparator(root) + Path.DirectorySeparatorChar, comparison);
        }

        [GeneratedRegex(@"\Amodule:[a-z][a-z0-9]*(?:-[a-z0-9]+)*:(?:latest|[~^]?(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))\z")]
        private static partial Regex ModuleReference();

        [GeneratedRegex(@"\A[a-zA-Z][a-zA-Z0-9+.-]*:")]
        private static partial Regex Scheme();

        private static bool NonFilePath(string path) => Scheme().IsMatch(path) && !(OperatingSystem.IsWindows() && path.Length > 2 &&
            path[1] == ':' && (path[2] == '/' || path[2] == '\\'));

        private sealed partial class EnvironmentStringConverter : JsonConverter<string> {

            // Resolve explicit references once, within strings, after parsing JSON.
            public override string Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) =>
                Reference().Replace(reader.GetString()!, match => {
                    if (!match.Groups["name"].Success) {
                        throw new EnvironmentReferenceException("Use ${env:NAME} for environment variable references.");
                    }
                    var name = match.Groups["name"].Value;
                    return Environment.GetEnvironmentVariable(name) ??
                        throw new EnvironmentReferenceException($"Set environment variable '{name}' before starting XShell.");
                });

            public override void Write(Utf8JsonWriter writer, string value, JsonSerializerOptions options) => writer.WriteStringValue(value);

            [GeneratedRegex(@"\$\{env:(?<name>[A-Za-z_][A-Za-z0-9_]*)\}|\$\{env:")]
            private static partial Regex Reference();
        }

        private sealed class EnvironmentReferenceException(string detail) : JsonException {
            internal string Detail { get; } = detail;
        }

        private sealed class ShareModeConverter : JsonConverter<FilesystemHttpMiddleware.Modes> {
            public override FilesystemHttpMiddleware.Modes Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) {
                // Accept the three schema names as single, case-sensitive values.
                if (reader.TokenType != JsonTokenType.String) throw new JsonException();
                return reader.GetString() switch {
                    "readOnly" => FilesystemHttpMiddleware.Modes.ReadOnly,
                    "readWrite" => FilesystemHttpMiddleware.Modes.ReadWrite,
                    "writeOnly" => FilesystemHttpMiddleware.Modes.WriteOnly,
                    _ => throw new JsonException()
                };
            }
            public override void Write(Utf8JsonWriter writer, FilesystemHttpMiddleware.Modes value, JsonSerializerOptions options) =>
                writer.WriteStringValue(JsonNamingPolicy.CamelCase.ConvertName(value.ToString()));
        }
    }
}
