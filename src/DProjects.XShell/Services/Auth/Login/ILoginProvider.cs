using System.Text.Json;

namespace DProjects.XShell.Services.Auth.Login {

    // Processes exchanges for an interactive authentication workflow.
    public interface ILoginProvider {
        ValueTask<LoginResponse> RequestAsync(LoginRequest request, CancellationToken cancellationToken = default);
    }

    // Carries optional provider-specific request data for a programmatic exchange.
    public sealed class LoginRequest(JsonElement? data = null) {

        // props
        public JsonElement? Data { get; } = data;
    }

    // Carries optional provider-specific response data for a programmatic exchange.
    public sealed class LoginResponse(JsonElement? data = null) {

        // props
        public JsonElement? Data { get; } = data;
    }
}
