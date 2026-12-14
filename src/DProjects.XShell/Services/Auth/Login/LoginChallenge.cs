using System.Text.Json;

namespace DProjects.XShell.Services.Auth.Login {

    // Describes a client interaction selected by the Login Provider.
    public sealed class LoginChallenge {

        // fields
        public const string Form = "form";

        // ctor
        public LoginChallenge(string type, JsonElement? schema = null, JsonElement? data = null) {
            ArgumentException.ThrowIfNullOrWhiteSpace(type);
            if (schema is { ValueKind: not (JsonValueKind.Object or JsonValueKind.True or JsonValueKind.False) }) {
                throw new ArgumentException("Expected a JSON Schema object or boolean.", nameof(schema));
            }
            if (type == Form && (schema is not { ValueKind: JsonValueKind.Object } form ||
                !form.TryGetProperty("type", out var inputType) || inputType.ValueKind != JsonValueKind.String || !inputType.ValueEquals("object"))) {
                throw new ArgumentException("A form challenge requires a JSON Schema with a root type of 'object'.", nameof(schema));
            }
            if (data is { ValueKind: JsonValueKind.Undefined }) throw new ArgumentException("Expected a JSON value.", nameof(data));

            Type = type;
            Schema = schema?.Clone();
            Data = data?.Clone();
        }

        // props
        public string Type { get; }
        public JsonElement? Schema { get; }
        public JsonElement? Data { get; }
    }
}
