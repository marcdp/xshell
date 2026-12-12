using System.Diagnostics.CodeAnalysis;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.RegularExpressions;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.IdentityStore;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace DProjects.XShell.Services.Auth.Authentication {

    public sealed class ApiKeyAuthentication : IAuthenticationRegistrar {

        /// <summary>Configuration value and DI service key for the identity store API key source.</summary>
        public const string IdentityStoreCredentialSource = "identityStore";
        internal const int CredentialLimit = 1024;

        // options
        private sealed class Options {
            public string HeaderName { get; init; } = "X-API-Key";
            [DisallowNull]
            public string? CredentialSource { get; init; }
            [DisallowNull]
            public Dictionary<string, Definition>? Credentials { get; init; }

            internal sealed class Definition {
                public required string SecretHash { get; init; }
                public CredentialClaim[] Claims { get; init; } = [];
            }
        }

        // methods
        public void Register(AuthenticationBuilder builder, string scheme, AuthenticationRegistrarOptions options) {
            // Validate credentials and configure the native handler for this scheme.
            var api = options.Bind<Options>();
            if (!ApiKeyHandler.IsHeaderName(api.HeaderName)) throw new ServerConfigurationException($"{options.Path}.headerName: Expected a custom API key header.");
            var useIdentityStore = api.CredentialSource == IdentityStoreCredentialSource;
            if ((!useIdentityStore && api.CredentialSource != null) || useIdentityStore == (api.Credentials != null)) {
                throw new ServerConfigurationException($"{options.Path}: Specify either inline credentials or credentialSource 'identityStore'.");
            }
            if (api.Credentials is { } inline) {
                ConfiguredCredentials<ApiKeyCredential>.Add(builder.Services, scheme, BindApiKeys(inline, options.Path));
            } else {
                var field = $"{options.Path}.credentialSource";
                builder.Services.AddSingleton(new AuthRegistration.StartupValidation(services => {
                    AuthRegistration.ValidateIdentityStore(services, field);
                    AuthRegistration.RequireService<ICredentialSource<ApiKeyCredential>>(services, field, IdentityStoreCredentialSource);
                }));
            }
            builder.AddScheme<ApiKeyOptions, ApiKeyHandler>(scheme, handler => {
                handler.HeaderName = api.HeaderName;
                handler.UseIdentityStore = useIdentityStore;
            });
        }

        // methods (private)
        private static IReadOnlyDictionary<string, ApiKeyCredential> BindApiKeys(Dictionary<string, Options.Definition> definitions, string field) {
            // Compile canonical verifiers and reject ambiguous credential sets at startup.
            if (definitions.Count is 0 or > CredentialLimit) {
                throw new ServerConfigurationException($"{field}.credentials: Expected 1 to {CredentialLimit} credentials.");
            }
            var result = new Dictionary<string, ApiKeyCredential>(StringComparer.Ordinal);
            var verifiers = new HashSet<string>(StringComparer.Ordinal);
            foreach (var (id, definition) in definitions) {
                if (!AuthRegistration.IsName(id) || definition == null || !ApiKeyCredential.TryDecodeVerifier(definition.SecretHash, out var hash) ||
                    !verifiers.Add(definition.SecretHash)) {
                    throw new ServerConfigurationException($"{field}.credentials: Expected named credentials with distinct Base64 SHA-256 verifiers.");
                }
                result.Add(id, new ApiKeyCredential(null, hash, Credentials.BindClaims(definition.Claims, $"{field}.credentials.claims")));
            }
            return result;
        }
    }

    internal sealed class ApiKeyOptions : AuthenticationSchemeOptions {
        public string HeaderName { get; set; } = "X-API-Key";
        public bool UseIdentityStore { get; set; }
    }

    /// <summary>An API key verifier associated with a local identity subject.</summary>
    public sealed class ApiKeyCredential {

        private readonly byte[] mSecretHash;
        public string? Subject { get; }
        internal Claim[]? InlineClaims { get; }

        public ApiKeyCredential(string subject, string secretHash) {
            // Validate and take ownership of the decoded verifier for trusted credential sources.
            if (!IdentityRecord.IsIdentifier(subject)) throw new ArgumentException("Expected a valid subject.", nameof(subject));
            if (!TryDecodeVerifier(secretHash, out mSecretHash)) {
                throw new ArgumentException("Expected a canonical Base64 SHA-256 verifier.", nameof(secretHash));
            }
            Subject = subject;
        }

        internal ApiKeyCredential(string? subject, byte[] secretHash, Claim[]? inlineClaims = null) {
            Subject = subject;
            mSecretHash = secretHash;
            InlineClaims = inlineClaims;
        }

        internal bool Matches(ReadOnlySpan<byte> hash) => CryptographicOperations.FixedTimeEquals(hash, mSecretHash);

        internal static bool TryDecodeVerifier(string? value, out byte[] hash) => Credentials.TryDecode(value, 32, 32, out hash);
    }

    internal sealed partial class ApiKeyHandler(IOptionsMonitor<ApiKeyOptions> options, ILoggerFactory logger, UrlEncoder encoder)
        : AuthenticationHandler<ApiKeyOptions>(options, logger, encoder) {

        internal static bool IsHeaderName(string? name) => name is { Length: <= 128 } && ApiKeyHeaderName().IsMatch(name) &&
            !ReservedHeaderName().IsMatch(name);

        protected override async Task<AuthenticateResult> HandleAuthenticateAsync() {
            // Use the Vault wire format, with one unambiguous opaque value.
            if (!Request.Headers.TryGetValue(Options.HeaderName, out var values)) return AuthenticateResult.NoResult();
            if (!Request.IsHttps || values.Count != 1 || values[0] is not { Length: > 0 and <= 4096 } key || key[0] == ' ' || key[^1] == ' ' || key.Any(character => character is < ' ' or > '~' or ',')) {
                return AuthenticateResult.Fail("Invalid API key.");
            }

            // Resolve just the selected source within the request scope, including scoped custom stores.
            var services = Context.RequestServices;
            var cancellation = Context.RequestAborted;
            try {
                var source = Options.UseIdentityStore
                    ? services.GetRequiredKeyedService<ICredentialSource<ApiKeyCredential>>(ApiKeyAuthentication.IdentityStoreCredentialSource)
                    : services.GetRequiredService<ICredentialSource<ApiKeyCredential>>();
                var registered = await source.GetAsync(Scheme.Name, cancellation);
                cancellation.ThrowIfCancellationRequested();
                var match = MatchKey(key, registered);
                if (match != null) {
                    var principal = Options.UseIdentityStore ? await ResolveIdentityAsync(services, match, cancellation) :
                        match.InlineClaims is { } claims ? Credentials.CreatePrincipal(Scheme.Name, claims) : null;
                    if (principal != null) return AuthenticateResult.Success(new AuthenticationTicket(principal, Scheme.Name));
                }
            } catch (Exception) when (Options.UseIdentityStore) {
                // Custom sources can fail during retrieval. Keep implementation details out of authentication diagnostics.
                cancellation.ThrowIfCancellationRequested();
            }
            return AuthenticateResult.Fail("Invalid API key.");
        }

        private static ApiKeyCredential? MatchKey(string key, IReadOnlyDictionary<string, ApiKeyCredential> registered) {
            // Compare against the entire bounded inventory since the transport does not carry a credential ID.
            if (registered.Count is 0 or > ApiKeyAuthentication.CredentialLimit) return null;
            var keyBytes = Encoding.ASCII.GetBytes(key);
            Span<byte> hash = stackalloc byte[32];
            SHA256.HashData(keyBytes, hash);
            CryptographicOperations.ZeroMemory(keyBytes);
            try {
                ApiKeyCredential? match = null;
                var matches = 0;
                foreach (var credential in registered.Values) {
                    if (!credential.Matches(hash)) continue;
                    match = credential;
                    matches++;
                }
                return matches == 1 ? match : null;
            } finally {
                CryptographicOperations.ZeroMemory(hash);
            }
        }

        private async ValueTask<ClaimsPrincipal?> ResolveIdentityAsync(IServiceProvider services, ApiKeyCredential credential, CancellationToken cancellation) {
            // Read the current account and issue authority-controlled metadata alongside its ordered claims.
            if (credential.Subject is not { } subject) return null;
            var store = services.GetRequiredService<IIdentityStore>();
            var identity = await store.FindAsync(subject, cancellation);
            cancellation.ThrowIfCancellationRequested();
            if (identity is not { Enabled: true } || identity.Subject != subject) return null;
            var issuer = store.Issuer;
            if (!IdentityRecord.IsIssuer(issuer)) return null;
            var claims = new Claim[identity.Claims.Count + 2];
            claims[0] = new Claim("iss", issuer, ClaimValueTypes.String, issuer);
            claims[1] = new Claim("sub", subject, ClaimValueTypes.String, issuer);
            for (var index = 0; index < identity.Claims.Count; index++) {
                var claim = identity.Claims[index];
                claims[index + 2] = new Claim(claim.Type, claim.Value, ClaimValueTypes.String, issuer);
            }
            return Credentials.CreatePrincipal(Scheme.Name, claims);
        }

        [GeneratedRegex(@"\AX-[A-Z0-9]+(?:-[A-Z0-9]+)*\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
        private static partial Regex ApiKeyHeaderName();

        [GeneratedRegex(@"\Ax-(?:(?:http|method|forwarded|original|rewrite|real-ip|remote|host|url|route|routing|proxy|envoy|accel)(?:-|$)|request(?:ed-with|-uri|-url|-host|-method)|auth(?:entication|orization)(?:-|$)|(?:cookie|signature|csrf|xsrf|cors|browser|client-data|sendfile)(?:-|$))", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
        private static partial Regex ReservedHeaderName();
    }
}
