using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;
using System.Text.RegularExpressions;
using DProjects.XShell.Services;

namespace DProjects.XShell.Configuration {

    // Reports configuration errors using messages suitable for startup diagnostics.
    internal sealed class ServerConfigurationException(string message) : Exception(message);

    // Loads private JSONC configuration and resolves explicit environment references during deserialization.
    internal static partial class ServerConfigurationLoader {

        // inner classes
        private sealed partial class EnvironmentStringConverter : JsonConverter<string> {
            public override string Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) {
                // Resolve explicit references once, within strings, after parsing JSON.
                return Reference().Replace(reader.GetString()!, match => {
                    if (!match.Groups["name"].Success) {
                        throw new EnvironmentReferenceException("Use ${env:NAME} for environment variable references.");
                    }
                    var name = match.Groups["name"].Value;
                    return Environment.GetEnvironmentVariable(name) ??
                        throw new EnvironmentReferenceException($"Set environment variable '{name}' before starting XShell.");
                });
            }
            public override void Write(Utf8JsonWriter writer, string value, JsonSerializerOptions options) {
                // Serialize the resolved string without interpreting it as an environment reference.
                writer.WriteStringValue(value);
            }

            [GeneratedRegex(@"\$\{env:(?<name>[A-Za-z_][A-Za-z0-9_]*)\}|\$\{env:")]
            private static partial Regex Reference();
        }

        private sealed class EnvironmentReferenceException(string detail) : JsonException {
            internal string Detail { get; } = detail;
        }

        // fields
        private static readonly JsonSerializerOptions SerializerOptions = new() {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            ReadCommentHandling = JsonCommentHandling.Skip,
            AllowTrailingCommas = true,
            AllowDuplicateProperties = false,
            UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
            RespectNullableAnnotations = true,
            TypeInfoResolver = new DefaultJsonTypeInfoResolver(),
            Converters = { new EnvironmentStringConverter(), new JsonStringEnumConverter(JsonNamingPolicy.CamelCase, allowIntegerValues: false) }
        };

        // methods
        internal static async Task<(ServerConfiguration Configuration, ServerConfigurationContext Context)> LoadAsync(string path, CancellationToken cancellationToken = default) {
            // Load the server configuration through the same validation path used at startup.
            if (string.IsNullOrWhiteSpace(path) || path.StartsWith('-')) {
                throw new ServerConfigurationException("--config requires a filesystem path.");
            }

            // Read only the explicitly selected file and keep its location out of error output.
            string text;
            string resolvedPath;
            try {
                if (PhysicalPaths.HasUriScheme(path)) throw new ArgumentException();
                path = Path.GetFullPath(path);
                resolvedPath = PhysicalPaths.ResolveLinks(new FileInfo(path));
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
                var config = (ServerConfiguration)Deserialize(root, typeof(ServerConfiguration));
                return (config, new ServerConfigurationContext(path, resolvedPath));
            }
        }
        internal static object Deserialize(JsonElement json, Type type, string? field = null, bool includePropertyPath = true) {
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
                throw new ServerConfigurationException($"{GetPropertyPath(exception, field, includePropertyPath)}: {exception.Detail}");
            } catch (JsonException exception) {
                throw new ServerConfigurationException($"Unknown property or invalid value at {GetPropertyPath(exception, field, includePropertyPath)}. Check the property name and value.");
            }
        }

        // methods private
        private static string GetPropertyPath(JsonException exception, string? field, bool includePropertyPath) {
            // Some options use private data, such as identity subjects, as JSON property names.
            if (!includePropertyPath) return field ?? "$";
            var path = exception.Path;
            return field == null ? path ?? "$" : path?.StartsWith('$') == true ? field + path[1..] : field;
        }
    }
}
