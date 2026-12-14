using System.IdentityModel.Tokens.Jwt;
using System.Net;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Services.Auth.IdentityStore;
using DProjects.XShell.Services.Auth.Login;
using DProjects.XShell.Services.Auth.Tokens;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace DProjects.XShell.Test {

    // Exercises programmatic local issuance and independent native JWT Bearer verification.
    public sealed partial class ServerSecurityTests {

        // inner classes
        private sealed class JwtFixtureClock(DateTimeOffset utcNow) : TimeProvider {
            public DateTimeOffset UtcNow { get; set; } = utcNow;

            public override DateTimeOffset GetUtcNow() {
                // Keep JWT timestamps deterministic even under concurrent issuance.
                return UtcNow;
            }
        }

        private sealed class JwtFixtureStore : IIdentityStore {
            public string Issuer { get; set; } = LocalIssuer;
            public IdentityRecord? Record { get; set; }
            public Action? OnLookup { get; set; }

            public ValueTask<IdentityRecord?> FindAsync(string subject, CancellationToken cancellationToken) {
                // Return the current record to exercise revalidation after the login exchange.
                cancellationToken.ThrowIfCancellationRequested();
                OnLookup?.Invoke();
                return ValueTask.FromResult(Record);
            }
        }

        // fields
        private const string AccessKeyId = "fixture-access";

        // methods
        [Fact]
        public async Task PasswordLoginCanIssueAccessTokensForAnIndependentPublicKeyHost() {
            // Provision the issuer and independent verifier with the command's generated configuration values.
            var generated = await GenerateKeyTests.RunAsync("--algorithm", "ES256", "--format", "json", "--include-private");
            Assert.Equal(0, generated.ExitCode);
            using var keys = JsonDocument.Parse(generated.Out);
            var keyId = keys.RootElement.GetProperty("keyId").GetString()!;
            var clock = new JwtFixtureClock(DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.ToUnixTimeSeconds()).AddMilliseconds(350));
            var secretName = "XSHELL_TEST_JWT_" + Guid.NewGuid().ToString("N");
            var declaration = JwtIssuerDeclaration("${env:" + secretName + "}", keyId: keyId);
            var json = JsonSerializer.SerializeToElement(new { auth = new { login = new { tokenIssuer = declaration } } },
                new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase });
            var config = (ServerConfiguration)ServerConfigurationLoader.Deserialize(json, typeof(ServerConfiguration));
            var builder = CreateBuilder();
            builder.Services.AddSingleton<TimeProvider>(clock);
            // Inject the ephemeral key through the production environment reference binder.
            Environment.SetEnvironmentVariable(secretName, keys.RootElement.GetProperty("privateKeyPem").GetString());
            try {
                builder.AddXShell(new ServerConfiguration {
                    Auth = new() { IdentityStore = PasswordLoginStore(), Login = new() { TokenIssuer = config.Auth.Login!.TokenIssuer!,
                        Providers = new() { ["local"] = PasswordLoginDeclaration("Local") } } },
                    Endpoints = [LoginMount("/login")]
                });
            } finally {
                Environment.SetEnvironmentVariable(secretName, null);
            }
            var cancellationToken = TestContext.Current.CancellationToken;
            TokenResult issued;
            JwtTokenIssuer.SigningKey ownedKey;
            await using (var app = builder.Build()) {
                app.UseXShell();
                await app.StartAsync(cancellationToken);
                using var scope = app.Services.CreateScope();
                var services = scope.ServiceProvider;
                var provider = services.GetRequiredService<LoginProviders>().Get("local")!;
                var login = await provider.RequestAsync(PasswordLoginRequest(LoginSubject, LoginPassword), cancellationToken);
                Assert.Equal(LoginStatus.Success, login.Status);
                var issuer = services.GetRequiredService<ITokenIssuer>();
                ownedKey = services.GetRequiredService<JwtTokenIssuer.SigningKey>();
                using var otherScope = app.Services.CreateScope();
                Assert.NotSame(issuer, otherScope.ServiceProvider.GetRequiredService<ITokenIssuer>());
                Assert.Same(ownedKey, otherScope.ServiceProvider.GetRequiredService<JwtTokenIssuer.SigningKey>());
                issued = await issuer.IssueAsync(login.Result!, cancellationToken);
                Assert.Null(issued.Refresh);
                Assert.Null(await issuer.RefreshAsync("unsupported", cancellationToken));

                // Login over HTTPS delivers an access-only set, and the same issuer rejects renewal.
                using var client = Client(app);
                var input = JsonSerializer.Serialize(new { data = new { username = LoginSubject, password = LoginPassword } });
                using var response = await LoginPostAsync(client, "/login/providers/local", input);
                using var publicResult = await ReadLoginJson(response);
                Assert.Equal("success", publicResult.RootElement.GetProperty("status").GetString());
                var tokens = publicResult.RootElement.GetProperty("tokens");
                Assert.False(tokens.TryGetProperty("refresh", out _));
                Assert.Equal(issued.Access.ExpiresAt, tokens.GetProperty("access").GetProperty("expiresAt").GetDateTimeOffset());
                using var refresh = await LoginPostAsync(client, "/login/refresh", """{"refreshToken":"unsupported"}""");
                AssertLoginHttpStatus(refresh, HttpStatusCode.Unauthorized);
                Assert.Empty(refresh.Headers.WwwAuthenticate);
            }
            Assert.Throws<ObjectDisposedException>(() => ownedKey.Sign(new SecurityTokenDescriptor(), cancellationToken));

            // Check the whole-second wire timestamps, purpose, signing key ID, and authoritative claims.
            var token = new JwtSecurityTokenHandler().ReadJwtToken(issued.Access.Value);
            Assert.Equal(LocalIssuer, token.Issuer);
            Assert.Equal(LoginSubject, token.Subject);
            Assert.Equal(new[] { Audience }, token.Audiences);
            Assert.Equal("ES256", token.Header.Alg);
            Assert.Equal("at+jwt", token.Header.Typ);
            Assert.Equal(keyId, token.Header.Kid);
            var timestamp = DateTimeOffset.FromUnixTimeSeconds(clock.GetUtcNow().ToUnixTimeSeconds());
            Assert.Equal(timestamp.UtcDateTime, token.IssuedAt);
            Assert.Equal(timestamp.UtcDateTime, token.ValidFrom);
            Assert.Equal(timestamp.UtcDateTime.AddMinutes(15), token.ValidTo);
            Assert.Equal(timestamp.AddMinutes(15), issued.Access.ExpiresAt);
            Assert.False(string.IsNullOrWhiteSpace(token.Id));
            Assert.Equal(new[] { "read", "read", "write" }, token.Claims.Where(claim => claim.Type == "scope").Select(claim => claim.Value));
            Assert.DoesNotContain(token.Claims, claim => claim.Value == LoginPassword || claim.Value == LoginHash);

            // Authenticate against a separate host that has only the matching public verification material.
            await using var validatingApp = await StartLocalJwtValidator(keys.RootElement.GetProperty("publicKeyPem").GetString()!, keyId);
            Assert.Null(validatingApp.Services.GetService<IIdentityStore>());
            Assert.Null(validatingApp.Services.GetService<ITokenIssuer>());
            using var validatorScope = validatingApp.Services.CreateScope();
            Assert.Empty(validatorScope.ServiceProvider.GetRequiredService<LoginProviders>().Providers);
            var options = validatingApp.Services.GetRequiredService<IOptionsMonitor<JwtBearerOptions>>().Get("local-jwt");
            Assert.Null(options.ConfigurationManager);
            Assert.Equal(new[] { "ES256" }, options.TokenValidationParameters.ValidAlgorithms);
            Assert.Equal(TimeSpan.Zero, options.TokenValidationParameters.ClockSkew);
            using var validator = Client(validatingApp);
            using var accepted = await Send(validator, "/jwt", "Authorization", "Bearer " + issued.Access.Value);
            Assert.Equal(HttpStatusCode.OK, accepted.StatusCode);
            using var identity = JsonDocument.Parse(await accepted.Content.ReadAsStringAsync(cancellationToken));
            Assert.Equal(LoginSubject, identity.RootElement.GetProperty("subject").GetString());
            using var http = await Send(validator, "http://localhost/jwt", "Authorization", "Bearer " + issued.Access.Value);
            Assert.Equal(HttpStatusCode.Unauthorized, http.StatusCode);
        }
        [Fact]
        public async Task JwtIssuerRevalidatesIdentityAndSignsConcurrentlyWithoutCopyingLoginClaims() {
            // Build a successful principal, update the authoritative record, and add an unauthenticated identity.
            using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            var store = new JwtFixtureStore();
            var original = new IdentityRecord("subject", true, [new IdentityClaim("role", "stale")]);
            var principal = Credentials.CreateIdentityPrincipal("fixture", LocalIssuer, original)!;
            principal.AddIdentity(new ClaimsIdentity([new Claim("role", "untrusted"), new Claim("sub", "other")]));
            var result = new LoginResult(principal);
            store.Record = new IdentityRecord("subject", true, [new IdentityClaim("name", "Current"), new IdentityClaim("role", "member"),
                new IdentityClaim("role", "reviewer"), new IdentityClaim("scope", "write"), new IdentityClaim("aud", "forged"), new IdentityClaim("EXP", "forged"),
                new IdentityClaim("jti", "forged"), new IdentityClaim("amr", "mfa"), new IdentityClaim("passwordVerifier", "private-fixture")]);
            var builder = CreateBuilder();
            builder.Services.AddScoped<IIdentityStore>(_ => store);
            builder.AddXShell(new ServerConfiguration { Auth = new() { Login = new() { TokenIssuer = JwtIssuerDeclaration(key.ExportECPrivateKeyPem()) } } });
            await using var app = builder.Build();
            app.UseXShell();
            using var scope = app.Services.CreateScope();
            var issuer = scope.ServiceProvider.GetRequiredService<ITokenIssuer>();
            var cancellationToken = TestContext.Current.CancellationToken;
            var handler = new JwtSecurityTokenHandler();
            var issued = await Task.WhenAll(Enumerable.Range(0, 20).Select(_ => Task.Run(async () => await issuer.IssueAsync(result, cancellationToken), cancellationToken)));
            Assert.Equal(issued.Length, issued.Select(item => handler.ReadJwtToken(item.Access.Value).Id).Distinct().Count());
            await using var validator = await StartLocalJwtValidator(key.ExportSubjectPublicKeyInfoPem());
            using var client = Client(validator);
            foreach (var item in issued) {
                var token = handler.ReadJwtToken(item.Access.Value);
                Assert.Equal(new[] { "member", "reviewer" }, token.Claims.Where(claim => claim.Type == "role").Select(claim => claim.Value));
                Assert.Equal("Current", Assert.Single(token.Claims, claim => claim.Type == "name").Value);
                Assert.DoesNotContain(token.Claims, claim => claim.Value is "forged" or "mfa" or "private-fixture");
                using var response = await Send(client, "/jwt", "Authorization", "Bearer " + item.Access.Value);
                Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            }

            // Reject ambiguous metadata, a lookup mismatch, missing or disabled identities, and caller cancellation.
            var secondIdentity = (ClaimsIdentity)Credentials.CreateIdentityPrincipal("fixture", LocalIssuer, original)!.Identity!;
            var ambiguous = new LoginResult(new ClaimsPrincipal(principal.Identities.Append(secondIdentity)));
            await Assert.ThrowsAsync<InvalidOperationException>(async () => await issuer.IssueAsync(ambiguous, cancellationToken));
            secondIdentity.AddClaim(new Claim("SUB", "other", ClaimValueTypes.String, LocalIssuer));
            await Assert.ThrowsAsync<InvalidOperationException>(async () => await issuer.IssueAsync(new LoginResult(new ClaimsPrincipal(secondIdentity)), cancellationToken));
            var external = new LoginResult(Credentials.CreateIdentityPrincipal("fixture", "external", original)!);
            await Assert.ThrowsAsync<InvalidOperationException>(async () => await issuer.IssueAsync(external, cancellationToken));
            foreach (var record in new[] { null, new IdentityRecord("subject", false, []), new IdentityRecord("other", true, []) }) {
                store.Record = record;
                await Assert.ThrowsAsync<InvalidOperationException>(async () => await issuer.IssueAsync(result, cancellationToken));
            }
            using var canceled = new CancellationTokenSource();
            canceled.Cancel();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(async () => await issuer.IssueAsync(result, canceled.Token));
            await Assert.ThrowsAnyAsync<OperationCanceledException>(async () => await issuer.RefreshAsync("unsupported", canceled.Token));
        }
        [Fact]
        public async Task ExplicitJwtTrustRejectsCredentialsOutsideTheConfiguredAccessProfile() {
            // Sign synthetic credentials with ephemeral keys and exercise validation through the protected route.
            using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            using var otherKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            using var alternateAlgorithm = ECDsa.Create(ECCurve.NamedCurves.nistP384);
            await using var app = await StartLocalJwtValidator(key.ExportSubjectPublicKeyInfoPem());
            using var client = Client(app);
            var now = DateTime.UtcNow;
            var invalid = new[] {
                CreateAccessFixture(otherKey, now), CreateAccessFixture(key, now, keyId: "other"),
                CreateAccessFixture(key, now, issuer: "https://other.invalid"), CreateAccessFixture(key, now, audience: Audience + "/"),
                CreateAccessFixture(key, now, type: "refresh+jwt"), CreateAccessFixture(key, now, subject: ""),
                CreateAccessFixture(key, now.AddMinutes(-2)), CreateAccessFixture(key, now.AddSeconds(30)),
                CreateAccessFixture(alternateAlgorithm, now, algorithm: "ES384"), CreateAccessFixture(null, now)
            };
            foreach (var token in invalid) {
                using var response = await Send(client, "/jwt", "Authorization", "Bearer " + token);
                Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
                Assert.DoesNotContain("error_description", response.Headers.WwwAuthenticate.ToString());
            }
            using var denied = await Send(client, "/jwt", "Authorization", "Bearer " + CreateAccessFixture(key, now, role: "other"));
            Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
        }
        [Theory]
        [InlineData("missing-store", ".issuer")]
        [InlineData("issuer-mismatch", ".issuer")]
        [InlineData("invalid-issuer", ".issuer")]
        [InlineData("audience", ".audience")]
        [InlineData("00:00:00", ".accessTokenLifetime")]
        [InlineData("01:00:01", ".accessTokenLifetime")]
        [InlineData("00:00:01.5", ".accessTokenLifetime")]
        [InlineData("algorithm", ".signing.algorithm")]
        [InlineData("key-id", ".signing.keyId")]
        [InlineData("malformed", ".signing.privateKeyPem")]
        [InlineData("public-only", ".signing.privateKeyPem")]
        [InlineData("wrong-curve", ".signing.privateKeyPem")]
        [InlineData("multiple", ".signing.privateKeyPem")]
        public async Task JwtIssuerRejectsInvalidConfigurationBeforeListening(string mode, string expected) {
            // Vary one issuer option or dependency and verify diagnostics do not disclose the configured material.
            using var key = ECDsa.Create(mode == "wrong-curve" ? ECCurve.NamedCurves.nistP384 : ECCurve.NamedCurves.nistP256);
            var pem = mode switch {
                "malformed" => "private-fixture",
                "public-only" => key.ExportSubjectPublicKeyInfoPem(),
                "multiple" => key.ExportPkcs8PrivateKeyPem() + "\n" + key.ExportSubjectPublicKeyInfoPem(),
                _ => key.ExportPkcs8PrivateKeyPem()
            };
            var builder = CreateBuilder();
            var config = new ServerConfiguration { Auth = new() {
                IdentityStore = mode == "missing-store" ? null! : PasswordLoginStore(), Login = new() {
                    TokenIssuer = JwtIssuerDeclaration(pem, issuer: mode switch { "issuer-mismatch" => "private-issuer", "invalid-issuer" => " private-issuer", _ => LocalIssuer },
                        audience: mode == "audience" ? " " : Audience, lifetime: mode.StartsWith("0", StringComparison.Ordinal) ? mode : "00:15:00",
                        algorithm: mode == "algorithm" ? "HS256" : "ES256", keyId: mode == "key-id" ? "private/fixture" : AccessKeyId)
                }
            } };
            var error = await Record.ExceptionAsync(async () => {
                builder.AddXShell(config);
                await using var app = builder.Build();
                app.UseXShell();
            });
            var diagnostic = Assert.IsType<ServerConfigurationException>(error);
            Assert.Contains("auth.login.tokenIssuer.options" + expected, diagnostic.Message);
            Assert.DoesNotContain("private-", diagnostic.ToString());
            Assert.DoesNotContain("BEGIN", diagnostic.ToString());
        }
        [Theory]
        [InlineData("missing-trust")]
        [InlineData("both")]
        [InlineData("missing-key")]
        [InlineData("private-key")]
        [InlineData("wrong-curve")]
        [InlineData("malformed")]
        [InlineData("algorithm")]
        [InlineData("unknown")]
        public void JwtBearerRejectsInvalidExplicitTrustOptions(string mode) {
            // Reject ambiguous modes and unusable or private key material before activating the host.
            using var key = ECDsa.Create(mode == "wrong-curve" ? ECCurve.NamedCurves.nistP384 : ECCurve.NamedCurves.nistP256);
            var builder = CreateBuilder();
            var verification = new Dictionary<string, object> { ["algorithm"] = mode == "algorithm" ? "HS256" : "ES256", ["keyId"] = AccessKeyId };
            if (mode != "missing-key") verification["publicKeyPem"] = mode switch {
                "private-key" => key.ExportPkcs8PrivateKeyPem(), "malformed" => "private-fixture", _ => key.ExportSubjectPublicKeyInfoPem()
            };
            if (mode == "unknown") verification["private-fixture"] = "private-fixture";
            var options = new Dictionary<string, object> { ["issuer"] = LocalIssuer, ["audience"] = Audience };
            if (mode != "missing-trust") options["verification"] = verification;
            if (mode == "both") options["authority"] = "https://unused.invalid";
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration {
                Auth = new() { Authentication = new() { Schemes = new() { ["local-jwt"] = Scheme<JwtBearerAuthentication>(options) } } }
            }));
            Assert.Contains("auth.authentication.schemes.local-jwt.options", error.Message);
            Assert.DoesNotContain("private-fixture", error.ToString());
            Assert.DoesNotContain("BEGIN", error.ToString());
        }

        // methods private
        private static ServerConfiguration.TokenIssuerOptions JwtIssuerDeclaration(string pem, string issuer = LocalIssuer, string audience = Audience,
            string? lifetime = null, string algorithm = "ES256", string keyId = AccessKeyId, object? refresh = null) {
            // Supply test key material through the built-in registrar declaration.
            var values = new Dictionary<string, object> { ["issuer"] = issuer, ["audience"] = audience,
                ["signing"] = new { algorithm, keyId, privateKeyPem = pem } };
            if (lifetime != null) values["accessTokenLifetime"] = lifetime;
            if (refresh != null) values["refresh"] = refresh;
            return new() { Handler = typeof(JwtTokenIssuerRegistrar).FullName!, Options = JsonSerializer.SerializeToElement(values) };
        }
        private static async Task<WebApplication> StartLocalJwtValidator(string pem, string keyId = AccessKeyId) {
            // Start a standalone public-key host with the native JWT scheme and role/claim authorization.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() { Authentication = new() { Schemes = new() { ["local-jwt"] = Scheme<JwtBearerAuthentication>(new {
                    issuer = LocalIssuer, audience = Audience, verification = new { algorithm = "ES256", keyId, publicKeyPem = pem }
                }) } }, Authorization = new() { Policies = new() { ["member"] = new() {
                    Schemes = ["local-jwt"], Roles = ["member"], Claims = [new() { Type = "scope", Values = ["write"] }]
                } } } },
                Endpoints = [MeMount("/jwt", "member")]
            });
            var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            return app;
        }
        private static string CreateAccessFixture(ECDsa? key, DateTime start, string issuer = LocalIssuer, string audience = Audience,
            string type = "at+jwt", string subject = "fixture", string keyId = AccessKeyId, string algorithm = "ES256", string role = "member") {
            // Vary one native validation input at a time without sharing the issuer's policy code.
            var signing = key == null ? null : new SigningCredentials(new ECDsaSecurityKey(key) { KeyId = keyId }, algorithm) {
                CryptoProviderFactory = new() { CacheSignatureProviders = false }
            };
            return new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor {
                Issuer = issuer, Audience = audience, TokenType = type, SigningCredentials = signing, IssuedAt = start, NotBefore = start,
                Expires = start.AddSeconds(90), Claims = new Dictionary<string, object> { ["sub"] = subject, ["role"] = role, ["scope"] = "write" }
            });
        }
    }
}
