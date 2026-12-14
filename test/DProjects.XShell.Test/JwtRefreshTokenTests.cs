using System.IdentityModel.Tokens.Jwt;
using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Services.Auth.IdentityStore;
using DProjects.XShell.Services.Auth.Login;
using DProjects.XShell.Services.Auth.Tokens;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    // Checks stateless refresh issuance, validation and the independent JWT Bearer boundary.
    public sealed partial class ServerSecurityTests {

        // fields
        private const string RefreshAudience = "xshell-tests-refresh";
        private const string RefreshKeyId = "fixture-refresh";
        private const string RefreshType = "xshell-refresh+jwt";

        // methods
        [Fact]
        public async Task JwtLoginAndRefreshWorkOverHttpAcrossAnIssuerRestart() {
            // Exercise inline access PEM and environment-based refresh PEM with an ordinary password login.
            using var accessKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            using var refreshKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            var secretName = "XSHELL_TEST_REFRESH_" + Guid.NewGuid().ToString("N");
            var accessPem = accessKey.ExportPkcs8PrivateKeyPem();
            var refreshPem = refreshKey.ExportECPrivateKeyPem();
            var start = DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.ToUnixTimeSeconds() - 3);
            var clock = new JwtFixtureClock(start.AddMilliseconds(350));
            var builder = CreateBuilder();
            builder.Services.AddSingleton<TimeProvider>(clock);
            Environment.SetEnvironmentVariable(secretName, refreshPem);
            try {
                builder.AddXShell(new ServerConfiguration {
                    Auth = new() { IdentityStore = PasswordLoginStore(), Login = new() {
                        TokenIssuer = JwtIssuerDeclaration(accessPem, refresh: RefreshDeclaration("${env:" + secretName + "}")),
                        Providers = new() { ["local"] = PasswordLoginDeclaration("Local") }
                    } },
                    Endpoints = [LoginMount("/login", openApi: true)]
                });
            } finally {
                Environment.SetEnvironmentVariable(secretName, null);
            }
            var cancellationToken = TestContext.Current.CancellationToken;
            TokenResult issued;
            JwtTokenIssuer.SigningKey ownedAccess;
            JwtTokenIssuer.SigningKey ownedRefresh;
            await using (var app = builder.Build()) {
                app.UseXShell();
                await app.StartAsync(cancellationToken);
                ownedAccess = app.Services.GetRequiredService<JwtTokenIssuer.SigningKey>();
                ownedRefresh = app.Services.GetRequiredKeyedService<JwtTokenIssuer.SigningKey>(RefreshType);
                Assert.NotSame(ownedAccess, ownedRefresh);

                // Discover the built-in provider, obtain a form challenge, and exchange credentials over HTTPS.
                using var client = Client(app);
                using var discovery = await Send(client, "/login/providers");
                using var catalog = await ReadLoginJson(discovery);
                Assert.Equal("local", Assert.Single(catalog.RootElement.EnumerateArray()).GetProperty("id").GetString());
                using var initial = await LoginPostAsync(client, "/login/providers/local", "{}");
                using var challenge = await ReadLoginJson(initial);
                Assert.Equal("form", challenge.RootElement.GetProperty("challenge").GetProperty("type").GetString());
                Assert.False(challenge.RootElement.TryGetProperty("tokens", out _));
                using var response = await LoginPostAsync(client, "/login/providers/local",
                    JsonSerializer.Serialize(new { data = new { username = LoginSubject, password = LoginPassword } }));
                using var login = await ReadLoginJson(response);
                Assert.Equal("success", login.RootElement.GetProperty("status").GetString());
                var tokens = login.RootElement.GetProperty("tokens");
                issued = new TokenResult(ReadJwtHttpToken(tokens.GetProperty("access")), ReadJwtHttpToken(tokens.GetProperty("refresh")));
            }
            Assert.Throws<ObjectDisposedException>(() => ownedAccess.ExportPublicKey());
            Assert.Throws<ObjectDisposedException>(() => ownedRefresh.ExportPublicKey());

            // Both credentials encode the same issuance time but have distinct trust and exact expiration.
            var refresh = Assert.IsType<Token>(issued.Refresh);
            var refreshJwt = new JwtSecurityTokenHandler().ReadJwtToken(refresh.Value);
            Assert.Equal(RefreshType, refreshJwt.Header.Typ);
            Assert.Equal("ES256", refreshJwt.Header.Alg);
            Assert.Equal(RefreshKeyId, refreshJwt.Header.Kid);
            Assert.Equal(LocalIssuer, refreshJwt.Issuer);
            Assert.Equal(LoginSubject, refreshJwt.Subject);
            Assert.Equal(new[] { RefreshAudience }, refreshJwt.Audiences);
            Assert.Equal(start.UtcDateTime, refreshJwt.ValidFrom);
            Assert.Equal(start.UtcDateTime, refreshJwt.IssuedAt);
            Assert.False(string.IsNullOrEmpty(refreshJwt.Id));
            Assert.Equal(start.AddDays(7), refresh.ExpiresAt);
            Assert.Equal(refresh.ExpiresAt.UtcDateTime, refreshJwt.ValidTo);
            Assert.Equal(new[] { "aud", "exp", "iat", "iss", "jti", "nbf", "sub" }, refreshJwt.Payload.Keys.Order());
            Assert.Equal(start.AddMinutes(15), issued.Access.ExpiresAt);

            // A separate HTTPS validator accepts the initial access token and rejects the refresh credential.
            await using var validatingApp = await StartLocalJwtValidator(accessKey.ExportSubjectPublicKeyInfoPem());
            Assert.Null(validatingApp.Services.GetService<ITokenIssuer>());
            Assert.Null(validatingApp.Services.GetService<IIdentityStore>());
            using var validator = Client(validatingApp);
            using var originalAccepted = await Send(validator, "/jwt", "Authorization", "Bearer " + issued.Access.Value);
            Assert.Equal(HttpStatusCode.OK, originalAccepted.StatusCode);
            using var rejected = await Send(validator, "/jwt", "Authorization", "Bearer " + refresh.Value);
            Assert.Equal(HttpStatusCode.Unauthorized, rejected.StatusCode);

            // A fresh issuer host with matching keys renews through HTTP without providers, a password or a previous access token.
            var restarted = CreateBuilder();
            clock.UtcNow = start.AddSeconds(2);
            restarted.Services.AddSingleton<TimeProvider>(clock);
            restarted.AddXShell(new ServerConfiguration { Auth = new() { IdentityStore = PasswordLoginStore(),
                Login = new() { TokenIssuer = JwtIssuerDeclaration(accessPem, refresh: RefreshDeclaration(refreshPem)) } }, Endpoints = [LoginMount("/login")] });
            await using var renewedApp = restarted.Build();
            renewedApp.UseXShell();
            await renewedApp.StartAsync(cancellationToken);
            using var renewedClient = Client(renewedApp);
            using var renewal = await LoginPostAsync(renewedClient, "/login/refresh", JsonSerializer.Serialize(new { refreshToken = refresh.Value }));
            using var renewedDocument = await ReadLoginJson(renewal);
            Assert.Equal("tokens", Assert.Single(renewedDocument.RootElement.EnumerateObject()).Name);
            var renewed = renewedDocument.RootElement.GetProperty("tokens");
            var renewedAccess = ReadJwtHttpToken(renewed.GetProperty("access"));
            var originalRefresh = ReadJwtHttpToken(renewed.GetProperty("refresh"));
            Assert.Equal(refresh.Value, originalRefresh.Value);
            Assert.Equal(refresh.ExpiresAt, originalRefresh.ExpiresAt);
            Assert.NotEqual(issued.Access.Value, renewedAccess.Value);
            Assert.Equal(start.AddSeconds(2).AddMinutes(15), renewedAccess.ExpiresAt);
            using var renewedAccepted = await Send(validator, "/jwt", "Authorization", "Bearer " + renewedAccess.Value);
            Assert.Equal(HttpStatusCode.OK, renewedAccepted.StatusCode);
        }
        [Fact]
        public async Task JwtRefreshRevalidatesIdentityAndKeepsTheOriginalAbsoluteDeadline() {
            // Create a fixed-clock issuer backed by a mutable store to test eligibility and expiration without sleeping.
            using var accessKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            using var refreshKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            var clock = new JwtFixtureClock(new DateTimeOffset(2040, 3, 5, 12, 0, 0, TimeSpan.Zero));
            var original = new IdentityRecord("subject", true, [new("role", "stale"), new("amr", "mfa")]);
            var store = new JwtFixtureStore { Record = original };
            var builder = CreateBuilder();
            builder.Services.AddSingleton<TimeProvider>(clock);
            builder.Services.AddSingleton<IIdentityStore>(store);
            builder.AddXShell(new ServerConfiguration { Auth = new() { Login = new() {
                TokenIssuer = JwtIssuerDeclaration(accessKey.ExportECPrivateKeyPem(), refresh: RefreshDeclaration(refreshKey.ExportPkcs8PrivateKeyPem(), "1.00:00:00"))
            } } });
            await using var app = builder.Build();
            app.UseXShell();
            using var scope = app.Services.CreateScope();
            var issuer = scope.ServiceProvider.GetRequiredService<ITokenIssuer>();
            var login = new LoginResult(Credentials.CreateIdentityPrincipal("fixture", LocalIssuer, original)!);
            var cancellationToken = TestContext.Current.CancellationToken;
            var initial = await issuer.IssueAsync(login, cancellationToken);
            var refresh = Assert.IsType<Token>(initial.Refresh);
            Assert.Equal(clock.UtcNow.AddDays(1), refresh.ExpiresAt);

            // Expired access credentials need not be presented, and current roles replace the original authorization claims.
            clock.UtcNow = clock.UtcNow.AddHours(1);
            var current = new IdentityRecord("subject", true, [new("role", "writer"), new("role", "reader"), new("scope", "write"), new("aud", "forged"),
                new("amr", "mfa"), new("passwordVerifier", "private-fixture")]);
            store.Record = current;
            var renewed = Assert.IsType<TokenResult>(await issuer.RefreshAsync(refresh.Value, cancellationToken));
            var jwt = new JwtSecurityTokenHandler().ReadJwtToken(renewed.Access.Value);
            Assert.Equal(new[] { "writer", "reader" }, jwt.Claims.Where(claim => claim.Type == "role").Select(claim => claim.Value));
            Assert.Equal("write", Assert.Single(jwt.Claims, claim => claim.Type == "scope").Value);
            Assert.DoesNotContain(jwt.Claims, claim => claim.Value is "stale" or "mfa" or "forged" or "private-fixture");
            Assert.Equal(clock.UtcNow.AddMinutes(15), renewed.Access.ExpiresAt);
            Assert.Equal(refresh.Value, renewed.Refresh?.Value);
            Assert.Equal(refresh.ExpiresAt, renewed.Refresh?.ExpiresAt);

            // Revalidate availability, exact subject and issuer. Operational errors and cancellation propagate separately.
            foreach (var record in new[] { null, new IdentityRecord("subject", false, []), new IdentityRecord("different", true, []) }) {
                store.Record = record;
                Assert.Null(await issuer.RefreshAsync(refresh.Value, cancellationToken));
            }
            store.Record = current;
            store.Issuer = "https://different.example";
            Assert.Null(await issuer.RefreshAsync(refresh.Value, cancellationToken));
            store.Issuer = LocalIssuer;
            var outage = new InvalidOperationException("Store unavailable.");
            store.OnLookup = () => throw outage;
            Assert.Same(outage, await Assert.ThrowsAsync<InvalidOperationException>(async () => await issuer.RefreshAsync(refresh.Value, cancellationToken)));
            using var canceled = new CancellationTokenSource();
            store.OnLookup = canceled.Cancel;
            await Assert.ThrowsAnyAsync<OperationCanceledException>(async () => await issuer.RefreshAsync(refresh.Value, canceled.Token));
            await Assert.ThrowsAnyAsync<OperationCanceledException>(async () => await issuer.IssueAsync(login, canceled.Token));
            store.OnLookup = null;

            // Renew in the final second, then reach the deadline during a lookup and on subsequent calls.
            clock.UtcNow = refresh.ExpiresAt.AddMilliseconds(-250);
            var shortened = Assert.IsType<TokenResult>(await issuer.RefreshAsync(refresh.Value, cancellationToken));
            Assert.Equal(refresh.ExpiresAt, shortened.Access.ExpiresAt);
            Assert.Equal(refresh.ExpiresAt.UtcDateTime, new JwtSecurityTokenHandler().ReadJwtToken(shortened.Access.Value).ValidTo);
            Assert.Equal(refresh.ExpiresAt, shortened.Refresh?.ExpiresAt);
            Assert.Equal(refresh.Value, shortened.Refresh?.Value);
            store.OnLookup = () => clock.UtcNow = refresh.ExpiresAt;
            Assert.Null(await issuer.RefreshAsync(refresh.Value, cancellationToken));
            store.OnLookup = () => throw new InvalidOperationException("Expired input must not reach the store.");
            Assert.Null(await issuer.RefreshAsync(refresh.Value, cancellationToken));
            clock.UtcNow = refresh.ExpiresAt.AddSeconds(1);
            Assert.Null(await issuer.RefreshAsync(refresh.Value, cancellationToken));
        }
        [Fact]
        public async Task JwtRefreshRejectsCredentialsOutsideTheDedicatedProfileBeforeIdentityLookup() {
            // Admit none of the malformed or incorrectly scoped requests, even if signed by the refresh key.
            using var accessKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            using var refreshKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            using var wrongAlgorithm = ECDsa.Create(ECCurve.NamedCurves.nistP384);
            var start = new DateTimeOffset(2040, 3, 5, 12, 0, 0, TimeSpan.Zero);
            var builder = CreateBuilder();
            var store = new JwtFixtureStore { Record = new IdentityRecord("subject", true, []) };
            builder.Services.AddSingleton<TimeProvider>(new JwtFixtureClock(start));
            builder.Services.AddSingleton<IIdentityStore>(store);
            builder.AddXShell(new ServerConfiguration { Auth = new() { Login = new() {
                TokenIssuer = JwtIssuerDeclaration(accessKey.ExportPkcs8PrivateKeyPem(), refresh: RefreshDeclaration(refreshKey.ExportPkcs8PrivateKeyPem()))
            } } });
            await using var app = builder.Build();
            app.UseXShell();
            using var scope = app.Services.CreateScope();
            var issuer = scope.ServiceProvider.GetRequiredService<ITokenIssuer>();
            var cancellationToken = TestContext.Current.CancellationToken;
            var login = new LoginResult(Credentials.CreateIdentityPrincipal("fixture", LocalIssuer, store.Record)!);
            var issued = await issuer.IssueAsync(login, cancellationToken);
            store.OnLookup = () => throw new InvalidOperationException("Rejected input must not reach the store.");
            foreach (var value in new[] {
                "", "private-malformed-value", "e30.e30.invalid", new string('x', 4097), issued.Access.Value,
                CreateAccessFixture(accessKey, start.UtcDateTime, audience: RefreshAudience, type: RefreshType, keyId: RefreshKeyId),
                CreateAccessFixture(refreshKey, start.UtcDateTime, issuer: "https://wrong.example", audience: RefreshAudience, type: RefreshType, keyId: RefreshKeyId),
                CreateAccessFixture(refreshKey, start.UtcDateTime, audience: RefreshAudience + "/", type: RefreshType, keyId: RefreshKeyId),
                CreateAccessFixture(refreshKey, start.UtcDateTime, audience: RefreshAudience, type: "at+jwt", keyId: RefreshKeyId),
                CreateAccessFixture(refreshKey, start.UtcDateTime, audience: RefreshAudience, type: RefreshType, keyId: "wrong"),
                CreateAccessFixture(refreshKey, start.UtcDateTime, audience: RefreshAudience, type: RefreshType, subject: " ", keyId: RefreshKeyId),
                CreateAccessFixture(refreshKey, start.UtcDateTime.AddSeconds(1), audience: RefreshAudience, type: RefreshType, keyId: RefreshKeyId),
                CreateAccessFixture(wrongAlgorithm, start.UtcDateTime, audience: RefreshAudience, type: RefreshType, keyId: RefreshKeyId, algorithm: "ES384"),
                CreateAccessFixture(null, start.UtcDateTime, audience: RefreshAudience, type: RefreshType, keyId: RefreshKeyId)
            }) {
                Assert.Null(await issuer.RefreshAsync(value, cancellationToken));
            }
        }
        [Theory]
        [InlineData("zero", ".lifetime")]
        [InlineData("fractional", ".lifetime")]
        [InlineData("long", ".lifetime")]
        [InlineData("short", ".lifetime")]
        [InlineData("audience", ".audience")]
        [InlineData("id", ".signing.keyId")]
        [InlineData("algorithm", ".signing.algorithm")]
        [InlineData("missing-signing", "")]
        [InlineData("missing-pem", "")]
        [InlineData("malformed", ".signing.privateKeyPem")]
        [InlineData("public-only", ".signing.privateKeyPem")]
        [InlineData("same-point", ".signing.privateKeyPem")]
        public async Task JwtRefreshStartupRejectsInvalidSettingsWithoutDisclosingKeyMaterial(string mode, string path) {
            // Exercise semantic validation and compare different PEM encodings of the same P-256 key.
            using var accessKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            using var refreshKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            var builder = CreateBuilder();
            var pem = mode switch {
                "malformed" => "private-refresh-fixture", "public-only" => refreshKey.ExportSubjectPublicKeyInfoPem(),
                "same-point" => accessKey.ExportECPrivateKeyPem(), _ => refreshKey.ExportPkcs8PrivateKeyPem()
            };
            var lifetime = mode switch {
                "zero" => "00:00:00", "fractional" => "7.00:00:00.5000000", "long" => "30.00:00:01", "short" => "00:14:59", _ => "30.00:00:00"
            };
            var refresh = RefreshDeclaration(pem, lifetime, mode == "audience" ? Audience : RefreshAudience,
                mode == "id" ? AccessKeyId : RefreshKeyId, mode == "algorithm" ? "ES384" : "ES256");
            if (mode == "missing-signing") refresh.Remove("signing");
            if (mode == "missing-pem") refresh["signing"] = new { keyId = RefreshKeyId, algorithm = "ES256" };
            var error = await Record.ExceptionAsync(async () => {
                builder.AddXShell(new ServerConfiguration { Auth = new() { IdentityStore = PasswordLoginStore(), Login = new() {
                    TokenIssuer = JwtIssuerDeclaration(accessKey.ExportPkcs8PrivateKeyPem(), refresh: refresh)
                } } });
                await using var app = builder.Build();
                app.UseXShell();
            });
            var diagnostic = Assert.IsType<ServerConfigurationException>(error);
            Assert.Contains(path.Length == 0 ? "auth.login.tokenIssuer.options" : "auth.login.tokenIssuer.options.refresh" + path, diagnostic.Message);
            Assert.DoesNotContain("private-refresh-fixture", diagnostic.ToString());
            Assert.DoesNotContain("BEGIN", diagnostic.ToString());
        }

        // methods private
        private static Token ReadJwtHttpToken(JsonElement token) {
            // Read the generic wire contract before checking the JWT-specific payload in the issuer tests.
            return new Token(token.GetProperty("value").GetString()!, token.GetProperty("expiresAt").GetDateTimeOffset());
        }
        private static Dictionary<string, object> RefreshDeclaration(string pem, string? lifetime = null, string audience = RefreshAudience,
            string keyId = RefreshKeyId, string algorithm = "ES256") {
            // Keep private material in ephemeral test declarations and allow the native default lifetime.
            var options = new Dictionary<string, object> { ["audience"] = audience, ["signing"] = new { keyId, algorithm, privateKeyPem = pem } };
            if (lifetime != null) options["lifetime"] = lifetime;
            return options;
        }
    }
}
