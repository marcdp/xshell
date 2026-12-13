using System.Reflection;
using System.Runtime.ExceptionServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using DProjects.XShell.Configuration;

namespace DProjects.XShell.Services {

    // Composes the structured XShell configuration published by configured handlers and the application.
    internal sealed class XShellConfigurationContributions {

        // inner classes
        private sealed record Contribution(JsonElement Value, string Source, Dictionary<string, Contribution>? Members);

        // fields
        internal const string Key = "DProjects.XShell.XShellConfigurationContributions";
        private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
        private static readonly string[] FrameworkFields = ["type", "id", "version", "label", "description", "copyright", "icon", "tags", "dependencies",
            "requires", "defaults", "params", "package", "files", "hash", "builtAt", "configUrl", "repositoryId", "modules", "app", "xshell",
            "assetsUrl", "assetsPath", "assetsBasePath"];
        private readonly Dictionary<string, Contribution> mMembers = new(StringComparer.Ordinal);

        // methods
        internal IReadOnlyDictionary<string, JsonElement> Snapshot() {
            // Publish the combined handler fragments without their server-side ownership information.
            return SnapshotMembers(mMembers).AsReadOnly();
        }
        internal void Collect(Type type, Type? optionsType, string mountPath, object[] arguments, string source) {
            // Invoke the public convention once with the same options instance used for activation.
            var field = $"{source}.GetXShellConfiguration";
            Dictionary<string, object?> values;
            try {
                var declared = type.GetMethods(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static |
                    BindingFlags.Instance | BindingFlags.FlattenHierarchy);
                if (declared.Any(method => method.Name == "GetClientConfiguration")) {
                    throw new ServerConfigurationException($"{source}.GetClientConfiguration has been removed. Use GetXShellConfiguration and return a structured configuration fragment.");
                }
                var methods = declared.Where(method => method.Name == "GetXShellConfiguration").ToArray();
                if (methods.Length == 0) return;
                var method = methods[0];
                Type[] expected = optionsType == null ? [typeof(string)] : [typeof(string), optionsType];
                if (methods.Length != 1 || !method.IsPublic || !method.IsStatic || method.IsGenericMethod ||
                    method.ReturnType != typeof(Dictionary<string, object?>) ||
                    !method.GetParameters().Select(parameter => parameter.ParameterType).SequenceEqual(expected)) {
                    throw new ServerConfigurationException($"{field}: Expected one public static method returning Dictionary<string, object?> and taking the mount path and, when applicable, the nested Options type.");
                }
                values = (Dictionary<string, object?>?)method.Invoke(null, [mountPath, .. arguments]) ??
                    throw new ServerConfigurationException($"{field}: Expected a non-null configuration dictionary.");
            } catch (TargetInvocationException exception) when (exception.InnerException is OperationCanceledException cancellation) {
                ExceptionDispatchInfo.Capture(cancellation).Throw();
                throw;
            } catch (Exception exception) when (exception is not (ServerConfigurationException or OperationCanceledException)) {
                throw new ServerConfigurationException($"{field}: Could not collect XShell configuration. Check the contribution method.");
            }

            // Snapshot and validate the entire returned fragment before composing it.
            JsonElement snapshot;
            try {
                snapshot = JsonSerializer.SerializeToElement(values, JsonOptions);
            } catch (Exception exception) when (exception is not OperationCanceledException) {
                throw new ServerConfigurationException($"{field}: The published configuration could not be serialized as JSON.");
            }
            ValidateFragment(snapshot.EnumerateObject().Select(property => KeyValuePair.Create(property.Name, property.Value)), field);
            MergeContributions(mMembers, snapshot, source, field, "");
        }
        internal static JsonObject Compose(IReadOnlyDictionary<string, JsonElement>? authored, IReadOnlyDictionary<string, JsonElement> published) {
            // Apply the application's higher-precedence settings to a private copy of the handler snapshot.
            const string field = "AppMiddleware options.xshell";
            if (authored == null) throw new ServerConfigurationException($"{field}: Expected a JSON object.");
            ValidateFragment(authored, field);
            var baseline = new JsonObject(published.Select(property => KeyValuePair.Create(property.Key, JsonNode.Parse(property.Value.GetRawText()))));
            var settings = new JsonObject(authored.Select(property => KeyValuePair.Create(property.Key, JsonNode.Parse(property.Value.GetRawText()))));
            ProtectIdentityProviders(baseline, settings, field);
            return (JsonObject)MergeValue(baseline, settings)!;
        }

