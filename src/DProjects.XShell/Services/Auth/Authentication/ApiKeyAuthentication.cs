using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.RegularExpressions;
using DProjects.XShell.Configuration;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace DProjects.XShell.Services.Auth.Authentication {

    public sealed class ApiKeyAuthentication : IAuthenticationRegistrar {

        // options
        private sealed class Options {
            public string HeaderName { get; init; } = "X-API-Key";
            public required Dictionary<string, Definition> Credentials { get; init; }

            internal sealed class Definition {
                public required string SecretHash { get; init; }
                public CredentialClaim[] Claims { get; init; } = [];
            }
        }

        // methods
        public void Register(AuthenticationBuilder builder, string scheme, AuthenticationRegistrarOptions options) {
            // Validate credentials and configure the native handler for this scheme.
            var api = options.Bind<Options>();
            ConfiguredCredentials<ApiKeyCredential>.Add(builder.Services, scheme, BindApiKeys(api, options.Path));
            builder.AddScheme<ApiKeyOptions, ApiKeyHandler>(scheme, handler => handler.HeaderName = api.HeaderName);
        }

        // methods (private)
        private static IReadOnlyDictionary<string, ApiKeyCredential> BindApiKeys(Options config, string field) {
            // Compile canonical verifiers and reject ambiguous credential sets at startup.
            if (!ApiKeyHandler.IsHeaderName(config.HeaderName) || config.Credentials is not { Count: > 0 and <= 1024 }) {
                throw new ServerConfigurationException($"{field}: Expected a custom API key header and 1 to 1024 credentials.");
            }
            var result = new Dictionary<string, ApiKeyCredential>(StringComparer.Ordinal);
            var verifiers = new HashSet<string>(StringComparer.Ordinal);
            foreach (var (id, definition) in config.Credentials) {
                if (!AuthRegistration.IsName(id) || definition == null || !Credentials.TryDecode(definition.SecretHash, 32, 32, out var hash) ||
                    !verifiers.Add(definition.SecretHash)) {
                    throw new ServerConfigurationException($"{field}.credentials: Expected named credentials with distinct Base64 SHA-256 verifiers.");
                }
                result.Add(id, new ApiKeyCredential(hash, Credentials.BindClaims(definition.Claims, $"{field}.credentials.claims")));
            }
            return result;
        }
    }

    internal sealed class ApiKeyOptions : AuthenticationSchemeOptions {
        public string HeaderName { get; set; } = "X-API-Key";
    }

    internal sealed record ApiKeyCredential(byte[] SecretHash, Claim[] Claims);

    internal sealed partial class ApiKeyHandler(IOptionsMonitor<ApiKeyOptions> options, ILoggerFactory logger, UrlEncoder encoder,
        ICredentialSource<ApiKeyCredential> credentials) : AuthenticationHandler<ApiKeyOptions>(options, logger, encoder) {

        internal static bool IsHeaderName(string? name) => name is { Length: <= 128 } && ApiKeyHeaderName().IsMatch(name) &&
            !ReservedHeaderName().IsMatch(name);

        protected override async Task<AuthenticateResult> HandleAuthenticateAsync() {
            // Use the Vault wire format, with one unambiguous opaque value.
            if (!Request.Headers.TryGetValue(Options.HeaderName, out var values)) return AuthenticateResult.NoResult();
            if (!Request.IsHttps || values.Count != 1 || values[0] is not { Length: > 0 and <= 4096 } key || key[0] == ' ' || key[^1] == ' ' || key.Any(character => character is < ' ' or > '~' or ',')) {
                return AuthenticateResult.Fail("Invalid API key.");
            }

            // Compare against every verifier since the transport does not carry a credential ID.
            var registered = await credentials.GetAsync(Scheme.Name, Context.RequestAborted);
            var keyBytes = Encoding.ASCII.GetBytes(key);
            var hash = SHA256.HashData(keyBytes);
            CryptographicOperations.ZeroMemory(keyBytes);
            ApiKeyCredential? match = null;
            var matches = 0;
            foreach (var credential in registered.Values) {
                if (!CryptographicOperations.FixedTimeEquals(hash, credential.SecretHash)) continue;
                match = credential;
                matches++;
            }
            CryptographicOperations.ZeroMemory(hash);
            return matches == 1
                ? AuthenticateResult.Success(new AuthenticationTicket(Credentials.CreatePrincipal(Scheme.Name, match!.Claims), Scheme.Name))
                : AuthenticateResult.Fail("Invalid API key.");
        }

        [GeneratedRegex(@"\AX-[A-Z0-9]+(?:-[A-Z0-9]+)*\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
        private static partial Regex ApiKeyHeaderName();

        [GeneratedRegex(@"\Ax-(?:(?:http|method|forwarded|original|rewrite|real-ip|remote|host|url|route|routing|proxy|envoy|accel)(?:-|$)|request(?:ed-with|-uri|-url|-host|-method)|auth(?:entication|orization)(?:-|$)|(?:cookie|signature|csrf|xsrf|cors|browser|client-data|sendfile)(?:-|$))", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
        private static partial Regex ReservedHeaderName();
    }
}
