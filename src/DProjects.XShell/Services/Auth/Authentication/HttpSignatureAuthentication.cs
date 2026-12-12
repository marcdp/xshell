using System.Buffers;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace DProjects.XShell.Services.Auth.Authentication {

    internal sealed class HttpSignatureConfiguration {
        public required string Origin { get; init; }
        public required Dictionary<string, Definition> Credentials { get; init; }
        public int MaxBodyBytes { get; init; } = HttpSignatureProfile.MaximumBodyBytes;
        public string[] RequiredHeaders { get; init; } = [];

        internal sealed class Definition {
            public required string Algorithm { get; init; }
            public required string Key { get; init; }
            public CredentialClaim[] Claims { get; init; } = [];
        }
    }

    internal sealed class HttpSignatureOptions : AuthenticationSchemeOptions {
        public Uri Origin { get; set; } = null!;
        public int MaxBodyBytes { get; set; }
        public string[] RequiredHeaders { get; set; } = [];
    }

    internal sealed record HttpSignatureCredential(string Algorithm, byte[] Key, string Fingerprint, Claim[] Claims) {
        internal bool Verify(HttpSignatureProfile.Input input) {
            // Use the enrolled algorithm and the same binary representation as Web Crypto.
            if (Algorithm == HttpSignatureProfile.Hmac) {
                return input.Signature.Length == 32 &&
                    CryptographicOperations.FixedTimeEquals(HMACSHA256.HashData(Key, input.Payload), input.Signature);
            }
            if (input.Signature.Length != 64) return false;
            using var ecdsa = ECDsa.Create();
            ecdsa.ImportSubjectPublicKeyInfo(Key, out _);
            return ecdsa.VerifyData(input.Payload, input.Signature, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
        }
    }

    internal sealed class HttpSignatureHandler(IOptionsMonitor<HttpSignatureOptions> options, ILoggerFactory logger, UrlEncoder encoder,
        ICredentialSource<HttpSignatureCredential> credentials, HttpSignatureReplayCache replay) :
        AuthenticationHandler<HttpSignatureOptions>(options, logger, encoder) {

        protected override async Task<AuthenticateResult> HandleAuthenticateAsync() {
            // A partial signature is an authentication failure. Verify it before buffering untrusted content.
            if (!Request.Headers.ContainsKey("Signature-Input") && !Request.Headers.ContainsKey("Signature")) return AuthenticateResult.NoResult();
            var now = TimeProvider.GetUtcNow().ToUnixTimeSeconds();
            if (!HttpSignatureProfile.TryRead(Request, Options, now, out var input)) return InvalidSignature();
            var registered = await credentials.GetAsync(Scheme.Name, Context.RequestAborted);
            if (!registered.TryGetValue(input.KeyId, out var credential) || credential.Algorithm != input.Algorithm) return InvalidSignature();
            try {
                if (!credential.Verify(input) || !await VerifyBodyAsync(input.Digest)) return InvalidSignature();
            } catch (Exception exception) when (exception is CryptographicException or IOException) {
                return InvalidSignature();
            }

            // Recheck expiry after reading the body and atomically admit the nonce once.
            if (!replay.TryAccept(Context, credential.Fingerprint, input.Nonce, input.Expires, TimeProvider.GetUtcNow().ToUnixTimeSeconds())) {
                return InvalidSignature();
            }
            return AuthenticateResult.Success(new AuthenticationTicket(Credentials.CreatePrincipal(Scheme.Name, credential.Claims), Scheme.Name));
        }

        // methods (private)
        private static AuthenticateResult InvalidSignature() => AuthenticateResult.Fail("Invalid HTTP Message Signature.");

        private async Task<bool> VerifyBodyAsync(byte[] expectedDigest) {
            // Bound what authentication reads, and leave the exact bytes available to downstream consumers.
            if (Request.ContentLength > Options.MaxBodyBytes || (Request.Body.CanSeek && Request.Body.Position != 0)) return false;
            Request.EnableBuffering();
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            var buffer = ArrayPool<byte>.Shared.Rent(16 * 1024);
            try {
                var remaining = Options.MaxBodyBytes;
                while (true) {
                    var count = await Request.Body.ReadAsync(buffer.AsMemory(0, Math.Min(buffer.Length, remaining + 1)), Context.RequestAborted);
                    if (count == 0) return CryptographicOperations.FixedTimeEquals(hash.GetHashAndReset(), expectedDigest);
                    if (count > remaining) return false;
                    hash.AppendData(buffer.AsSpan(0, count));
                    remaining -= count;
                }
            } finally {
                Request.Body.Position = 0;
                ArrayPool<byte>.Shared.Return(buffer, clearArray: true);
            }
        }
    }
}
