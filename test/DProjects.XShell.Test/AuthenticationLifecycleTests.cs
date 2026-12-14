using System.IdentityModel.Tokens.Jwt;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Services.Auth.IdentityStore;
using DProjects.XShell.Services.Auth.Passwords;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    // Verifies the configured interactive login, request authentication and renewal lifecycle over HTTP.
    public sealed partial class ServerSecurityTests {

        // inner classes
        private sealed class LifecyclePasswordSource : IPasswordCredentialSource {
            public PasswordCredential Credential { get; set; } = new(LoginHash);

            public ValueTask<PasswordCredential?> FindAsync(string subject, CancellationToken cancellationToken) {
                // Use the current verifier for the enrolled test subject.
                cancellationToken.ThrowIfCancellationRequested();
                return ValueTask.FromResult(subject == LoginSubject ? Credential : null);
            }
        }

        // methods
        [Fact]
        public async Task ServerAuthenticationLifecycleUsesCurrentCredentialsAndExclusiveDeadlinesOverHttp() {
            // Use the real configured JSON store, password provider, independent JWT signing profiles and native Bearer policy.
            using var accessKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            using var refreshKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            var start = new DateTimeOffset(2040, 3, 5, 12, 0, 0, TimeSpan.Zero);
            var clock = new JwtFixtureClock(start);
            var builder = CreateBuilder();
            builder.Services.AddSingleton<TimeProvider>(clock);
            builder.AddXShell(LifecycleConfiguration(accessKey, refreshKey, PasswordLoginStore()));
            await using var app = builder.Build();
            var batchArrivals = 0;
            var batchReady = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            app.Use(async (context, next) => {
                // Release the concurrent refresh requests together without changing the route or admission settings.
                if (context.Request.Headers.ContainsKey("X-Test-Batch")) {
                    if (Interlocked.Increment(ref batchArrivals) == 4) batchReady.TrySetResult();
                    await batchReady.Task.WaitAsync(TimeSpan.FromSeconds(5), context.RequestAborted);
                }
                await next(context);
            });
            app.UseXShell();
            var cancellationToken = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellationToken);
            using var client = Client(app);
            using var discovery = await Send(client, "/login/providers");
            using var catalog = await ReadLoginJson(discovery);
            Assert.Equal("local", Assert.Single(catalog.RootElement.EnumerateArray()).GetProperty("id").GetString());
            using var challenge = await LoginPostAsync(client, "/login/providers/local", "{}");
            using var details = await ReadLoginJson(challenge);
            Assert.Equal("challenge", details.RootElement.GetProperty("status").GetString());
            var form = details.RootElement.GetProperty("challenge");
            Assert.Equal("form", form.GetProperty("type").GetString());
            Assert.True(form.GetProperty("schema").GetProperty("properties").GetProperty("password").GetProperty("writeOnly").GetBoolean());
            var initial = await LoginForLifecycleAsync(client, LoginPassword);
            var access = ReadJwtHttpToken(initial.GetProperty("access"));
            var refresh = ReadJwtHttpToken(initial.GetProperty("refresh"));
            Assert.Equal(start.AddSeconds(10), access.ExpiresAt);
            Assert.Equal(start.AddSeconds(30), refresh.ExpiresAt);
            clock.UtcNow = start.AddTicks(-1);
            using var notYetValid = await Send(client, "/me", "Authorization", "Bearer " + access.Value);
            Assert.Equal(HttpStatusCode.Unauthorized, notYetValid.StatusCode);
            clock.UtcNow = start;
            await AssertLifecycleAccessAsync(client, access.Value, access.ExpiresAt.UtcDateTime);
            using var denied = await Send(client, "/admin", "Authorization", "Bearer " + access.Value);
            Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
            using var wrongPurpose = await Send(client, "/me", "Authorization", "Bearer " + refresh.Value);
            Assert.Equal(HttpStatusCode.Unauthorized, wrongPurpose.StatusCode);

            // Simultaneous stateless renewals keep the original refresh credential and produce distinct access tokens.
            clock.UtcNow = start.AddSeconds(5);
            var renewed = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => RenewInBatchAsync()));
            var handler = new JwtSecurityTokenHandler();
            Assert.Equal(4, renewed.Select(item => handler.ReadJwtToken(item).Id).Distinct(StringComparer.Ordinal).Count());
            foreach (var value in renewed) await AssertLifecycleAccessAsync(client, value, start.UtcDateTime.AddSeconds(15));

            // Native JWT Bearer rejects exactly at access expiry, and renewal rejects exactly at its own absolute deadline.
            clock.UtcNow = start.AddSeconds(15).AddTicks(-1);
            using var lastValid = await Send(client, "/protected", "Authorization", "Bearer " + renewed[0]);
            Assert.Equal(HttpStatusCode.OK, lastValid.StatusCode);
            clock.UtcNow = start.AddSeconds(15);
            using var expiredAccess = await Send(client, "/me", "Authorization", "Bearer " + renewed[0]);
            Assert.Equal(HttpStatusCode.Unauthorized, expiredAccess.StatusCode);
            clock.UtcNow = refresh.ExpiresAt;
            using var expiredRefresh = await RefreshForLifecycleAsync(client, refresh.Value);
            AssertLoginHttpStatus(expiredRefresh, HttpStatusCode.Unauthorized);
            Assert.Empty(expiredRefresh.Headers.WwwAuthenticate);
            clock.UtcNow = refresh.ExpiresAt.AddTicks(1);
            using var afterDeadline = await RefreshForLifecycleAsync(client, refresh.Value);
            AssertLoginHttpStatus(afterDeadline, HttpStatusCode.Unauthorized);
            var nextLogin = await LoginForLifecycleAsync(client, LoginPassword);
            var nextAccess = ReadJwtHttpToken(nextLogin.GetProperty("access"));
            await AssertLifecycleAccessAsync(client, nextAccess.Value, nextAccess.ExpiresAt.UtcDateTime);

            async Task<string> RenewInBatchAsync() {
                // Submit the same refresh credential in separate requests and inspect the complete public response.
                using var request = new HttpRequestMessage(HttpMethod.Post, "/login/refresh") {
                    Content = new StringContent(JsonSerializer.Serialize(new { refreshToken = refresh.Value }), Encoding.UTF8, "application/json")
                };
                request.Headers.Add("X-Test-Batch", "true");
                using var response = await client.SendAsync(request, cancellationToken);
                using var body = await ReadLoginJson(response);
                var tokens = body.RootElement.GetProperty("tokens");
                var returned = ReadJwtHttpToken(tokens.GetProperty("refresh"));
                Assert.Equal(refresh.Value, returned.Value);
                Assert.Equal(refresh.ExpiresAt, returned.ExpiresAt);
                var current = ReadJwtHttpToken(tokens.GetProperty("access"));
                Assert.Equal(start.AddSeconds(15), current.ExpiresAt);
                return current.Value;
            }
        }
        [Fact]
        public async Task ServerAuthenticationRevalidatesIdentityAndPasswordWithoutRetiringIssuedAccessTokens() {
            // Change the verifier and the authoritative identity while real providers and JWT schemes keep serving requests.
            using var accessKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            using var refreshKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            var clock = new JwtFixtureClock(new DateTimeOffset(2040, 3, 5, 12, 0, 0, TimeSpan.Zero));
            var initialRecord = new IdentityRecord(LoginSubject, true, [
                new("name", "Fixture Member"), new("role", "member"), new("scope", "read"), new("scope", "read"), new("scope", "write")
            ]);
            var store = new JwtFixtureStore { Record = initialRecord };
            var passwords = new LifecyclePasswordSource();
            var builder = CreateBuilder();
            builder.Services.AddSingleton<TimeProvider>(clock);
            builder.Services.AddSingleton<IIdentityStore>(store);
            builder.Services.AddSingleton<IPasswordCredentialSource>(passwords);
            builder.AddXShell(LifecycleConfiguration(accessKey, refreshKey));
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);
            var tokens = await LoginForLifecycleAsync(client, LoginPassword);
            var oldAccess = ReadJwtHttpToken(tokens.GetProperty("access"));
            var refreshValue = ReadJwtHttpToken(tokens.GetProperty("refresh")).Value;

            // Password changes affect new authentication immediately and leave existing stateless refresh eligibility intact.
            const string changedPassword = "Changed fixture password!";
            passwords.Credential = new PasswordCredential(PasswordValidator.HashPassword(changedPassword));
            using var rejectedLogin = await LoginPostAsync(client, "/login/providers/local", LifecyclePasswordBody(LoginPassword));
            using var rejection = await ReadLoginJson(rejectedLogin);
            Assert.Equal("failure", rejection.RootElement.GetProperty("status").GetString());
            await LoginForLifecycleAsync(client, changedPassword);
            var updated = new IdentityRecord(LoginSubject, true, [new("name", "New name"), new("scope", "read"), new("role", "reader")]);
            store.Record = updated;
            using var renewedResponse = await RefreshForLifecycleAsync(client, refreshValue);
            using var renewal = await ReadLoginJson(renewedResponse);
            var renewedAccess = ReadJwtHttpToken(renewal.RootElement.GetProperty("tokens").GetProperty("access"));
            using var identityResponse = await Send(client, "/me", "Authorization", "Bearer " + renewedAccess.Value);
            using var identity = await ReadIdentity(identityResponse);
            AssertIdentity(identity.RootElement, LocalIssuer, LoginSubject, renewedAccess.ExpiresAt.UtcDateTime, ("name", "New name"), ("scope", "read"));
            using var newDenied = await Send(client, "/protected", "Authorization", "Bearer " + renewedAccess.Value);
            Assert.Equal(HttpStatusCode.Forbidden, newDenied.StatusCode);

            // Disabled or removed accounts and changed issuer trust block renewal without reinterpreting previously issued access.
            foreach (var record in new[] { new IdentityRecord(LoginSubject, false, []), null }) {
                store.Record = record;
                using var rejected = await RefreshForLifecycleAsync(client, refreshValue);
                AssertLoginHttpStatus(rejected, HttpStatusCode.Unauthorized);
                using var unavailable = await LoginPostAsync(client, "/login/providers/local", LifecyclePasswordBody(changedPassword));
                using var problem = await ReadLoginJson(unavailable);
                Assert.Equal("failure", problem.RootElement.GetProperty("status").GetString());
            }
            store.Record = updated;
            store.Issuer = "https://different.example";
            using var wrongIssuer = await RefreshForLifecycleAsync(client, refreshValue);
            AssertLoginHttpStatus(wrongIssuer, HttpStatusCode.Unauthorized);
            await AssertLifecycleAccessAsync(client, oldAccess.Value, oldAccess.ExpiresAt.UtcDateTime);
        }

        // methods private
        private static ServerConfiguration LifecycleConfiguration(ECDsa access, ECDsa refresh, ServerConfiguration.IdentityStoreOptions? store = null) {
            // Declare the complete flow with separate principal-based policies for identity and resource access.
            var auth = new ServerConfiguration.AuthOptions {
                Login = new() {
                    Providers = new() { ["local"] = PasswordLoginDeclaration("Local") },
                    TokenIssuer = JwtIssuerDeclaration(access.ExportPkcs8PrivateKeyPem(), lifetime: "00:00:10",
                        refresh: RefreshDeclaration(refresh.ExportPkcs8PrivateKeyPem(), "00:00:30"))
                },
                Authentication = new() { Schemes = new() { ["jwt"] = Scheme<JwtBearerAuthentication>(new {
                    issuer = LocalIssuer, audience = Audience,
                    verification = new { algorithm = "ES256", keyId = AccessKeyId, publicKeyPem = access.ExportSubjectPublicKeyInfoPem() }
                }) } },
                Authorization = new() { Policies = new() {
                    ["identity"] = new() { Schemes = ["jwt"] },
                    ["member"] = new() { Schemes = ["jwt"], Roles = ["member"], Claims = [new() { Type = "scope", Values = ["write"] }] },
                    ["admin"] = new() { Schemes = ["jwt"], Roles = ["admin"] }
                } }
            };
            return new ServerConfiguration {
                Auth = store == null ? auth : new() {
                    IdentityStore = store, Login = auth.Login!, Authentication = auth.Authentication, Authorization = auth.Authorization
                },
                Endpoints = [LoginMount("/login", openApi: true), MeMount("/me", "identity", new { claims = new[] { "name", "scope" } }, openApi: true)],
                Middlewares = [Mount("/protected", "member"), Mount("/admin", "admin")]
            };
        }
        private static async Task<JsonElement> LoginForLifecycleAsync(HttpClient client, string password) {
            // Return the credential set from a successful password exchange.
            using var response = await LoginPostAsync(client, "/login/providers/local", LifecyclePasswordBody(password));
            using var body = await ReadLoginJson(response);
            Assert.Equal("success", body.RootElement.GetProperty("status").GetString());
            return body.RootElement.GetProperty("tokens").Clone();
        }
        private static string LifecyclePasswordBody(string password) {
            // Serialize the same provider input a client submits after the form challenge.
            return JsonSerializer.Serialize(new { data = new { username = LoginSubject, password } });
        }
        private static Task<HttpResponseMessage> RefreshForLifecycleAsync(HttpClient client, string refreshToken) {
            // Perform renewal without an Authorization header or an interactive request.
            return LoginPostAsync(client, "/login/refresh", JsonSerializer.Serialize(new { refreshToken }));
        }
        private static async Task AssertLifecycleAccessAsync(HttpClient client, string access, DateTime expiration) {
            // Compare MeEndpoint's allowlist and native authentication ticket expiry with the authorized resource.
            using var response = await Send(client, "/me", "Authorization", "Bearer " + access);
            using var identity = await ReadIdentity(response);
            AssertIdentity(identity.RootElement, LocalIssuer, LoginSubject, expiration,
                ("name", "Fixture Member"), ("scope", "read"), ("scope", "read"), ("scope", "write"));
            using var authorized = await Send(client, "/protected", "Authorization", "Bearer " + access);
            Assert.Equal(HttpStatusCode.OK, authorized.StatusCode);
        }
    }
}
