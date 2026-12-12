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

    // Registers an API-key scheme with configured verifiers or credentials from the identity store.
    public sealed class ApiKeyAuthentication : IAuthenticationRegistrar {

        // inner classes
        private sealed class Options {
            internal sealed class Definition {
                public required string SecretHash { get; init; }
                public CredentialClaim[] Claims { get; init; } = [];
            }

            public string HeaderName { get; init; } = "X-API-Key";
            [DisallowNull]
            public Dictionary<string, Definition>? Credentials { get; init; }
        }

        // fields
        /// <summary>DI service key for the identity store API key source.</summary>
        public const string IdentityStoreCredentialSource = "identityStore";
        internal const int CredentialLimit = 1024;

        // methods
        public void Register(AuthenticationBuilder builder, string scheme, RegistrarOptions options) {
            // Validate credentials and configure the native handler for this scheme.
            var api = options.Bind<Options>();
            if (!ApiKeyHandler.IsHeaderName(api.HeaderName)) throw new ServerConfigurationException($"{options.Path}.headerName: Expected a custom API key header.");
            var inline = api.Credentials;
            if (inline != null) {
                ConfiguredCredentials<ApiKeyCredential>.Add(builder.Services, scheme, BindApiKeys(inline, options.Path));
            } else {
                var field = options.Path;
                builder.Services.AddSingleton(new StartupValidation(services => {
                    IdentityStoreRegistration.Validate(services, field);
                    StartupValidation.RequireService<ICredentialSource<ApiKeyCredential>>(services, field, IdentityStoreCredentialSource);
                }));
            }
            var headerName = api.HeaderName;
            var useIdentityStore = inline == null;
            builder.AddScheme<ApiKeyOptions, ApiKeyHandler>(scheme, handler => {
                handler.HeaderName = headerName;
                handler.UseIdentityStore = useIdentityStore;
            });
        }

        // methods private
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

    // Specifies the credential header and source used by the API-key handler.
    internal sealed class ApiKeyOptions : AuthenticationSchemeOptions {

        // props
        public string HeaderName { get; set; } = "X-API-Key";
        public bool UseIdentityStore { get; set; }
    }

    /// <summary>An API key verifier associated with a local identity subject.</summary>
    public sealed class ApiKeyCredential {

        // fields
        private readonly byte[] mSecretHash;

        // ctor
        public ApiKeyCredential(string subject, string secretHash) {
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

        // props
        public string? Subject { get; }
        internal Claim[]? InlineClaims { get; }

        // methods
        internal bool Matches(ReadOnlySpan<byte> hash) {
            // Compare the candidate key with the stored verifier.
            return CryptographicOperations.FixedTimeEquals(hash, mSecretHash);
        }
        internal static bool TryDecodeVerifier(string? value, out byte[] hash) {
            // Accept only a verifier in the expected encoding and byte length.
            return Credentials.TryDecode(value, 32, 32, out hash);
        }
    }

    // Authenticates API keys for one scheme and creates the corresponding identity principal.
    internal sealed partial class ApiKeyHandler(IOptionsMonitor<ApiKeyOptions> options, ILoggerFactory logger, UrlEncoder encoder)
        : AuthenticationHandler<ApiKeyOptions>(options, logger, encoder) {

        // methods
        internal static bool IsHeaderName(string? name) {
            // Check that a configured header can be used as an HTTP field name.
            return name is { Length: <= 128 } && ApiKeyHeaderName().IsMatch(name) &&
                !ReservedHeaderName().IsMatch(name);
        }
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

        // methods private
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
            return Credentials.CreateIdentityPrincipal(Scheme.Name, store.Issuer, identity);
        }
        [GeneratedRegex(@"\AX-[A-Z0-9]+(?:-[A-Z0-9]+)*\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
        private static partial Regex ApiKeyHeaderName();
        [GeneratedRegex(@"\Ax-(?:(?:http|method|forwarded|original|rewrite|real-ip|remote|host|url|route|routing|proxy|envoy|accel)(?:-|$)|request(?:ed-with|-uri|-url|-host|-method)|auth(?:entication|orization)(?:-|$)|(?:cookie|signature|csrf|xsrf|cors|browser|client-data|sendfile)(?:-|$))", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
        private static partial Regex ReservedHeaderName();
    }
}
