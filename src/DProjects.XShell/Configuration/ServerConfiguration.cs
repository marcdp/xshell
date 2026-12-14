using System.Diagnostics.CodeAnalysis;
using System.Text.Json;

namespace DProjects.XShell.Configuration {

    // Defines the host, middleware, endpoint, and security settings loaded from private server configuration.
    public sealed class ServerConfiguration {

        // inner classes
        public sealed class ServerOptions {
            public string? Environment { get; init; }
            public string[] TrustedProxies { get; init; } = [];
        }
        public sealed class Middleware {
            private static readonly JsonElement EmptyOptions = JsonSerializer.SerializeToElement(new { });
            public string Path { get; init; } = "";
            public string Handler { get; init; } = "";
            public JsonElement Options { get; init; } = EmptyOptions;
            public string? Authorization { get; init; }
        }
        public sealed class Endpoint {
            private static readonly JsonElement EmptyOptions = JsonSerializer.SerializeToElement(new { });

            public string Path { get; init; } = "";
            public string Handler { get; init; } = "";
            public bool OpenApi { get; init; }
            public JsonElement Options { get; init; } = EmptyOptions;
            public string? Authorization { get; init; }
        }
        public sealed class AuthOptions {
            [DisallowNull]
            public IdentityStoreOptions? IdentityStore { get; init; }
            [DisallowNull]
            public LoginOptions? Login { get; init; }
            public AuthenticationOptions Authentication { get; init; } = new();
            public AuthorizationOptions Authorization { get; init; } = new();
        }
        public sealed class IdentityStoreOptions {
            public required string Handler { get; init; }
            public required JsonElement Options { get; init; }
        }
        public sealed class LoginOptions {
            public Dictionary<string, LoginProvider> Providers { get; init; } = new();
            [DisallowNull]
            public TokenIssuerOptions? TokenIssuer { get; init; }
        }
        public sealed class LoginProvider {
            public required string Label { get; init; }
            public required string Description { get; init; }
            public required string Handler { get; init; }
            public required JsonElement Options { get; init; }
        }
        public sealed class TokenIssuerOptions {
            public required string Handler { get; init; }
            public required JsonElement Options { get; init; }
        }
        public sealed class AuthenticationOptions {
            public string? DefaultScheme { get; init; }
            public string? DefaultAuthenticateScheme { get; init; }
            public string? DefaultChallengeScheme { get; init; }
            public string? DefaultForbidScheme { get; init; }
            public Dictionary<string, AuthenticationScheme> Schemes { get; init; } = new();
        }
        public sealed class AuthenticationScheme {
            public required string Handler { get; init; }
            public required JsonElement Options { get; init; }
        }
        public sealed class AuthorizationOptions {
            public Dictionary<string, AuthorizationPolicy> Policies { get; init; } = new();
        }
        public sealed class AuthorizationPolicy {
            public string[] Schemes { get; init; } = [];
            public bool RequireAuthenticatedUser { get; init; } = true;
            public string[] Roles { get; init; } = [];
            public ClaimRequirement[] Claims { get; init; } = [];
        }
        public sealed class ClaimRequirement {
            public required string Type { get; init; }
            public string[] Values { get; init; } = [];
        }
        public sealed class CorsOptions {
            public required string[] Origins { get; init; }
            public required string[] Methods { get; init; }
            public string[] Headers { get; init; } = [];
        }

        // props
        public ServerOptions Server { get; init; } = new();
        public Middleware[] Middlewares { get; init; } = [];
        public Endpoint[] Endpoints { get; init; } = [];
        public AuthOptions Auth { get; init; } = new();
        public CorsOptions? Cors { get; init; }
    }
}
