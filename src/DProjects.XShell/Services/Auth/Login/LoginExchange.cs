using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace DProjects.XShell.Services.Auth.Login {

    // Carries optional provider input and an opaque continuation reference.
    public sealed class LoginRequest {

        // ctor
        public LoginRequest(JsonElement? data = null, string? transaction = null) {
            Data = LoginJson.CloneObject(data, nameof(data));
            Transaction = transaction;
        }

        // props
        public string? Transaction { get; }
        public JsonElement? Data { get; }
    }

    public enum LoginStatus {
        Challenge,
        Success,
        Failure
    }

    // Describes either the next client interaction or a terminal authentication outcome.
    public sealed class LoginResponse {

        // ctor
        public LoginResponse(LoginStatus status, string? transaction = null, string? message = null,
            LoginChallenge? challenge = null, JsonElement? data = null, LoginResult? result = null) {
            switch (status) {
                case LoginStatus.Challenge:
                    ArgumentNullException.ThrowIfNull(challenge);
                    break;
                case LoginStatus.Success:
                    ArgumentNullException.ThrowIfNull(result);
                    break;
                case LoginStatus.Failure:
                    break;
                default:
                    throw new ArgumentOutOfRangeException(nameof(status));
            }
            if (status != LoginStatus.Challenge && (transaction != null || challenge != null)) {
                throw new ArgumentException("A terminal response cannot include a transaction or challenge.");
            }
            if (status != LoginStatus.Success && result != null) {
                throw new ArgumentException("Only a successful response can include an authentication result.", nameof(result));
            }

            Status = status;
            Transaction = transaction;
            Message = message;
            Challenge = challenge;
            Data = LoginJson.CloneObject(data, nameof(data));
            Result = result;
        }

        // props
        public LoginStatus Status { get; }
        public string? Transaction { get; }
        public string? Message { get; }
        public LoginChallenge? Challenge { get; }
        public JsonElement? Data { get; }
        [JsonIgnore]
        public LoginResult? Result { get; }
    }

    // Carries the authoritative principal supplied by the Login Provider for server-side use.
    public sealed class LoginResult {

        // ctor
        public LoginResult(ClaimsPrincipal principal) {
            ArgumentNullException.ThrowIfNull(principal);
            if (!principal.Identities.Any(identity => identity?.IsAuthenticated == true)) {
                throw new ArgumentException("The principal must contain an authenticated identity.", nameof(principal));
            }
            Principal = principal;
        }

        // props
        public ClaimsPrincipal Principal { get; }
    }

    // Validates provider data shared by both exchange envelopes before taking ownership.
    file static class LoginJson {

        // methods
        internal static JsonElement? CloneObject(JsonElement? value, string parameterName) {
            // Detach the object from the provider's or caller's JSON document.
            if (value is { ValueKind: not JsonValueKind.Object }) throw new ArgumentException("Expected a JSON object.", parameterName);
            return value?.Clone();
        }
    }
}
