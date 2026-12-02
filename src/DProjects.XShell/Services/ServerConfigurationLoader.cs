using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;
using System.Text.RegularExpressions;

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
            TypeInfoResolver = new DefaultJsonTypeInfoResolver(),
            Converters = { new EnvironmentStringConverter(), new JsonStringEnumConverter(JsonNamingPolicy.CamelCase, allowIntegerValues: false) }
        };

        // methods
        internal static async Task<(Extensions.Configuration Configuration, ServerConfigurationContext Context)> LoadAsync(string path, CancellationToken cancellationToken = default) {
            if (string.IsNullOrWhiteSpace(path) || path.StartsWith('-')) {
                throw new ServerConfigurationException("--config requires a filesystem path.");
            }

            // Read only the explicitly selected file and keep its location out of error output.
            string text;
            string resolvedPath;
            try {
                if (NonFilePath(path)) throw new ArgumentException();
                path = Path.GetFullPath(path);
                resolvedPath = EnsurePrivate(path);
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
                return (Normalize(config), new ServerConfigurationContext(path, resolvedPath));
            }
        }

        internal static object Deserialize(JsonElement json, Type type, string? field = null) {
            // Share binding rules and report property locations without including input values.
            try {
                // Combined names can produce invalid values for single-choice enum options.
                if (json.ValueKind == JsonValueKind.Object) {
                    foreach (var property in SerializerOptions.GetTypeInfo(type).Properties) {
                        var propertyType = Nullable.GetUnderlyingType(property.PropertyType) ?? property.PropertyType;
                        if (propertyType.IsEnum && !propertyType.IsDefined(typeof(FlagsAttribute), inherit: false) &&
                            json.TryGetProperty(property.Name, out var value) && value.ValueKind == JsonValueKind.String && value.GetString()!.Contains(',')) {
                            throw new ServerConfigurationException($"{field ?? "$"}.{property.Name}: Expected a single enum name.");
                        }
                    }
                }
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

        private static Extensions.Configuration Normalize(Extensions.Configuration config) {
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

            var result = new Extensions.Configuration {
                App = new Extensions.AppConfig { Module = app.Module, BasePath = app.BasePath, Description = app.Description, Params = app.Params, Sources = sources },
                Server = config.Server, Middlewares = config.Middlewares, Overrides = config.Overrides
            };

            // Check host and client projection properties before registering middleware.
            ValidateMiddlewares(result.Middlewares);
            foreach (var (key, value) in result.Overrides) {
                if (value == null || !IsClientOverridePath(key)) {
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
        internal static bool IsClientOverridePath(string path) =>
            !path.StartsWith("app.", StringComparison.Ordinal) && !path.StartsWith("xshell.", StringComparison.Ordinal) &&
            !path.Split('.').Any(part => part.Length == 0 || IsUnsafeClientKey(part));

        internal static bool IsUnsafeClientKey(string key) => key is "__proto__" or "prototype" or "constructor";

        internal static void ValidateMiddlewares(Extensions.MiddlewareConfig[] middlewares) {
            // Validate declarations while leaving implementation-specific options opaque.
            if (middlewares == null) throw new ServerConfigurationException("middlewares must be an array.");
            for (var index = 0; index < middlewares.Length; index++) {
                var middleware = middlewares[index];
                if (middleware == null) throw new ServerConfigurationException($"middlewares[{index}] must be an object.");
                if (string.IsNullOrWhiteSpace(middleware.Implementation)) {
                    throw new ServerConfigurationException($"middlewares[{index}].implementation is required and must be a nonempty string.");
                }
                if (middleware.Path != "/" && (!Extensions.IsRequestBasePath(middleware.Path, true) ||
                    middleware.Path.Split('/').Skip(1).Any(segment => segment is "" or "." or ".."))) {
                    throw new ServerConfigurationException($"middlewares[{index}].path: Expected a valid HTTP mount path.");
                }
                if (middleware.Options.ValueKind != JsonValueKind.Object) {
                    throw new ServerConfigurationException($"middlewares[{index}].options must be a JSON object.");
                }
            }
        }

        private static string EnsurePrivate(string path) {
            // Reject both paths under a public tree and links that point into one.
            var resolved = ServerConfigurationContext.ResolveLinks(new FileInfo(path));
            foreach (var development in new[] { true, false }) {
                var root = Extensions.GetResourcePath(development);
                var realRoot = ServerConfigurationContext.ResolveLinks(new DirectoryInfo(root));
                if (IsInside(path, root) || IsInside(resolved, realRoot)) {
                    throw new ServerConfigurationException("Place the server configuration outside the public XShell Resources directory.");
                }
            }
            return resolved;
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

    }
}
