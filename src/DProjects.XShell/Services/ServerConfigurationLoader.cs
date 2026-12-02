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
                resolvedPath = ServerConfigurationContext.ResolveLinks(new FileInfo(path));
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
                var config = (Extensions.Configuration)Deserialize(root, typeof(Extensions.Configuration));
                ValidateMiddlewares(config.Middlewares);
                return (config, new ServerConfigurationContext(path, resolvedPath));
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

        internal static bool IsClientOverridePath(string path) =>
            !path.StartsWith("app.", StringComparison.Ordinal) && !path.StartsWith("xshell.", StringComparison.Ordinal) &&
            !path.Split('.').Any(part => part.Length == 0 || IsUnsafeClientKey(part));

        internal static bool IsUnsafeClientKey(string key) => key is "__proto__" or "prototype" or "constructor";

        internal static void ValidateMiddlewares(Extensions.MiddlewareConfig[] middlewares) {
            // Validate declarations while leaving handler-specific options opaque.
            if (middlewares == null) throw new ServerConfigurationException("middlewares must be an array.");
            for (var index = 0; index < middlewares.Length; index++) {
                var middleware = middlewares[index];
                if (middleware == null) throw new ServerConfigurationException($"middlewares[{index}] must be an object.");
                if (string.IsNullOrWhiteSpace(middleware.Handler)) {
                    throw new ServerConfigurationException($"middlewares[{index}].handler is required and must be a nonempty string.");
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
