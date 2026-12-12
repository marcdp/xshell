using System.Diagnostics.CodeAnalysis;
using System.Text.Json;

namespace DProjects.XShell.Configuration {

    public sealed class ServerConfiguration {

        // inner classes
        public sealed class ServerOptions {

            // props
            public string? Environment { get; init; }
            public string[] TrustedProxies { get; init; } = [];
        }

        public sealed class Middleware {

            // fields
            private static readonly JsonElement EmptyOptions = JsonSerializer.SerializeToElement(new { });

            // props
            public string Path { get; init; } = "";
            public string Handler { get; init; } = "";
            public JsonElement Options { get; init; } = EmptyOptions;
            public string? Authorization { get; init; }
        }

        public sealed class Endpoint {

            // fields
            private static readonly JsonElement EmptyOptions = JsonSerializer.SerializeToElement(new { });

            // props
            public string Path { get; init; } = "";
            public string Handler { get; init; } = "";
            public bool OpenApi { get; init; }
            public JsonElement Options { get; init; } = EmptyOptions;
            public string? Authorization { get; init; }
        }

        public sealed class AuthOptions {

            // props
            [DisallowNull]
            public IdentityStoreOptions? IdentityStore { get; init; }
            public AuthenticationOptions Authentication { get; init; } = new();
            public AuthorizationOptions Authorization { get; init; } = new();
        }

        public sealed class IdentityStoreOptions {

            // props
            public required string Handler { get; init; }
            public required JsonElement Options { get; init; }
        }

        public sealed class AuthenticationOptions {

            // props
            public string? DefaultScheme { get; init; }
            public string? DefaultAuthenticateScheme { get; init; }
            public string? DefaultChallengeScheme { get; init; }
            public string? DefaultForbidScheme { get; init; }
            public Dictionary<string, AuthenticationScheme> Schemes { get; init; } = new();
        }

        public sealed class AuthenticationScheme {

            // props
            public required string Handler { get; init; }
            public required JsonElement Options { get; init; }
        }

        public sealed class AuthorizationOptions {

            // props
            public Dictionary<string, AuthorizationPolicy> Policies { get; init; } = new();
        }

        public sealed class AuthorizationPolicy {

            // props
            public string[] Schemes { get; init; } = [];
            public bool RequireAuthenticatedUser { get; init; } = true;
            public string[] Roles { get; init; } = [];
            public ClaimRequirement[] Claims { get; init; } = [];
        }

        public sealed class ClaimRequirement {

            // props
            public required string Type { get; init; }
            public string[] Values { get; init; } = [];
        }

        public sealed class CorsOptions {

            // props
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
