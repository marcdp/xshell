using System.Buffers;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Encodings.Web;
using DProjects.XShell.Configuration;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace DProjects.XShell.Services.Auth.Authentication {

    public sealed class HttpSignatureAuthentication : IAuthenticationRegistrar {

        // options
        private sealed class Options {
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

        // methods
        public void Register(AuthenticationBuilder builder, string scheme, AuthenticationRegistrarOptions options) {
            // Validate the request profile and share replay protection across signature schemes.
            var signature = options.Bind<Options>();
            var field = options.Path;
            var origin = AuthRegistration.ParseOrigin(signature.Origin, httpsOnly: true);
            if (origin == null || signature.MaxBodyBytes is < 0 or > HttpSignatureProfile.MaximumBodyBytes ||
                !AuthRegistration.ValidList(signature.RequiredHeaders, false, HttpSignatureProfile.IsCoveredHeader)) {
                throw new ServerConfigurationException($"{field}: Expected an HTTPS origin, valid body limit and coverable request headers.");
            }
            ConfiguredCredentials<HttpSignatureCredential>.Add(builder.Services, scheme, BindSignatureKeys(signature, field));
            builder.Services.TryAddSingleton<HttpSignatureReplayCache>();
            builder.AddScheme<HttpSignatureOptions, HttpSignatureHandler>(scheme, handler => {
                handler.Origin = origin;
                handler.MaxBodyBytes = signature.MaxBodyBytes;
                handler.RequiredHeaders = signature.RequiredHeaders;
            });
        }

        // methods (private)
        private static IReadOnlyDictionary<string, HttpSignatureCredential> BindSignatureKeys(Options config, string field) {
            // Enroll only validated public keys or sufficiently long shared secrets for the selected algorithm.
            if (config.Credentials is not { Count: > 0 }) throw new ServerConfigurationException($"{field}.credentials: Enroll at least one signing key.");
            var result = new Dictionary<string, HttpSignatureCredential>(StringComparer.Ordinal);
            foreach (var (id, definition) in config.Credentials) {
                if (!HttpSignatureProfile.IsKeyId(id) || definition == null) {
                    throw new ServerConfigurationException($"{field}.credentials: Invalid signing key identifier or definition.");
                }
                var bytes = Array.Empty<byte>();
                var valid = definition.Algorithm switch {
                    HttpSignatureProfile.Ecdsa => Credentials.TryDecode(definition.Key, 1, 256, out bytes) && IsP256(bytes),
                    HttpSignatureProfile.Hmac => Credentials.TryDecode(definition.Key, 32, 3072, out bytes),
                    _ => throw new ServerConfigurationException($"{field}.credentials: Unsupported HTTP Message Signature algorithm.")
                };
                if (!valid) throw new ServerConfigurationException($"{field}.credentials: Invalid verification key for the selected algorithm.");
                // Normalize equivalent encodings of the public point and equivalent HMAC block keys for replay tracking.
                var fingerprint = SignatureFingerprint(definition.Algorithm, bytes);
                result.Add(id, new HttpSignatureCredential(definition.Algorithm, bytes, fingerprint,
                    Credentials.BindClaims(definition.Claims, $"{field}.credentials.claims")));
            }
            return result;
        }

        private static bool IsP256(byte[] bytes) {
            try {
                using var ecdsa = ECDsa.Create();
                ecdsa.ImportSubjectPublicKeyInfo(bytes, out var consumed);
                return consumed == bytes.Length && ecdsa.ExportParameters(false).Curve.Oid.Value == "1.2.840.10045.3.1.7";
            } catch (CryptographicException) {
                return false;
            }
        }

        private static string SignatureFingerprint(string algorithm, byte[] key) {
            if (algorithm == HttpSignatureProfile.Ecdsa) {
                using var ecdsa = ECDsa.Create();
                ecdsa.ImportSubjectPublicKeyInfo(key, out _);
                return algorithm + Convert.ToHexString(SHA256.HashData(ecdsa.ExportSubjectPublicKeyInfo()));
            }
            Span<byte> block = stackalloc byte[64];
            block.Clear();
            if (key.Length > block.Length) SHA256.HashData(key, block); else key.CopyTo(block);
            var result = algorithm + Convert.ToHexString(SHA256.HashData(block));
            CryptographicOperations.ZeroMemory(block);
            return result;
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