        // methods private
        private static Dictionary<string, JsonElement> SnapshotMembers(Dictionary<string, Contribution> members) {
            // Materialize object nodes and retain the original immutable JSON for atomic values.
            return members.ToDictionary(item => item.Key, item => item.Value.Members is { } nested
                ? JsonSerializer.SerializeToElement(SnapshotMembers(nested)) : item.Value.Value, StringComparer.Ordinal);
        }
        private static void MergeContributions(Dictionary<string, Contribution> target, JsonElement source, string owner, string field, string path) {
            // Merge object siblings while tracking the first owner of each contributed location.
            foreach (var property in source.EnumerateObject()) {
                var location = path.Length == 0 ? property.Name : $"{path}.{property.Name}";
                if (!target.TryGetValue(property.Name, out var existing)) {
                    var members = property.Value.ValueKind == JsonValueKind.Object ? new Dictionary<string, Contribution>(StringComparer.Ordinal) : null;
                    existing = new Contribution(property.Value, owner, members);
                    target.Add(property.Name, existing);
                }
                if (existing.Members != null && property.Value.ValueKind == JsonValueKind.Object) {
                    MergeContributions(existing.Members, property.Value, owner, field, location);
                } else if (existing.Members != null || !JsonElement.DeepEquals(existing.Value, property.Value)) {
                    throw new ServerConfigurationException($"{field}: Conflicting contribution at '{location}' from {existing.Source}.");
                }
            }
        }
        private static JsonNode? MergeValue(JsonNode? target, JsonNode? source) {
            // Merge objects and arrays generically. Scalars and explicit null replace the earlier value.
            if (source is JsonObject sourceObject) {
                var result = target?.DeepClone() as JsonObject ?? new JsonObject();
                foreach (var (name, value) in sourceObject) result[name] = MergeValue(result[name], value);
                return result;
            }
            if (source is JsonArray sourceArray) return MergeArray(target as JsonArray, sourceArray);
            return source?.DeepClone();
        }
        private static JsonArray MergeArray(JsonArray? target, JsonArray source) {
            // Merge objects at their first matching ID and append other entries in declaration order.
            var result = target?.DeepClone() as JsonArray ?? new JsonArray();
            var indexes = new Dictionary<string, int>(StringComparer.Ordinal);
            for (var index = 0; index < result.Count; index++) {
                if (GetId(result[index]) is { } id) indexes.TryAdd(id, index);
            }
            foreach (var item in source) {
                var id = GetId(item);
                if (id != null && indexes.TryGetValue(id, out var index)) result[index] = MergeValue(result[index], item);
                else {
                    if (id != null) indexes.Add(id, result.Count);
                    result.Add(MergeValue(null, item));
                }
            }
            return result;
        }
        private static string? GetId(JsonNode? node) {
            // Only a nonempty string ID on an object participates in array matching.
            return node is JsonObject obj && obj["id"] is JsonValue value && value.TryGetValue<string>(out var id) && id.Length != 0 ? id : null;
        }
        private static void ValidateFragment(IEnumerable<KeyValuePair<string, JsonElement>> fragment, string field) {
            // Reserve generated members and validate JSON keys before reading or publishing nested values.
            foreach (var (key, value) in fragment) {
                if (IsUnsafeKey(key) || !IsSafeValue(value)) throw new ServerConfigurationException($"{field}: Expected JSON values with safe, unique property names.");
                if (FrameworkFields.Contains(key)) throw new ServerConfigurationException($"{field}: '{key}' is framework-owned configuration.");
                switch (key) {
                    case "assets": ProtectMembers(value, field, key, ["url", "path", "basePath", "hash", "size", "integrity"]); break;
                    case "serviceWorker": ProtectMembers(value, field, key, ["mappings"]); break;
                    case "resolver":
                        ProtectMembers(value, field, key, []);
                        if (value.TryGetProperty("esm", out var esm)) ProtectMembers(esm, field, "resolver.esm", ["xshell"]);
                        break;
                }
            }
        }
        private static void ProtectMembers(JsonElement value, string field, string path, string[] owned) {
            // Reject replacement of a generated member or of an object that contains it.
            if (value.ValueKind != JsonValueKind.Object) throw new ServerConfigurationException($"{field}: '{path}' must be an object.");
            foreach (var key in owned) {
                if (value.TryGetProperty(key, out _)) throw new ServerConfigurationException($"{field}: '{path}.{key}' is framework-owned configuration.");
            }
        }
        private static void ProtectIdentityProviders(JsonObject baseline, JsonObject settings, string field) {
            // Allow deployment options on registrations published by handlers while retaining their owners.
            string[] path = ["services", "identities", "options", "providers"];
            JsonNode? existing = baseline;
            foreach (var key in path) existing = (existing as JsonObject)?[key];
            if (existing is not JsonObject providers || providers.Count == 0) return;
            var current = settings;
            foreach (var key in path) {
                if (!current.TryGetPropertyValue(key, out var member)) return;
                current = member as JsonObject ?? throw new ServerConfigurationException($"{field}: Cannot replace objects that contain owned Identity Provider registrations.");
            }
            foreach (var (id, value) in current) {
                if (providers.ContainsKey(id) && (value is not JsonObject provider || provider.Any(property => property.Key != "options"))) {
                    throw new ServerConfigurationException($"{field}: Cannot replace owned Identity Provider registration '{id}'.");
                }
            }
        }
        private static bool IsSafeValue(JsonElement value) {
            // Validate nested objects and arrays before composing or publishing them.
            switch (value.ValueKind) {
                case JsonValueKind.Object:
                    var keys = new HashSet<string>(StringComparer.Ordinal);
                    return value.EnumerateObject().All(property => !IsUnsafeKey(property.Name) && keys.Add(property.Name) && IsSafeValue(property.Value));
                case JsonValueKind.Array:
                    return value.EnumerateArray().All(IsSafeValue);
                default:
                    return value.ValueKind != JsonValueKind.Undefined;
            }
        }
        private static bool IsUnsafeKey(string key) {
            // Block property names that can modify a browser object's prototype.
            return key is "__proto__" or "prototype" or "constructor";
        }
    }
}
