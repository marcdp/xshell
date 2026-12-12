using System.Reflection;
using System.Runtime.ExceptionServices;
using System.Text.Json;
using DProjects.XShell.Configuration;

namespace DProjects.XShell.Services {

    using Contributions = Dictionary<string, (JsonElement Value, string Source)>;

    // Collects client settings from configured handlers and composes their contributions with application overrides.
    internal static class ClientConfiguration {

        // fields
        internal const string Key = "DProjects.XShell.ClientConfiguration";
        private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };

        // methods
        internal static IReadOnlyDictionary<string, JsonElement> Snapshot(Contributions contributions) {
            // Publish the contributed values as a read-only configuration snapshot.
            return contributions.ToDictionary(item => item.Key, item => item.Value.Value, StringComparer.Ordinal).AsReadOnly();
        }
        internal static void Collect(Type type, Type? optionsType, string mountPath, object[] arguments, string source, Contributions contributions) {
            // Invoke the public convention once with the same options instance used for activation.
            var field = $"{source}.GetClientConfiguration";
            Dictionary<string, object?> values;
            try {
                var methods = type.GetMethods(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static |
                    BindingFlags.Instance | BindingFlags.FlattenHierarchy).Where(method => method.Name == "GetClientConfiguration").ToArray();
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
                throw new ServerConfigurationException($"{field}: Could not collect client configuration. Check the contribution method.");
            }

            // Snapshot only explicitly returned data and compose it before considering application overrides.
            foreach (var (path, value) in values) {
                if (!IsValidPath(path)) {
                    throw new ServerConfigurationException($"{field}: Expected a safe dotted path relative to config.xshell. Host metadata is reserved.");
                }
                JsonElement snapshot;
                try {
                    snapshot = JsonSerializer.SerializeToElement(value, JsonOptions);
                } catch (Exception exception) when (exception is not OperationCanceledException) {
                    throw new ServerConfigurationException($"{field}: Value at '{path}' could not be serialized as JSON.");
                }
                if (!IsValidValue(snapshot)) {
                    throw new ServerConfigurationException($"{field}: Value at '{path}' contains a forbidden object property.");
                }
                if (contributions.TryGetValue(path, out var existing)) {
                    if (JsonElement.DeepEquals(existing.Value, snapshot)) continue;
                    throw new ServerConfigurationException($"{field}: Conflicting contribution at '{path}' from {existing.Source}.");
                }
                foreach (var (otherPath, other) in contributions) {
                    if (PathsOverlap(path, otherPath)) {
                        throw new ServerConfigurationException($"{field}: Contribution at '{path}' overlaps '{otherPath}' from {other.Source}.");
                    }
                }
                contributions.Add(path, (snapshot, source));
            }
        }
        internal static IReadOnlyDictionary<string, JsonElement> Merge(Dictionary<string, JsonElement> client, IReadOnlyDictionary<string, JsonElement> contributions) {
            // Exact app settings override contributions. Parent and child paths would depend on application order.
            var result = new Dictionary<string, JsonElement>(contributions, StringComparer.Ordinal);
            foreach (var (path, value) in client) {
                if (!IsValidPath(path) || !IsValidValue(value)) {
                    throw new ServerConfigurationException("AppMiddleware options.client: Expected safe dotted paths and JSON values. Host app metadata is reserved.");
                }
                if (result.Keys.Any(other => PathsOverlap(path, other))) {
                    throw new ServerConfigurationException("AppMiddleware options.client: A client setting overlaps a parent or child path.");
                }
                result[path] = value.Clone();
            }
            return result.AsReadOnly();
        }

        // methods private
        private static bool IsValidPath(string path) {
            // Protect reserved metadata and reject unsafe segments in a contributed path.
            return path is not ("app" or "xshell") &&
            !path.StartsWith("app.", StringComparison.Ordinal) && !path.StartsWith("xshell.", StringComparison.Ordinal) &&
            !path.Split('.').Any(part => part.Length == 0 || IsUnsafeKey(part));
        }
        private static bool PathsOverlap(string first, string second) {
            // Detect when one path addresses the same location as another or one of its descendants.
            return first.StartsWith(second + ".", StringComparison.Ordinal) || second.StartsWith(first + ".", StringComparison.Ordinal);
        }
        private static bool IsValidValue(JsonElement value) {
            // Check nested values for keys that cannot safely enter client configuration.
            return value.ValueKind switch {
                JsonValueKind.Object => value.EnumerateObject().All(property =>
                    !IsUnsafeKey(property.Name) && IsValidValue(property.Value)),
                JsonValueKind.Array => value.EnumerateArray().All(IsValidValue),
                JsonValueKind.Undefined => false,
                _ => true
            };
        }
        private static bool IsUnsafeKey(string key) {
            // Reject property names that are unsafe to merge into client configuration.
            return key is "__proto__" or "prototype" or "constructor";
        }
    }
}
