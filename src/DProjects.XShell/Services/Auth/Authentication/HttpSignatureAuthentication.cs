using System.Buffers;
using System.Diagnostics.CodeAnalysis;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Encodings.Web;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.IdentityStore;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace DProjects.XShell.Services.Auth.Authentication {

    // Registers an HTTP message-signature scheme and binds its verification settings.
    public sealed class HttpSignatureAuthentication : IAuthenticationRegistrar {

        // inner classes
        private sealed class Options {
            internal sealed class Definition {
                public required string Algorithm { get; init; }
                [DisallowNull]
                public string? PublicKeyPem { get; init; }
                [DisallowNull]
                public string? SecretKey { get; init; }
                public CredentialClaim[] Claims { get; init; } = [];
            }

            public required string Origin { get; init; }
            [DisallowNull]
            public Dictionary<string, Definition>? Credentials { get; init; }
            public int MaxBodyBytes { get; init; } = HttpSignatureProfile.MaximumBodyBytes;
            public string[] RequiredHeaders { get; init; } = [];
        }

        // fields
        public const string IdentityStoreCredentialSource = "identityStore";

        // methods
        public void Register(AuthenticationBuilder builder, string scheme, RegistrarOptions options) {
            // Validate the request profile and share replay protection across signature schemes.
            var signature = options.Bind<Options>();
            var field = options.Path;
            var origin = AuthRegistration.ParseOrigin(signature.Origin, httpsOnly: true);
            if (origin == null || signature.MaxBodyBytes is < 0 or > HttpSignatureProfile.MaximumBodyBytes ||
                !AuthRegistration.ValidList(signature.RequiredHeaders, false, HttpSignatureProfile.IsCoveredHeader)) {
                throw new ServerConfigurationException($"{field}: Expected an HTTPS origin, valid body limit and coverable request headers.");
            }
            if (signature.Credentials is { } inline) {
                ConfiguredCredentials<HttpSignatureCredential>.Add(builder.Services, scheme, BindSignatureKeys(inline, field));
            } else {
                builder.Services.AddSingleton(new StartupValidation(services => {
                    IdentityStoreRegistration.Validate(services, field);
                    StartupValidation.RequireService<ICredentialSource<HttpSignatureCredential>>(services, field, IdentityStoreCredentialSource);
                }));
            }
            builder.Services.TryAddSingleton<HttpSignatureReplayCache>();
            var (maxBodyBytes, requiredHeaders, useIdentityStore) = (signature.MaxBodyBytes, signature.RequiredHeaders, signature.Credentials == null);
            builder.AddScheme<HttpSignatureOptions, HttpSignatureHandler>(scheme, handler => {
                handler.Origin = origin;
                handler.MaxBodyBytes = maxBodyBytes;
                handler.RequiredHeaders = requiredHeaders;
                handler.UseIdentityStore = useIdentityStore;
            });
        }

        // methods private
        private static IReadOnlyDictionary<string, HttpSignatureCredential> BindSignatureKeys(Dictionary<string, Options.Definition> definitions, string field) {
            // Enroll only validated public keys or sufficiently long shared secrets for the selected algorithm.
            if (definitions.Count == 0) throw new ServerConfigurationException($"{field}.credentials: Enroll at least one signing key.");
            var result = new Dictionary<string, HttpSignatureCredential>(StringComparer.Ordinal);
            foreach (var (id, definition) in definitions) {
                if (!HttpSignatureProfile.IsKeyId(id) || definition == null) {
                    throw new ServerConfigurationException($"{field}.credentials: Invalid signing key identifier or definition.");
                }
                result.Add(id, HttpSignatureCredential.Bind(definition.Algorithm, definition.PublicKeyPem, definition.SecretKey, $"{field}.credentials", null,
                    Credentials.BindClaims(definition.Claims, $"{field}.credentials.claims")));
            }
            return result;
        }
    }

    // Defines the origin, request limits, required headers, and credential source for a signature scheme.
    internal sealed class HttpSignatureOptions : AuthenticationSchemeOptions {

        // props
        public Uri Origin { get; set; } = null!;
        public int MaxBodyBytes { get; set; }
        public string[] RequiredHeaders { get; set; } = [];
        public bool UseIdentityStore { get; set; }
    }

    // A validated signature verification key associated with an identity subject.
    public sealed class HttpSignatureCredential {

        // fields
        private readonly byte[] mKey;

        // ctor
        public HttpSignatureCredential(string subject, string algorithm, string key) : this(subject, algorithm, ReadKey(algorithm, key), null) {
            if (!IdentityRecord.IsIdentifier(subject)) throw new ArgumentException("Expected a valid subject.", nameof(subject));
        }
        private HttpSignatureCredential(string? subject, string algorithm, byte[] key, Claim[]? inlineClaims) {
            Subject = subject;
            Algorithm = algorithm;
            mKey = key;
            Fingerprint = SignatureFingerprint(algorithm, key);
            InlineClaims = inlineClaims;
        }

        // props
        public string? Subject { get; }
        public string Algorithm { get; }
        internal string Fingerprint { get; }
        internal Claim[]? InlineClaims { get; }

        // methods
        internal static HttpSignatureCredential Bind(string algorithm, string? publicKeyPem, string? secretKey, string field, string? subject,
            Claim[]? inlineClaims = null) {
            // Validate a configured signature credential before it enters the authentication handler.
            var key = algorithm switch {
                HttpSignatureProfile.Ecdsa when secretKey == null => publicKeyPem,
                HttpSignatureProfile.Hmac when publicKeyPem == null => secretKey,
                _ => null
            };
            try {
                return new HttpSignatureCredential(subject, algorithm, ReadKey(algorithm, key, field), inlineClaims);
            } catch (Exception exception) when (exception is CryptographicException or ArgumentException) {
                throw new ServerConfigurationException($"{field}: Invalid verification key for the selected algorithm.");
            }
        }
        internal bool Verify(HttpSignatureProfile.Input input) {
            // Use the enrolled algorithm and the same binary representation as Web Crypto.
            if (Algorithm == HttpSignatureProfile.Hmac) {
                return input.Signature.Length == 32 &&
                    CryptographicOperations.FixedTimeEquals(HMACSHA256.HashData(mKey, input.Payload), input.Signature);
            }
            if (input.Signature.Length != 64) return false;
            using var ecdsa = ECDsa.Create();
            ecdsa.ImportSubjectPublicKeyInfo(mKey, out _);
            return ecdsa.VerifyData(input.Payload, input.Signature, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
        }

        // methods private
        private static byte[] ReadKey(string algorithm, string? key, string? field = null) {
            // Admit only the existing signature algorithms and their validated verification material.
            var bytes = Array.Empty<byte>();
            var error = algorithm switch {
                HttpSignatureProfile.Ecdsa => ReadPublicKey(key, out bytes) ? null : "Invalid verification key. Expected only publicKeyPem with one ECDSA P-256 public key.",
                HttpSignatureProfile.Hmac => Credentials.TryDecode(key, 32, 3072, out bytes) ? null : "Invalid verification key. Expected only secretKey with 32 to 3072 bytes in canonical standard Base64.",
                _ => "Unsupported HTTP Message Signature algorithm."
            };
            if (error == null) return bytes;
            if (field == null) throw new ArgumentException(error);
            throw new ServerConfigurationException($"{field}: {error}");
        }
        private static bool ReadPublicKey(string? pem, out byte[] bytes) {
            // Retain the validated SPKI bytes for the existing verifier.
            using var key = Credentials.ImportP256PublicKey(pem, out bytes, maximumDerLength: 256);
            return key != null;
        }
        private static string SignatureFingerprint(string algorithm, byte[] key) {
            // Normalize equivalent encodings of the public point and equivalent HMAC block keys for replay tracking.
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

    // Validates signed requests and resolves the identity enrolled for their verification key.
    internal sealed class HttpSignatureHandler(IOptionsMonitor<HttpSignatureOptions> options, ILoggerFactory logger, UrlEncoder encoder,
        HttpSignatureReplayCache replay) :
        AuthenticationHandler<HttpSignatureOptions>(options, logger, encoder) {

        // methods
        protected override async Task<AuthenticateResult> HandleAuthenticateAsync() {
            // A partial signature is an authentication failure. Verify it before buffering untrusted content.
            if (!Request.Headers.ContainsKey("Signature-Input") && !Request.Headers.ContainsKey("Signature")) return AuthenticateResult.NoResult();
            var now = TimeProvider.GetUtcNow().ToUnixTimeSeconds();
            if (!HttpSignatureProfile.TryRead(Request, Options, now, out var input)) return InvalidSignature();
            var credential = await FindCredentialAsync(input.KeyId);
            if (credential == null || credential.Algorithm != input.Algorithm) return InvalidSignature();
            try {
                if (!credential.Verify(input) || !await VerifyBodyAsync(input.Digest)) return InvalidSignature();
            } catch (Exception exception) when (exception is CryptographicException or IOException) {
                return InvalidSignature();
            }

            // Recheck expiry after reading the body and atomically admit the nonce once.
            if (!replay.TryAccept(Context, credential.Fingerprint, input.Nonce, input.Expires, TimeProvider.GetUtcNow().ToUnixTimeSeconds())) {
                return InvalidSignature();
            }
            var principal = Options.UseIdentityStore ? await ResolveIdentityAsync(credential, input.Expires) :
                credential.InlineClaims is { } claims ? Credentials.CreatePrincipal(Scheme.Name, claims) : null;
            return principal == null ? InvalidSignature() : AuthenticateResult.Success(new AuthenticationTicket(principal, Scheme.Name));
        }

        // methods private
        private static AuthenticateResult InvalidSignature() {
            // Return a consistent authentication failure for rejected signatures.
            return AuthenticateResult.Fail("Invalid HTTP Message Signature.");
        }
        private async ValueTask<HttpSignatureCredential?> FindCredentialAsync(string keyId) {
            // Resolve exactly one source in the request scope, keeping store failures generic.
            var services = Context.RequestServices;
            var cancellation = Context.RequestAborted;
            try {
                var source = Options.UseIdentityStore
                    ? services.GetRequiredKeyedService<ICredentialSource<HttpSignatureCredential>>(HttpSignatureAuthentication.IdentityStoreCredentialSource)
                    : services.GetRequiredService<ICredentialSource<HttpSignatureCredential>>();
                var registered = await source.GetAsync(Scheme.Name, cancellation);
                cancellation.ThrowIfCancellationRequested();
                return registered.GetValueOrDefault(keyId);
            } catch (Exception) when (Options.UseIdentityStore) {
                cancellation.ThrowIfCancellationRequested();
                return null;
            }
        }
        private async ValueTask<ClaimsPrincipal?> ResolveIdentityAsync(HttpSignatureCredential credential, long expires) {
            // The verification key only names a subject. Read current identity metadata after replay admission.
            if (credential.Subject is not { } subject) return null;
            var cancellation = Context.RequestAborted;
            try {
                var store = Context.RequestServices.GetRequiredService<IIdentityStore>();
                var identity = await store.FindAsync(subject, cancellation);
                cancellation.ThrowIfCancellationRequested();
                if (identity is not { Enabled: true } || identity.Subject != subject) return null;
                var principal = Credentials.CreateIdentityPrincipal(Scheme.Name, store.Issuer, identity);
                return expires > TimeProvider.GetUtcNow().ToUnixTimeSeconds() ? principal : null;
            } catch (Exception) {
                cancellation.ThrowIfCancellationRequested();
                return null;
            }
        }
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
