using System.Buffers.Binary;
using System.Net;
using System.Text;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Services.Auth.IdentityStore;
using DProjects.XShell.Services.Auth.Passwords;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    // Checks Basic authentication transport validation, password verification, and integration with the identity store.
    public sealed partial class ServerSecurityTests {

        // inner classes
        public sealed class BasicStoreRegistrar : IIdentityStoreRegistrar {
            public void Register(IServiceCollection services, RegistrarOptions options) {
                // Install the fixture service using the same registration surface as a configured application.
                services.AddSingleton<BasicStoreState>();
                services.AddScoped<IIdentityStore, BasicStore>();
                services.AddScoped<IPasswordCredentialSource, BasicStore>();
            }
        }

        private sealed class BasicStoreState {
            internal volatile IdentityRecord Identity = new(BasicSubject, true, [new("name", "Original")]);
            internal volatile TaskCompletionSource? Hold;
            internal readonly TaskCompletionSource Saturated = new(TaskCreationOptions.RunContinuationsAsynchronously);
            internal volatile bool Unavailable;
            internal int Lookups;
        }

        private sealed class BasicStore(BasicStoreState state) : IIdentityStore, IPasswordCredentialSource {
            public string Issuer => LocalIssuer;

            async ValueTask<IdentityRecord?> IIdentityStore.FindAsync(string subject, CancellationToken cancellationToken) {
                // Resolve the subject from the store while honoring request cancellation.
                await Task.Yield();
                cancellationToken.ThrowIfCancellationRequested();
                return subject == state.Identity.Subject ? state.Identity : null;
            }
            async ValueTask<PasswordCredential?> IPasswordCredentialSource.FindAsync(string subject, CancellationToken cancellationToken) {
                // Resolve the subject from the store while honoring request cancellation.
                if (Interlocked.Increment(ref state.Lookups) == 4) state.Saturated.TrySetResult();
                if (state.Hold is { } hold) await hold.Task.WaitAsync(cancellationToken);
                await Task.Yield();
                if (state.Unavailable) throw new InvalidOperationException("private-provider-marker");
                return subject == BasicSubject ? new PasswordCredential(BasicHash) : null;
            }
        }

        // fields
        private const string BasicSubject = "équipe";
        private const string BasicPassword = "test:clé-密碼";
        private static readonly string BasicHash = PasswordValidator.HashPassword(BasicPassword);

        // methods
        [Fact]
        public async Task BasicAndApiKeyUseTheSameIdentityThroughIndependentPolicies() {
            // Enroll a UTF-8 username with both credential types and isolate policies and Basic realms.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    IdentityStore = JsonStore(new { issuer = LocalIssuer, identities = new Dictionary<string, object> {
                        [BasicSubject] = new { enabled = true, claims = (object[])[.. Claims("Local member", "admin", "view", "view", "edit"),
                            new { type = "internal", value = "basic-private-fixture" }], credentials = new {
                            password = new { hash = BasicHash }, apiKeys = new[] { new { id = "key", scheme = "api", secretHash = Hash(LocalKey) } }
                        } },
                        ["disabled"] = new { enabled = false, credentials = new { password = new { hash = BasicHash } } },
                        ["no-password"] = new { enabled = true }
                    } }),
                    Authentication = new() { Schemes = new() {
                        ["basic"] = BasicScheme(), ["other"] = BasicScheme(new { realm = "Private \"area\" \\ demo" }), ["api"] = StoredApiScheme()
                    } },
                    Authorization = new() { Policies = new() {
                        ["basic"] = new() { Schemes = ["basic"], Roles = ["admin"] }, ["api"] = new() { Schemes = ["api"], Roles = ["admin"] },
                        ["other"] = new() { Schemes = ["other"], Roles = ["missing-role"] }
                    } }
                },
                Middlewares = [Mount("/other", "other")],
                Endpoints = [
                    MeMount("/basic", "basic", new { claims = new[] { "name", "role", "scope", "hash", "password" } }, openApi: true),
                    MeMount("/api", "api", new { claims = new[] { "name", "role", "scope", "hash", "password" } }, openApi: true)
                ]
            });
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);

            var authorization = BasicHeader(BasicSubject, BasicPassword);
            using var basic = await Send(client, "/basic", "Authorization", authorization);
            using var basicIdentity = await ReadIdentity(basic);
            AssertIdentity(basicIdentity.RootElement, LocalIssuer, BasicSubject, null, ("name", "Local member"), ("role", "admin"),
                ("scope", "view"), ("scope", "view"), ("scope", "edit"));
            using var api = await Send(client, "/api", "X-API-Key", LocalKey);
            using var apiIdentity = await ReadIdentity(api);
            Assert.Equal(apiIdentity.RootElement.GetRawText(), basicIdentity.RootElement.GetRawText());
            Assert.DoesNotContain(BasicPassword, basicIdentity.RootElement.GetRawText());
            Assert.DoesNotContain(BasicHash, basicIdentity.RootElement.GetRawText());

            // Each document accepts only its own policy and describes only that policy's scheme.
            using var wrongDocumentKey = await Send(client, "/basic/openapi.json", "X-API-Key", LocalKey);
            await AssertRejected(wrongDocumentKey, HttpStatusCode.Unauthorized);
            using var basicDocument = await Send(client, "/basic/openapi.json", "Authorization", authorization);
            using var apiDocument = await Send(client, "/api/openapi.json", "X-API-Key", LocalKey);
            using var basicSpec = await ReadIdentity(basicDocument);
            using var apiSpec = await ReadIdentity(apiDocument);
            var basicScheme = Assert.Single(basicSpec.RootElement.GetProperty("components").GetProperty("securitySchemes").EnumerateObject());
            Assert.Equal("basic", basicScheme.Name);
            Assert.Equal("basic", basicScheme.Value.GetProperty("scheme").GetString());
            var apiScheme = Assert.Single(apiSpec.RootElement.GetProperty("components").GetProperty("securitySchemes").EnumerateObject());
            Assert.Equal("api", apiScheme.Name);
            Assert.Equal("X-API-Key", apiScheme.Value.GetProperty("name").GetString());

            // The same challenge covers absent and rejected credentials, while policy failure stays a forbid.
            foreach (var header in new[] { null, BasicHeader(BasicSubject, "wrong"), BasicHeader("Équipe", BasicPassword),
                BasicHeader("disabled", BasicPassword), BasicHeader("no-password", BasicPassword) }) {
                using var failed = await Send(client, "/basic", header == null ? null : "Authorization", header);
                await AssertRejected(failed, HttpStatusCode.Unauthorized);
                Assert.Equal("Basic realm=\"XShell\", charset=\"UTF-8\"", Assert.Single(failed.Headers.GetValues("WWW-Authenticate")));
            }
            using var otherChallenge = await Send(client, "/other");
            Assert.Equal("Basic realm=\"Private \\\"area\\\" \\\\ demo\", charset=\"UTF-8\"", Assert.Single(otherChallenge.Headers.GetValues("WWW-Authenticate")));
            using var denied = await Send(client, "/other", "Authorization", authorization);
            Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
            Assert.False(denied.Headers.Contains("WWW-Authenticate"));
            using var wrongScheme = await Send(client, "/api", "Authorization", authorization);
            Assert.Equal(HttpStatusCode.Unauthorized, wrongScheme.StatusCode);
            using var insecure = await Send(client, "http://localhost/basic", "Authorization", authorization);
            Assert.Equal(HttpStatusCode.Unauthorized, insecure.StatusCode);
            Assert.False(insecure.Headers.Contains("WWW-Authenticate"));
        }
        [Fact]
        public async Task BasicRejectsMalformedTransportBeforeCallingThePasswordSource() {
            // Verify that basic rejects malformed transport before calling the password source.
            await using var app = CreateBasicApp();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);
            var state = app.Services.GetRequiredService<BasicStoreState>();
            var valid = BasicHeader(BasicSubject, BasicPassword);
            foreach (var value in new[] { "Basic", "Basic ###", "Basic YTphYR==", "Basic YTphYQ", "Basic YTph YQ==", "Basic YTphYQ==, Bearer x",
                "Basic cGFzc3dvcmQ=", "Basic " + Convert.ToBase64String([0xff, (byte)':', (byte)'x']),
                BasicHeader("a\0", "pw"), BasicHeader(BasicSubject, "p\nw"), BasicHeader(BasicSubject, ""), BasicHeader("", BasicPassword),
                BasicHeader(new string('a', 257), "pw"), BasicHeader(BasicSubject, new string('p', 513)), "Basic " + new string('A', 4096) }) {
                using var response = await Send(client, "/basic", "Authorization", value);
                Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
            }
            using var duplicate = new HttpRequestMessage(HttpMethod.Get, "/basic");
            duplicate.Headers.TryAddWithoutValidation("Authorization", new[] { valid, valid });
            using var duplicates = await client.SendAsync(duplicate, TestContext.Current.CancellationToken);
            Assert.Equal(HttpStatusCode.Unauthorized, duplicates.StatusCode);
            Assert.Equal(0, state.Lookups);
            using var allowed = await Send(client, "/basic", "Authorization", "bAsIc  " + valid[6..]);
            Assert.Equal(HttpStatusCode.OK, allowed.StatusCode);
        }
        [Fact]
        public async Task BasicReadsCurrentIdentityAndBoundsConcurrentPasswordAttempts() {
            // Verify that basic reads current identity and bounds concurrent password attempts.
            await using var app = CreateBasicApp();
            var cancellation = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellation);
            using var client = Client(app);
            var state = app.Services.GetRequiredService<BasicStoreState>();
            var header = BasicHeader(BasicSubject, BasicPassword);
            var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            state.Hold = gate;
            var admitted = Enumerable.Range(0, 4).Select(_ => Send(client, "/basic", "Authorization", header)).ToArray();
            try {
                await state.Saturated.Task.WaitAsync(TimeSpan.FromSeconds(5), cancellation);
                // Changing an untrusted forwarding header cannot create a fresh rate-limiter slot.
                using var request = new HttpRequestMessage(HttpMethod.Get, "/basic");
                request.Headers.TryAddWithoutValidation("Authorization", header);
                request.Headers.TryAddWithoutValidation("X-Forwarded-For", "198.51.100.2");
                using var excess = await client.SendAsync(request, cancellation);
                Assert.Equal(HttpStatusCode.Unauthorized, excess.StatusCode);
                Assert.Equal(4, state.Lookups);
            } finally {
                gate.TrySetResult();
                foreach (var response in await Task.WhenAll(admitted)) {
                    using (response) Assert.Equal(HttpStatusCode.OK, response.StatusCode);
                }
            }
            state.Identity = new(BasicSubject, true, [new("name", "Updated")]);
            using var updated = await Send(client, "/basic", "Authorization", header);
            using var json = await ReadIdentity(updated);
            AssertIdentity(json.RootElement, LocalIssuer, BasicSubject, null, ("name", "Updated"));
            state.Identity = new(BasicSubject, false, []);
            using var disabled = await Send(client, "/basic", "Authorization", header);
            Assert.Equal(HttpStatusCode.Unauthorized, disabled.StatusCode);
            state.Unavailable = true;
            using var unavailable = await Send(client, "/basic", "Authorization", header);
            await AssertRejected(unavailable, HttpStatusCode.Unauthorized);
        }
        [Theory]
        [InlineData("")]
        [InlineData(" outer ")]
        [InlineData("bad\r\nheader")]
        [InlineData("é")]
        public void BasicRejectsInvalidRealms(string realm) {
            // Verify that basic rejects invalid realms.
            var error = Assert.Throws<ServerConfigurationException>(() => CreateBuilder().AddXShell(new ServerConfiguration {
                Auth = new() { Authentication = new() { Schemes = new() { ["basic"] = BasicScheme(new { realm }) } } }
            }));
            Assert.Contains("options.realm", error.Message);
        }
        [Theory]
        [InlineData(null, "IIdentityStore")]
        [InlineData(typeof(StoreOnlyRegistrar), "IPasswordCredentialSource")]
        public async Task BasicRequiresPasswordServicesBeforeListening(Type? registrarType, string dependency) {
            // Verify that basic requires password services before listening.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration { Auth = new() {
                IdentityStore = registrarType == null ? null! : new() { Handler = registrarType.AssemblyQualifiedName!, Options = JsonSerializer.SerializeToElement(new { }) },
                Authentication = new() { Schemes = new() { ["basic"] = BasicScheme() } }
            } });
            await using var app = builder.Build();
            Assert.Contains(dependency, Assert.Throws<ServerConfigurationException>(app.UseXShell).Message);
        }
        [Fact]
        public async Task PasswordValidatorCanBeResolvedWithoutHttpBasic() {
            // A non-HTTP password consumer can validate through the configured store alone.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration { Auth = new() {
                IdentityStore = JsonStore(new { issuer = LocalIssuer, identities = new Dictionary<string, object> {
                    [BasicSubject] = new { enabled = true, credentials = new { password = new { hash = BasicHash } } }
                } })
            } });
            await using var app = builder.Build();
            app.UseXShell();
            await using var scope = app.Services.CreateAsyncScope();
            var validator = scope.ServiceProvider.GetRequiredService<IPasswordValidator>();
            var identity = await validator.ValidateAsync(BasicSubject, BasicPassword, TestContext.Current.CancellationToken);
            Assert.Equal(BasicSubject, identity?.Subject);
            await Assert.ThrowsAnyAsync<OperationCanceledException>(async () =>
                await validator.ValidateAsync(BasicSubject, BasicPassword, new CancellationToken(true)));
        }
        [Fact]
        public void JsonPasswordsRejectPlaintextAndUnsupportedHashParametersAtStartup() {
            // Verify that JSON passwords reject plaintext and unsupported hash parameters at startup.
            var costly = Convert.FromBase64String(BasicHash);
            BinaryPrimitives.WriteUInt32BigEndian(costly.AsSpan(5), int.MaxValue);
            foreach (var invalid in new object?[] { null, new { }, new { plaintext = BasicPassword }, new { hash = BasicPassword },
                new { hash = Convert.ToBase64String(costly) }, new { hash = BasicHash + " " } }) {
                var error = Assert.Throws<ServerConfigurationException>(() => CreateBuilder().AddXShell(new ServerConfiguration {
                    Auth = new() { IdentityStore = JsonStore(new { issuer = LocalIssuer, identities = new {
                        subject = new { enabled = true, credentials = new { password = invalid } }
                    } }) }
                }));
                Assert.Contains("auth.identityStore.options", error.Message);
                Assert.DoesNotContain(BasicPassword, error.Message);
                Assert.DoesNotContain(BasicHash, error.Message);
            }
        }

        // methods private
        private static string BasicHeader(string subject, string password) {
            // Encode the fixture credentials in the HTTP Basic header format.
            return "Basic " + Convert.ToBase64String(Encoding.UTF8.GetBytes($"{subject}:{password}"));
        }
        private static ServerConfiguration.AuthenticationScheme BasicScheme(object? options = null) {
            // Create a Basic authentication scheme for the test host.
            return Scheme<HttpBasicAuthentication>(options ?? new { });
        }
        private static WebApplication CreateBasicApp() {
            // Construct the basic app for use by the fixture.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    IdentityStore = new() { Handler = typeof(BasicStoreRegistrar).AssemblyQualifiedName!, Options = JsonSerializer.SerializeToElement(new { }) },
                    Authentication = new() { Schemes = new() { ["basic"] = BasicScheme() } },
                    Authorization = new() { Policies = new() { ["basic"] = new() { Schemes = ["basic"] } } }
                },
                Endpoints = [MeMount("/basic", "basic", new { claims = new[] { "name" } })]
            });
            var app = builder.Build();
            app.UseXShell();
            return app;
        }
    }
}
