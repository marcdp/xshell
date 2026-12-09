using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace DProjects.XShell.Services.Security {

    internal sealed class ApiKeyConfiguration {
        public string HeaderName { get; init; } = "X-API-Key";
        public required Dictionary<string, Definition> Credentials { get; init; }

        internal sealed class Definition {
            public required string SecretHash { get; init; }
            public CredentialClaim[] Claims { get; init; } = [];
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
            if (!Request.IsHttps || values.Count != 1 || values[0] is not { Length: > 0 and <= 4096 } key ||
                key[0] == ' ' || key[^1] == ' ' || key.Any(character => character is < ' ' or > '~' or ',')) {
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
