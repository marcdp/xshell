using System.Net;
using System.Security.Claims;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.IdentityStore;
using DProjects.XShell.Services.Auth.Login;
using DProjects.XShell.Services.Auth.Passwords;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace DProjects.XShell.Test {

    // Checks the built-in password workflow, trusted identity projection, and shared verification budget.
    public sealed partial class ServerSecurityTests {

        // inner classes
        private sealed class BlockingPasswordValidator : IPasswordValidator {
            internal TaskCompletionSource<CancellationToken> Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

            public async ValueTask<IdentityRecord?> ValidateAsync(string subject, string password, CancellationToken cancellationToken) {
                // Observe the forwarded token, then wait for the caller to cancel the exchange.
                Started.TrySetResult(cancellationToken);
                await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
                return null;
            }
        }

        // fields
        private const string LoginSubject = "mémber";
        private const string LoginPassword = " fixture:密碼 ";
        private static readonly string LoginHash = PasswordValidator.HashPassword(LoginPassword);

        // methods
        [Fact]
        public async Task PasswordLoginProviderDiscoversAndAuthenticatesAcrossScopes() {
            // Configure two named providers with a real local store and no HTTP authentication schemes.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration { Auth = new() {
                IdentityStore = PasswordLoginStore(),
                Login = new() { Providers = new() { ["local"] = PasswordLoginDeclaration("Local"), ["staff"] = PasswordLoginDeclaration("Staff") } }
            } });
            await using var app = builder.Build();
            app.UseXShell();
            Assert.Null(app.Services.GetService<IAuthenticationSchemeProvider>());
            var cancellationToken = TestContext.Current.CancellationToken;
            await using var first = app.Services.CreateAsyncScope();
            var catalog = first.ServiceProvider.GetRequiredService<LoginProviders>();
            Assert.Equal(new[] { "local", "staff" }, catalog.Providers.Select(item => item.Id));
            Assert.Equal(new[] { "Local", "Staff" }, catalog.Providers.Select(item => item.Label));
            var local = Assert.IsType<PasswordLoginProvider>(catalog.Get("local"));
            Assert.Same(local, catalog.Get("local"));
            Assert.NotSame(local, catalog.Get("staff"));

            // Both initial forms expose the same schema with limits taken from the shared validator.
            var form = await local.RequestAsync(new LoginRequest(), cancellationToken);
            var emptyObject = await local.RequestAsync(new LoginRequest(JsonSerializer.SerializeToElement(new { })), cancellationToken);
            Assert.Equal(LoginStatus.Challenge, form.Status);
            Assert.Equal(LoginStatus.Challenge, emptyObject.Status);
            Assert.Null(form.Transaction);
            Assert.Null(emptyObject.Transaction);
            Assert.Null(form.Data);
            Assert.Null(form.Result);
            Assert.Equal(LoginChallenge.Form, form.Challenge!.Type);
            Assert.Null(form.Challenge.Data);
            var schema = form.Challenge.Schema!.Value;
            Assert.True(JsonElement.DeepEquals(schema, emptyObject.Challenge!.Schema!.Value));
            Assert.Equal("object", schema.GetProperty("type").GetString());
            Assert.False(schema.GetProperty("additionalProperties").GetBoolean());
            Assert.Equal(new[] { "username", "password" }, schema.GetProperty("required").EnumerateArray().Select(value => value.GetString()));
            var fields = schema.GetProperty("properties");
            Assert.Equal(2, fields.GetPropertyCount());
            foreach (var (name, title, limit) in new[] {
                ("username", "Username", PasswordValidator.MaxSubjectLength), ("password", "Password", PasswordValidator.MaxPasswordLength)
            }) {
                var field = fields.GetProperty(name);
                Assert.Equal("string", field.GetProperty("type").GetString());
                Assert.Equal(title, field.GetProperty("title").GetString());
                Assert.Equal(1, field.GetProperty("minLength").GetInt32());
                Assert.Equal(limit, field.GetProperty("maxLength").GetInt32());
            }
            Assert.True(fields.GetProperty("password").GetProperty("writeOnly").GetBoolean());

            // Submit credentials in another scope and to a provider that never issued a challenge.
            await using var second = app.Services.CreateAsyncScope();
            var submit = second.ServiceProvider.GetRequiredService<LoginProviders>();
            Assert.NotSame(local, submit.Get("local"));
            foreach (var id in new[] { "local", "staff" }) {
                var provider = Assert.IsType<PasswordLoginProvider>(submit.Get(id));
                var success = await provider.RequestAsync(PasswordLoginRequest(LoginSubject, LoginPassword), cancellationToken);
                Assert.Equal(LoginStatus.Success, success.Status);
                Assert.Null(success.Challenge);
                Assert.Null(success.Transaction);
                Assert.Null(success.Data);
                var identity = Assert.IsType<ClaimsIdentity>(Assert.Single(success.Result!.Principal.Identities));
                Assert.True(identity.IsAuthenticated);
                Assert.Equal(id, identity.AuthenticationType);
                Assert.Equal("Fixture Member", identity.Name);
                Assert.True(success.Result.Principal.IsInRole("member"));
                Assert.Equal(new (string, string)[] { ("iss", LocalIssuer), ("sub", LoginSubject), ("name", "Fixture Member"),
                    ("role", "member"), ("scope", "read"), ("scope", "read"), ("scope", "write") }, identity.Claims.Select(claim => (claim.Type, claim.Value)));
                Assert.All(identity.Claims, claim => Assert.Equal(LocalIssuer, claim.Issuer));

                // Principal data, credentials, and verifiers stay server-side even if a response is serialized.
                var json = JsonSerializer.SerializeToElement(success, JsonSerializerOptions.Web);
                Assert.False(json.TryGetProperty("result", out _));
                Assert.DoesNotContain("Fixture Member", json.GetRawText());
                Assert.DoesNotContain(LocalIssuer, json.GetRawText());
                Assert.DoesNotContain("fixture:", json.GetRawText());
                Assert.DoesNotContain(LoginHash, json.GetRawText());
            }
        }
        [Fact]
        public async Task PasswordLoginProviderReturnsOneFailureForInvalidCredentials() {
            // Exercise the real validator with an isolated budget and a variety of private account states.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration { Auth = new() {
                IdentityStore = PasswordLoginStore(), Login = new() { Providers = new() { ["local"] = PasswordLoginDeclaration("Local") } }
            } });
            await using var app = builder.Build();
            app.UseXShell();
            await using var scope = app.Services.CreateAsyncScope();
            var provider = scope.ServiceProvider.GetRequiredKeyedService<ILoginProvider>("local");
            foreach (var (subject, password) in new[] { (LoginSubject, "incorrect"), ("Mémber", LoginPassword), ("unknown", LoginPassword),
                ("disabled", LoginPassword), ("no-password", LoginPassword), (LoginSubject, LoginPassword.Trim()), ("me\u0301mber", LoginPassword) }) {
                AssertPasswordLoginFailure(await provider.RequestAsync(PasswordLoginRequest(subject, password), TestContext.Current.CancellationToken));
            }
        }
        [Fact]
        public async Task PasswordLoginProviderRejectsInvalidInputBeforeVerification() {
            // Inspect the credential source to verify malformed payloads never trigger password work.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration { Auth = new() {
                IdentityStore = new() { Handler = typeof(BasicStoreRegistrar).AssemblyQualifiedName!, Options = JsonSerializer.SerializeToElement(new { }) },
                Login = new() { Providers = new() { ["local"] = PasswordLoginDeclaration("Local") } }
            } });
            await using var app = builder.Build();
            app.UseXShell();
            await using var scope = app.Services.CreateAsyncScope();
            var provider = scope.ServiceProvider.GetRequiredKeyedService<ILoginProvider>("local");
            var cancellationToken = TestContext.Current.CancellationToken;
            foreach (var json in new[] { """{"username":"member"}""", """{"password":"secret"}""", """{"username":null,"password":"secret"}""",
                """{"username":"member","password":null}""", """{"username":1,"password":"secret"}""", """{"username":"member","password":[]}""",
                """{"Username":"member","password":"secret"}""", """{"username":"member","username":"member"}""",
                """{"username":"member","password":"secret","pass\u0077ord":"duplicate"}""", """{"username":"member","password":"\ud800"}""" }) {
                using var document = JsonDocument.Parse(json);
                AssertPasswordLoginFailure(await provider.RequestAsync(new LoginRequest(document.RootElement), cancellationToken));
            }
            var spoof = JsonSerializer.SerializeToElement(new { username = BasicSubject, password = BasicPassword, role = "admin", iss = "spoof" });
            AssertPasswordLoginFailure(await provider.RequestAsync(new LoginRequest(spoof), cancellationToken));
            foreach (var request in new[] { PasswordLoginRequest("", BasicPassword), PasswordLoginRequest(new string('u', PasswordValidator.MaxSubjectLength + 1), BasicPassword),
                PasswordLoginRequest("member:", BasicPassword), PasswordLoginRequest(" member", BasicPassword), PasswordLoginRequest("mem\0ber", BasicPassword),
                PasswordLoginRequest(BasicSubject, ""), PasswordLoginRequest(BasicSubject, new string('p', PasswordValidator.MaxPasswordLength + 1)),
                PasswordLoginRequest(BasicSubject, "line\nfeed"), new LoginRequest(transaction: ""),
                PasswordLoginRequest(BasicSubject, BasicPassword, "transaction") }) {
                AssertPasswordLoginFailure(await provider.RequestAsync(request, cancellationToken));
            }
            var state = app.Services.GetRequiredService<BasicStoreState>();
            Assert.Equal(0, state.Lookups);
            var valid = await provider.RequestAsync(PasswordLoginRequest(BasicSubject, BasicPassword), cancellationToken);
            Assert.Equal(LoginStatus.Success, valid.Status);
            Assert.Equal(1, state.Lookups);
            state.Unavailable = true;
            AssertPasswordLoginFailure(await provider.RequestAsync(PasswordLoginRequest(BasicSubject, BasicPassword), cancellationToken));
        }
        [Fact]
        public async Task PasswordLoginProviderPropagatesInFlightCancellation() {
            // Cancel during verification after confirming that the validator received the caller's token.
            var builder = CreateBuilder();
            var validator = new BlockingPasswordValidator();
            builder.Services.AddSingleton<IPasswordValidator>(validator);
            builder.AddXShell(new ServerConfiguration { Auth = new() {
                IdentityStore = PasswordLoginStore(), Login = new() { Providers = new() { ["local"] = PasswordLoginDeclaration("Local") } }
            } });
            await using var app = builder.Build();
            app.UseXShell();
            await using var scope = app.Services.CreateAsyncScope();
            var provider = scope.ServiceProvider.GetRequiredKeyedService<ILoginProvider>("local");
            using var cancellation = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
            var pending = provider.RequestAsync(PasswordLoginRequest(LoginSubject, LoginPassword), cancellation.Token).AsTask();
            try {
                Assert.Equal(cancellation.Token, await validator.Started.Task.WaitAsync(TimeSpan.FromSeconds(5), cancellation.Token));
            } finally {
                await cancellation.CancelAsync();
            }
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pending);
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => provider.RequestAsync(new LoginRequest(), cancellation.Token).AsTask());
        }
        [Theory]
        [InlineData(null, false, "IIdentityStore")]
        [InlineData(typeof(StoreOnlyRegistrar), false, "IPasswordCredentialSource")]
        [InlineData(typeof(BasicStoreRegistrar), true, "IPasswordValidator")]
        public async Task PasswordLoginProviderRequiresPasswordServicesBeforeListening(Type? registrarType, bool removeValidator, string dependency) {
            // Exercise missing dependencies against the final service registrations before the host starts.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration { Auth = new() {
                IdentityStore = registrarType == null ? null! : new() { Handler = registrarType.AssemblyQualifiedName!, Options = JsonSerializer.SerializeToElement(new { }) },
                Login = new() { Providers = new() { ["local"] = PasswordLoginDeclaration("Local") } }
            } });
            if (removeValidator) builder.Services.RemoveAll<IPasswordValidator>();
            await using var app = builder.Build();
            var error = Assert.Throws<ServerConfigurationException>(app.UseXShell);
            Assert.Contains("auth.login.providers.local.options", error.Message);
            Assert.Contains(dependency, error.Message);
        }
        [Fact]
        public void PasswordLoginProviderRejectsUnsupportedOptionsWithoutEchoingThem() {
            // Use the ordinary registrar binder and preserve its private-option diagnostics.
            var builder = CreateBuilder();
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration { Auth = new() {
                Login = new() { Providers = new() { ["local"] = PasswordLoginDeclaration("Local", new { privateKey = "private-value" }) } }
            } }));
            Assert.Contains("auth.login.providers.local.options", error.Message);
            Assert.DoesNotContain("privateKey", error.Message);
            Assert.DoesNotContain("private-value", error.Message);
        }
        [Fact]
        public async Task PasswordLoginProviderAndHttpBasicShareOnePasswordBudget() {
            // Hold three Basic attempts and one interactive attempt inside the shared credential source.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    IdentityStore = new() { Handler = typeof(BasicStoreRegistrar).AssemblyQualifiedName!, Options = JsonSerializer.SerializeToElement(new { }) },
                    Login = new() { Providers = new() { ["local"] = PasswordLoginDeclaration("Local") } },
                    Authentication = new() { Schemes = new() { ["basic"] = BasicScheme() } },
                    Authorization = new() { Policies = new() { ["basic"] = new() { Schemes = ["basic"] } } }
                },
                Endpoints = [MeMount("/basic", "basic", new { claims = new[] { "name" } })]
            });
            Assert.Single(builder.Services, descriptor => descriptor.ServiceType == typeof(PasswordValidator.Budget));
            Assert.Single(builder.Services, descriptor => descriptor.ServiceType == typeof(IPasswordValidator));
            await using var app = builder.Build();
            app.UseXShell();
            var cancellationToken = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellationToken);
            using var client = Client(app);
            var state = app.Services.GetRequiredService<BasicStoreState>();
            var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            state.Hold = gate;
            var header = BasicHeader(BasicSubject, BasicPassword);
            var credentials = PasswordLoginRequest(BasicSubject, BasicPassword);
            await using var first = app.Services.CreateAsyncScope();
            var basicAttempts = Enumerable.Range(0, 3).Select(_ => Send(client, "/basic", "Authorization", header)).ToArray();
            var loginAttempt = first.ServiceProvider.GetRequiredKeyedService<ILoginProvider>("local").RequestAsync(credentials, cancellationToken).AsTask();
            try {
                await state.Saturated.Task.WaitAsync(TimeSpan.FromSeconds(5), cancellationToken);

                // Both entry points must reject another attempt while those four slots are held.
                using var excessCancellation = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                excessCancellation.CancelAfter(TimeSpan.FromSeconds(5));
                await using var second = app.Services.CreateAsyncScope();
                var provider = second.ServiceProvider.GetRequiredKeyedService<ILoginProvider>("local");
                AssertPasswordLoginFailure(await provider.RequestAsync(credentials, excessCancellation.Token));
                using var request = new HttpRequestMessage(HttpMethod.Get, "/basic");
                request.Headers.TryAddWithoutValidation("Authorization", header);
                using var excess = await client.SendAsync(request, excessCancellation.Token);
                Assert.Equal(HttpStatusCode.Unauthorized, excess.StatusCode);
                Assert.Equal(4, state.Lookups);
            } finally {
                gate.TrySetResult();
                Assert.Equal(LoginStatus.Success, (await loginAttempt).Status);
                foreach (var response in await Task.WhenAll(basicAttempts)) {
                    using (response) Assert.Equal(HttpStatusCode.OK, response.StatusCode);
                }
            }
        }

        // methods private
        private static ServerConfiguration.LoginProvider PasswordLoginDeclaration(string label, object? options = null) {
            // Use the documented built-in handler name and the ordinary Login Provider declaration.
            return new() { Label = label, Description = "Fixture password login", Handler = typeof(PasswordLoginProviderRegistrar).FullName!,
                Options = JsonSerializer.SerializeToElement(options ?? new { }) };
        }
        private static ServerConfiguration.IdentityStoreOptions PasswordLoginStore() {
            // Enroll test identities with an authoritative issuer, repeated claims, and different credential states.
            return JsonStore(new { issuer = LocalIssuer, identities = new Dictionary<string, object> {
                [LoginSubject] = new { enabled = true, claims = Claims("Fixture Member", "member", "read", "read", "write"),
                    credentials = new { password = new { hash = LoginHash } } },
                ["disabled"] = new { enabled = false, credentials = new { password = new { hash = LoginHash } } },
                ["no-password"] = new { enabled = true }
            } });
        }
        private static LoginRequest PasswordLoginRequest(string username, string password, string? transaction = null) {
            // Model a programmatic submission with exact fixture values.
            return new LoginRequest(JsonSerializer.SerializeToElement(new { username, password }), transaction);
        }
        private static void AssertPasswordLoginFailure(LoginResponse response) {
            // All rejected exchanges expose the same safe message and no private payload.
            Assert.Equal(LoginStatus.Failure, response.Status);
            Assert.Equal("Sign-in failed.", response.Message);
            Assert.Null(response.Challenge);
            Assert.Null(response.Transaction);
            Assert.Null(response.Data);
            Assert.Null(response.Result);
        }
    }
}
