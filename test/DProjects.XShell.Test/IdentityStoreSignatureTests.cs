using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Services.Auth.IdentityStore;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    // Verifies that store-backed message signatures use current enrolled identities and validate their startup dependencies.
    public sealed partial class ServerSecurityTests {

        // inner classes
        public sealed class SignatureStoreRegistrar : IIdentityStoreRegistrar {
            private sealed class Options {
                public required string SecretKey { get; init; }
            }

            public void Register(IServiceCollection services, RegistrarOptions options) {
                // Install the fixture service using the same registration surface as a configured application.
                var credential = new HttpSignatureCredential("member", "hmac-sha256", options.Bind<Options>().SecretKey);
                services.AddSingleton<SignatureStoreState>();
                services.AddScoped<IIdentityStore, SignatureStoreProvider>();
                services.AddKeyedScoped<ICredentialSource<HttpSignatureCredential>>(HttpSignatureAuthentication.IdentityStoreCredentialSource,
                    (_, _) => new SignatureSource(credential));
            }
        }

        private sealed class SignatureStoreState {
            internal volatile IdentityRecord? Identity = new("member", false, []);
            internal int Lookups;
            internal volatile bool Unavailable;
        }

        private sealed class SignatureStoreProvider(SignatureStoreState state) : IIdentityStore {
            public string Issuer => LocalIssuer;

            public async ValueTask<IdentityRecord?> FindAsync(string subject, CancellationToken cancellationToken) {
                // Resolve the subject from the store while honoring request cancellation.
                await Task.Yield();
                cancellationToken.ThrowIfCancellationRequested();
                Interlocked.Increment(ref state.Lookups);
                if (state.Unavailable) throw new InvalidOperationException("private-provider-marker");
                return state.Identity;
            }
        }

        private sealed class SignatureSource(HttpSignatureCredential credential) : ICredentialSource<HttpSignatureCredential> {
            public async ValueTask<IReadOnlyDictionary<string, HttpSignatureCredential>> GetAsync(string scheme, CancellationToken cancellationToken) {
                // Provide the credentials available for the requested authentication scheme.
                await Task.Yield();
                cancellationToken.ThrowIfCancellationRequested();
                return scheme == "signed" ? new Dictionary<string, HttpSignatureCredential> { ["key"] = credential } :
                    new Dictionary<string, HttpSignatureCredential>();
            }
        }

        // methods
        [Fact]
        public async Task StoreSignaturesReadCurrentIdentityFromScopedServices() {
            // Register an asynchronous source and store from a custom registrar with request-scoped lifetimes.
            var builder = CreateBuilder();
            var key = RandomNumberGenerator.GetBytes(32);
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    IdentityStore = new() { Handler = typeof(SignatureStoreRegistrar).AssemblyQualifiedName!,
                        Options = JsonSerializer.SerializeToElement(new { secretKey = Convert.ToBase64String(key) }) },
                    Authentication = new() { Schemes = new() { ["signed"] = SignatureScheme() } },
                    Authorization = new() { Policies = new() { ["signed"] = new() { Schemes = ["signed"], Roles = ["admin"] } } }
                },
                Endpoints = [MeMount("/me", "signed", new { claims = new[] { "name", "role", "scope", "key" } }, openApi: true)]
            });
            await using var app = builder.Build();
            // TestServer omits the raw target that Kestrel supplies for signature verification.
            app.Use(async (context, next) => {
                context.Features.Get<IHttpRequestFeature>()!.RawTarget = context.Request.Path + context.Request.QueryString;
                await next(context);
            });
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);
            var state = app.Services.GetRequiredService<SignatureStoreState>();

            // Failed signatures must not trigger the identity lookup or consume the nonce of a valid request.
            var nonce = Convert.ToHexString(RandomNumberGenerator.GetBytes(10)) + "AA";
            using var badSignature = await SendSignedAsync(client, RandomNumberGenerator.GetBytes(32), nonce);
            await AssertRejected(badSignature, HttpStatusCode.Unauthorized);
            Assert.Equal(0, state.Lookups);
            using var disabled = await SendSignedAsync(client, key, nonce);
            await AssertRejected(disabled, HttpStatusCode.Unauthorized);
            state.Identity = new("member", true, [new("name", "Current name"), new("role", "admin"),
                new("scope", "read"), new("scope", "read"), new("internal", "signature-private-fixture")]);
            using var replayed = await SendSignedAsync(client, key, nonce);
            await AssertRejected(replayed, HttpStatusCode.Unauthorized);
            Assert.Equal(1, state.Lookups);

            // The authorized response uses current claims and never serializes the fingerprint or verification key.
            using var enabled = await SendSignedAsync(client, key);
            using var identity = await ReadIdentity(enabled);
            AssertIdentity(identity.RootElement, LocalIssuer, "member", null, ("name", "Current name"), ("role", "admin"),
                ("scope", "read"), ("scope", "read"));
            Assert.DoesNotContain(Convert.ToBase64String(key), identity.RootElement.GetRawText());

            using var unsignedDocument = await Send(client, "/me/openapi.json");
            await AssertRejected(unsignedDocument, HttpStatusCode.Unauthorized);
            using var signedDocument = await SendSignedAsync(client, key, path: "/me/openapi.json");
            using var document = await ReadIdentity(signedDocument);
            var security = document.RootElement.GetProperty("paths").GetProperty("/").GetProperty("get").GetProperty("security");
            var requirement = Assert.Single(security.EnumerateArray());
            Assert.Equal(["signed.Content-Digest", "signed.Signature", "signed.Signature-Input"],
                requirement.EnumerateObject().Select(scheme => scheme.Name).Order());
            var definitions = document.RootElement.GetProperty("components").GetProperty("securitySchemes");
            foreach (var header in new[] { "Signature-Input", "Signature", "Content-Digest" }) {
                Assert.Equal(header, definitions.GetProperty("signed." + header).GetProperty("name").GetString());
            }
            state.Identity = null;
            using var missing = await SendSignedAsync(client, key);
            await AssertRejected(missing, HttpStatusCode.Unauthorized);
            state.Unavailable = true;
            using var unavailable = await SendSignedAsync(client, key);
            await AssertRejected(unavailable, HttpStatusCode.Unauthorized);
        }
        [Theory]
        [InlineData("null")]
        [InlineData("{}")]
        [InlineData("[]")]
        public void StoreSignaturesRejectInvalidInlineOptions(string credentials) {
            // Verify that store signatures reject invalid inline options.
            var scheme = SignatureScheme();
            var config = new ServerConfiguration { Auth = new() {
                IdentityStore = JsonStore(new { issuer = LocalIssuer, identities = new { } }),
                Authentication = new() { Schemes = new() { ["signed"] = new() { Handler = scheme.Handler,
                    Options = JsonSerializer.Deserialize<JsonElement>($$"""{"origin":"https://localhost","credentials":{{credentials}}}""") } } }
            } };
            Assert.Contains("options.credentials", Assert.Throws<ServerConfigurationException>(() => CreateBuilder().AddXShell(config)).Message);
        }
        [Theory]
        [InlineData(null, "IIdentityStore")]
        [InlineData(typeof(StoreOnlyRegistrar), "ICredentialSource")]
        public async Task StoreSignaturesRequireDependenciesAtStartup(Type? registrarType, string dependency) {
            // Verify that store signatures require dependencies at startup.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration { Auth = new() {
                IdentityStore = registrarType == null ? null! : new() { Handler = registrarType.AssemblyQualifiedName!, Options = JsonSerializer.SerializeToElement(new { }) },
                Authentication = new() { Schemes = new() { ["signed"] = SignatureScheme() } }
            } });
            await using var app = builder.Build();
            Assert.Contains(dependency, Assert.Throws<ServerConfigurationException>(app.UseXShell).Message);
        }
        [Theory]
        [InlineData("ml-dsa-65", "secretKey", "Unsupported HTTP Message Signature algorithm")]
        [InlineData("ecdsa-p256-sha256", "publicKeyPem", "Invalid verification key")]
        [InlineData("hmac-sha256", "secretKey", "Invalid verification key")]
        public void StoreSignaturesRedactMalformedMaterial(string algorithm, string property, string expected) {
            // Verify that store signatures redact malformed material.
            var error = Assert.Throws<ServerConfigurationException>(() => CreateBuilder().AddXShell(new ServerConfiguration { Auth = new() {
                IdentityStore = SignatureStore(new Dictionary<string, object> {
                    ["keyId"] = "key", ["scheme"] = "signed", ["algorithm"] = algorithm, [property] = "private-marker"
                })
            } }));
            Assert.Contains(expected, error.Message);
            Assert.DoesNotContain("private-marker", error.Message);
        }
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public void SignatureCredentialsRequireCompleteP256PublicPem(bool stored) {
            // Exercise cryptographic validation after configuration binding through both registrars.
            using var p256 = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            using var p384 = ECDsa.Create(ECCurve.NamedCurves.nistP384);
            using var rsa = RSA.Create(2048);
            var der = p256.ExportSubjectPublicKeyInfo();
            var pem = p256.ExportSubjectPublicKeyInfoPem();
            var malformed = new[] {
                p256.ExportPkcs8PrivateKeyPem(), p256.ExportECPrivateKeyPem(), p384.ExportSubjectPublicKeyInfoPem(),
                rsa.ExportSubjectPublicKeyInfoPem(), pem + "\n" + pem, "private-marker\n" + pem, pem + "\nprivate-marker",
                Convert.ToBase64String(der), pem.Replace("END PUBLIC KEY", "END PRIVATE KEY", StringComparison.Ordinal),
                PemEncoding.WriteString("PUBLIC KEY", der.AsSpan(0, der.Length - 1)), PemEncoding.WriteString("PUBLIC KEY", [.. der, 0])
            };
            foreach (var invalid in malformed) {
                var error = Assert.Throws<ServerConfigurationException>(() => CreateBuilder().AddXShell(SignaturePublicKeyConfiguration(stored, invalid)));
                Assert.Contains("Expected only publicKeyPem", error.Message);
                Assert.DoesNotContain(invalid, error.Message);
                Assert.DoesNotContain("private-marker", error.Message);
            }
            CreateBuilder().AddXShell(SignaturePublicKeyConfiguration(stored, "\t\n" + pem + "\r\n "));
        }
        [Fact]
        public void StoreSignaturesRejectEquivalentPublicKeysAcrossSchemes() {
            // PEM formatting does not change the stored public key fingerprint.
            using var p256 = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            var pem = p256.ExportSubjectPublicKeyInfoPem();
            var error = Assert.Throws<ServerConfigurationException>(() => CreateBuilder().AddXShell(new ServerConfiguration { Auth = new() {
                IdentityStore = SignatureStore(new { keyId = "first", scheme = "signed", algorithm = "ecdsa-p256-sha256", publicKeyPem = pem },
                    new { keyId = "second", scheme = "other", algorithm = "ecdsa-p256-sha256", publicKeyPem = "\n" + pem + "\n" })
            } }));
            Assert.Contains("distinct verification keys", error.Message);
        }
        [Fact]
        public void StoreSignaturesRejectEquivalentVerificationKeysAcrossSchemes() {
            // Short HMAC keys and their zero-padded equivalents have the same verification behavior.
            var key = RandomNumberGenerator.GetBytes(32);
            var padded = new byte[64];
            key.CopyTo(padded, 0);
            var error = Assert.Throws<ServerConfigurationException>(() => CreateBuilder().AddXShell(new ServerConfiguration { Auth = new() {
                IdentityStore = SignatureStore(new { keyId = "first", scheme = "signed", algorithm = "hmac-sha256", secretKey = Convert.ToBase64String(key) },
                    new { keyId = "second", scheme = "other", algorithm = "hmac-sha256", secretKey = Convert.ToBase64String(padded) })
            } }));
            Assert.Contains("distinct verification keys", error.Message);
        }
        [Fact]
        public async Task StoreSignaturesRejectEnrollmentForAnInlineScheme() {
            // Verify that store signatures reject enrollment for an inline scheme.
            var builder = CreateBuilder();
            var key = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));
            builder.AddXShell(new ServerConfiguration { Auth = new() {
                IdentityStore = SignatureStore(new { keyId = "key", scheme = "signed", algorithm = "hmac-sha256", secretKey = key }),
                Authentication = new() { Schemes = new() { ["signed"] = Scheme<HttpSignatureAuthentication>(new {
                    origin = "https://localhost", credentials = new { key = new { algorithm = "hmac-sha256", secretKey = key } }
                }) } }
            } });
            await using var app = builder.Build();
            Assert.Contains("credentials.httpSignatures.scheme", Assert.Throws<ServerConfigurationException>(app.UseXShell).Message);
        }

        // methods private
        private static ServerConfiguration SignaturePublicKeyConfiguration(bool stored, string publicKeyPem) {
            // Use identical public material in the inline and store enrollment shapes.
            const string algorithm = "ecdsa-p256-sha256";
            return new() { Auth = new() {
                IdentityStore = stored ? SignatureStore(new { keyId = "key", scheme = "signed", algorithm, publicKeyPem }) : null!,
                Authentication = new() { Schemes = new() {
                    ["signed"] = stored ? SignatureScheme() : Scheme<HttpSignatureAuthentication>(new {
                        origin = "https://localhost", credentials = new { key = new { algorithm, publicKeyPem } }
                    })
                } }
            } };
        }
        private static ServerConfiguration.AuthenticationScheme SignatureScheme() {
            // Configure message signatures for the test host's origin.
            return Scheme<HttpSignatureAuthentication>(new { origin = "https://localhost" });
        }
        private static ServerConfiguration.IdentityStoreOptions SignatureStore(params object[] httpSignatures) {
            // Store the signature credentials under the fixture identity.
            return JsonStore(new { issuer = LocalIssuer, identities = new { member = new { enabled = true, credentials = new { httpSignatures } } } });
        }
        private static async Task<HttpResponseMessage> SendSignedAsync(HttpClient client, byte[] key, string? nonce = null, string path = "/me") {
            // Sign an empty GET using the existing canonical request representation to exercise the scoped store.
            using var request = new HttpRequestMessage(HttpMethod.Get, path);
            nonce ??= Convert.ToHexString(RandomNumberGenerator.GetBytes(10)) + "AA";
            var digest = $"sha-256=:{Convert.ToBase64String(SHA256.HashData([]))}:";
            var created = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            var parameters = $"(\"@method\" \"@target-uri\" \"content-digest\");created={created};expires={created + 60};nonce=\"{nonce}\";alg=\"hmac-sha256\";keyid=\"key\";tag=\"xshell-v1\"";
            var payload = $"\"@method\": GET\n\"@target-uri\": https://localhost{path}\n\"content-digest\": {digest}\n\"@signature-params\": {parameters}";
            var signature = Convert.ToBase64String(HMACSHA256.HashData(key, Encoding.ASCII.GetBytes(payload)));
            request.Headers.Add("Content-Digest", digest);
            request.Headers.Add("Signature-Input", "xshell=" + parameters);
            request.Headers.Add("Signature", $"xshell=:{signature}:");
            return await client.SendAsync(request, TestContext.Current.CancellationToken);
        }
    }
}
