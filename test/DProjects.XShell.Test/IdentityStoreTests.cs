using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Services.Auth.IdentityStore;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    // Exercises local identity lookup, credential enrollment, and optional identity-store configuration.
    public sealed partial class ServerSecurityTests {

        // inner classes
        public sealed class MutableIdentityStoreRegistrar : IIdentityStoreRegistrar {
            private sealed class Options {
                public required string Issuer { get; init; }
                public required string Hash { get; init; }
            }

            public void Register(IServiceCollection services, RegistrarOptions options) {
                // Install the fixture service using the same registration surface as a configured application.
                var config = options.Bind<Options>();
                var credentials = new Dictionary<string, ApiKeyCredential> { ["key"] = new("member", config.Hash) };
                services.AddSingleton<MutableIdentityState>();
                services.AddScoped<IIdentityStore>(provider => new MutableIdentityStore(config.Issuer, provider.GetRequiredService<MutableIdentityState>()));
                services.AddKeyedScoped<ICredentialSource<ApiKeyCredential>>(ApiKeyAuthentication.IdentityStoreCredentialSource, (_, _) => new LocalSource(credentials));
            }
        }

        public sealed class StoreOnlyRegistrar : IIdentityStoreRegistrar {
            public void Register(IServiceCollection services, RegistrarOptions options) {
                // Install the fixture service using the same registration surface as a configured application.
                services.AddSingleton<IIdentityStore>(new MutableIdentityStore(LocalIssuer, new()));
            }
        }

        public sealed class EmptyStoreRegistrar : IIdentityStoreRegistrar {
            public void Register(IServiceCollection services, RegistrarOptions options) {
                // Leave the registrar inactive so configuration validation can detect the missing scheme.
            }
        }

        private sealed class MutableIdentityState {
            internal volatile IdentityRecord? Identity;
            internal volatile bool Unavailable;
        }

        private sealed class MutableIdentityStore(string issuer, MutableIdentityState state) : IIdentityStore, IAsyncDisposable {
            public string Issuer { get; } = issuer;

            public async ValueTask<IdentityRecord?> FindAsync(string subject, CancellationToken cancellationToken) {
                // Resolve the subject from the store while honoring request cancellation.
                await Task.Yield();
                cancellationToken.ThrowIfCancellationRequested();
                if (state.Unavailable) throw new InvalidOperationException("private-store-error-marker");
                return state.Identity;
            }
            public ValueTask DisposeAsync() {
                // Complete asynchronous cleanup after the fixture's work has finished.
                return ValueTask.CompletedTask;
            }
        }

        private sealed class LocalSource(IReadOnlyDictionary<string, ApiKeyCredential> credentials) : ICredentialSource<ApiKeyCredential> {
            public ValueTask<IReadOnlyDictionary<string, ApiKeyCredential>> GetAsync(string scheme, CancellationToken cancellationToken) {
                // Provide the credentials available for the requested authentication scheme.
                cancellationToken.ThrowIfCancellationRequested();
                return ValueTask.FromResult(scheme == "local" ? credentials : new Dictionary<string, ApiKeyCredential>());
            }
        }

        // fields
        private const string LocalIssuer = "https://local-identity.example";
        private const string LocalKey = "test-local-key";
        private const string RotatedKey = "test-rotated-key";
        private const string OtherSchemeKey = "test-other-scheme-key";
        private const string DisabledKey = "test-disabled-key";

        // methods
        [Theory]
        [InlineData(false, 32)]
        [InlineData(true, 32)]
        [InlineData(false, 48)]
        [InlineData(true, 48)]
        public async Task ApiKeyAuthentication_AcceptsGeneratedCredentials(bool stored, int length) {
            // Enroll executable command output through the selected registration and use the actual API key handler.
            var (secret, hash) = await GenerateApiKeyTests.GenerateAsync(length,
                length == 32 ? [] : ["--length", length.ToString(CultureInfo.InvariantCulture)]);
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    IdentityStore = stored ? JsonStore(new { issuer = LocalIssuer, identities = new {
                        member = new { enabled = true, credentials = new { apiKeys = new[] { new { id = "key", scheme = "api", hash } } } }
                    } }) : null!,
                    Authentication = new() { Schemes = new() {
                        ["api"] = stored ? StoredApiScheme() : Scheme<ApiKeyAuthentication>(new { credentials = new { key = new { hash } } })
                    } },
                    Authorization = new() { Policies = new() { ["api"] = new() { Schemes = ["api"] } } }
                },
                Middlewares = [Mount("/api", "api")]
            });
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);
            using var accepted = await Send(client, "/api", "X-API-Key", secret);
            Assert.Equal(HttpStatusCode.OK, accepted.StatusCode);
            using var rejected = await Send(client, "/api", "X-API-Key", secret + "-wrong");
            await AssertRejected(rejected, HttpStatusCode.Unauthorized);
        }
        [Fact]
        public async Task IdentityStore_AuthenticatesWithCurrentAuthorityAndKeepsSchemesIndependent() {
            // Configure two independent store-backed schemes, an inline scheme and an external authority.
            var builder = CreateBuilder();
            using var rsa = RSA.Create(2048);
            var environmentName = "XSHELL_TEST_STORE_" + Guid.NewGuid().ToString("N");
            Environment.SetEnvironmentVariable(environmentName, Hash(LocalKey));
            try {
                builder.AddXShell(new ServerConfiguration {
                    Auth = new() {
                        IdentityStore = JsonStore(new { issuer = LocalIssuer, identities = new {
                            member = new { enabled = true, claims = Claims("Local member", "admin", "view", "edit"), credentials = new { apiKeys = new[] {
                                new { id = "key", scheme = "local", hash = "${env:" + environmentName + "}" },
                                new { id = "rotated", scheme = "local", hash = Hash(RotatedKey) },
                                new { id = "key", scheme = "other", hash = Hash(OtherSchemeKey) }
                            } } },
                            disabled = new { enabled = false, credentials = new { apiKeys = new[] {
                                new { id = "disabled", scheme = "local", hash = Hash(DisabledKey) }
                            } } },
                            reader = new { enabled = true, claims = Claims("Local reader", "reader"), credentials = new { apiKeys = new[] {
                                new { id = "reader", scheme = "local", hash = Hash("test-local-reader-key") }
                            } } }
                        } }),
                        Authentication = new() { Schemes = new() {
                            ["local"] = StoredApiScheme(), ["other"] = Scheme<ApiKeyAuthentication>(new { headerName = "X-Other-Key" }),
                            ["inline"] = ApiScheme(), ["jwt"] = JwtScheme()
                        } },
                        Authorization = new() { Policies = new() {
                            ["admin"] = new() { Schemes = ["local"], Roles = ["admin"], Claims = [new() { Type = "scope", Values = ["edit"] }] },
                            ["other"] = new() { Schemes = ["other"] }, ["inline"] = new() { Schemes = ["inline"] }, ["jwt"] = new() { Schemes = ["jwt"] }
                        } }
                    },
                    Middlewares = [Mount("/other", "other"), Mount("/inline", "inline")],
                    Endpoints = [
                        MeMount("/me", "admin", new { claims = new[] { "name", "role", "scope", "credentials", "hash" } }),
                        MeMount("/jwt", "jwt")
                    ]
                });
            } finally {
                Environment.SetEnvironmentVariable(environmentName, null);
            }
            UseIssuer(builder, rsa);
            await using var app = builder.Build();
            app.UseXShell();
            var cancellation = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellation);
            using var client = Client(app);

            // Lookups preserve case, status and claim order. The returned list cannot change store data.
            var store = Assert.Single(app.Services.GetServices<IIdentityStore>());
            Assert.IsType<JsonIdentityStore>(store);
            Assert.Equal(LocalIssuer, store.Issuer);
            var identity = Assert.IsType<IdentityRecord>(await store.FindAsync("member", cancellation));
            Assert.Equal("member", identity.Subject);
            Assert.True(identity.Enabled);
            Assert.Equal(["Local member", "admin", "view", "edit"], identity.Claims.Select(claim => claim.Value));
            Assert.Throws<NotSupportedException>(() => ((IList<IdentityClaim>)identity.Claims)[0] = new("role", "forged"));
            Assert.False((await store.FindAsync("disabled", cancellation))!.Enabled);
            Assert.Null(await store.FindAsync("Member", cancellation));
            await Assert.ThrowsAnyAsync<OperationCanceledException>(async () => await store.FindAsync("member", new CancellationToken(true)));
            Assert.DoesNotContain("\"hash\"", JsonSerializer.Serialize(identity), StringComparison.OrdinalIgnoreCase);

            // Both active keys establish the same principal through the existing Me and policy pipeline.
            foreach (var key in new[] { LocalKey, RotatedKey }) {
                using var response = await Send(client, "/me", "X-API-Key", key);
                using var json = await ReadIdentity(response);
                AssertIdentity(json.RootElement, LocalIssuer, "member", null, ("name", "Local member"), ("role", "admin"), ("scope", "view"), ("scope", "edit"));
                Assert.DoesNotContain(key, json.RootElement.GetRawText());
                Assert.DoesNotContain(Hash(key), json.RootElement.GetRawText());
            }
            foreach (var key in new[] { DisabledKey, OtherSchemeKey, WriterKey, "unknown-key" }) {
                using var response = await Send(client, "/me", "X-API-Key", key);
                await AssertRejected(response, HttpStatusCode.Unauthorized);
            }
            using var anonymous = await Send(client, "/me");
            await AssertRejected(anonymous, HttpStatusCode.Unauthorized);
            using var nonTls = await Send(client, "http://localhost/me", "X-API-Key", LocalKey);
            await AssertRejected(nonTls, HttpStatusCode.Unauthorized);
            using var reader = await Send(client, "/me", "X-API-Key", "test-local-reader-key");
            await AssertRejected(reader, HttpStatusCode.Forbidden);
            using var misplacedStoreKey = await Send(client, "/other", "X-Other-Key", LocalKey);
            Assert.Equal(HttpStatusCode.Unauthorized, misplacedStoreKey.StatusCode);
            using var wrongHeader = await Send(client, "/other", "X-API-Key", OtherSchemeKey);
            Assert.Equal(HttpStatusCode.Unauthorized, wrongHeader.StatusCode);
            using var other = await Send(client, "/other", "X-Other-Key", OtherSchemeKey);
            Assert.Equal(HttpStatusCode.OK, other.StatusCode);
            using var misplacedInlineKey = await Send(client, "/inline", "X-API-Key", LocalKey);
            Assert.Equal(HttpStatusCode.Unauthorized, misplacedInlineKey.StatusCode);
            using var inline = await Send(client, "/inline", "X-API-Key", WriterKey);
            Assert.Equal(HttpStatusCode.OK, inline.StatusCode);

            // The Bearer handler continues to trust its own configured issuer while the local store is active.
            var expiration = DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.AddMinutes(5).ToUnixTimeSeconds()).UtcDateTime;
            using var external = await Send(client, "/jwt", "Authorization", "Bearer " + Token(rsa, expires: expiration));
            using var jwt = await ReadIdentity(external);
            AssertIdentity(jwt.RootElement, Issuer, "token-subject", expiration);
            using var untrusted = await Send(client, "/jwt", "Authorization", "Bearer " + Token(rsa, issuer: LocalIssuer));
            await AssertRejected(untrusted, HttpStatusCode.Unauthorized);
        }
        [Fact]
        public async Task IdentityStore_AuthenticatesTheCheckedInDemoApiKey() {
            // Exercise the demo's actual enrollment in isolation from the other demo schemes.
            using var demo = JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "server.demo.jsonc")),
                new JsonDocumentOptions { CommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true });
            var options = demo.RootElement.GetProperty("auth").GetProperty("identityStore").GetProperty("options");
            var keys = options.GetProperty("identities").GetProperty("admin-user").GetProperty("credentials").GetProperty("apiKeys");
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    IdentityStore = JsonStore(new { issuer = options.GetProperty("issuer"), identities = new Dictionary<string, object> {
                        ["admin-user"] = new { enabled = true, credentials = new { apiKeys = keys } }
                    } }),
                    Authentication = new() { Schemes = new() { ["api-key"] = StoredApiScheme() } },
                    Authorization = new() { Policies = new() { ["demo"] = new() { Schemes = ["api-key"] } } }
                },
                Endpoints = [MeMount("/me", "demo")]
            });
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);
            using var accepted = await Send(client, "/me", "X-API-Key", "xshell-security-demo-key");
            using var identity = await ReadIdentity(accepted);
            AssertIdentity(identity.RootElement, options.GetProperty("issuer").GetString()!, "admin-user", null);
            using var rejected = await Send(client, "/me", "X-API-Key", "different-demo-key");
            await AssertRejected(rejected, HttpStatusCode.Unauthorized);
        }
        [Fact]
        public async Task IdentityStore_UsesExternalScopedRegistrarAndRefreshesStatusAndClaims() {
            // Load a custom store and its API key source from this assembly through the public extension contracts.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    IdentityStore = new() { Handler = typeof(MutableIdentityStoreRegistrar).AssemblyQualifiedName!,
                        Options = JsonSerializer.SerializeToElement(new { issuer = LocalIssuer, hash = Hash(LocalKey) }) },
                    Authentication = new() { Schemes = new() { ["local"] = StoredApiScheme() } },
                    Authorization = new() { Policies = new() { ["local"] = new() { Schemes = ["local"] } } }
                },
                Endpoints = [MeMount("/me", "local", new { claims = new[] { "name" } })]
            });
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);
            var state = app.Services.GetRequiredService<MutableIdentityState>();
            using var missing = await Send(client, "/me", "X-API-Key", LocalKey);
            await AssertRejected(missing, HttpStatusCode.Unauthorized);

            // Every verified request resolves the current record, including updates, disablement and provider failures.
            var claims = new[] { new IdentityClaim("name", "First name") };
            state.Identity = new("member", true, claims);
            claims[0] = new("name", "changed outside the record");
            using var first = await Send(client, "/me", "X-API-Key", LocalKey);
            using var firstIdentity = await ReadIdentity(first);
            AssertIdentity(firstIdentity.RootElement, LocalIssuer, "member", null, ("name", "First name"));
            state.Identity = new("member", true, [new("name", "New name")]);
            using var updated = await Send(client, "/me", "X-API-Key", LocalKey);
            using var updatedIdentity = await ReadIdentity(updated);
            AssertIdentity(updatedIdentity.RootElement, LocalIssuer, "member", null, ("name", "New name"));
            state.Identity = new("different-subject", true, []);
            using var mismatched = await Send(client, "/me", "X-API-Key", LocalKey);
            await AssertRejected(mismatched, HttpStatusCode.Unauthorized);
            state.Identity = new("member", false, []);
            using var disabled = await Send(client, "/me", "X-API-Key", LocalKey);
            await AssertRejected(disabled, HttpStatusCode.Unauthorized);
            state.Unavailable = true;
            using var unavailable = await Send(client, "/me", "X-API-Key", LocalKey);
            await AssertRejected(unavailable, HttpStatusCode.Unauthorized);
        }
        [Theory]
        [InlineData("""{"credentials":null}""", ".credentials")]
        [InlineData("""{"credentials":{}}""", ".credentials")]
        [InlineData("""{"credentials":[]}""", ".credentials")]
        [InlineData("""{"credentials":{"key":{"hash":"private-marker"}}}""", ".credentials")]
        [InlineData("""{"credentialSource":"identityStore"}""", ".credentialSource")]
        public void IdentityStore_RejectsInvalidApiKeyOptionsEvenWhenTheStoreIsRegistered(string options, string field) {
            // Verify that identity store rejects invalid API key options even when the store is registered.
            var builder = CreateBuilder();
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    IdentityStore = JsonStore(new { issuer = LocalIssuer, identities = new { } }),
                    Authentication = new() { Schemes = new() {
                        ["local"] = new() { Handler = typeof(ApiKeyAuthentication).FullName!, Options = JsonSerializer.Deserialize<JsonElement>(options) }
                    } }
                }
            }));
            Assert.Contains("auth.authentication.schemes.local.options" + field, error.Message);
            Assert.DoesNotContain("private-marker", error.Message);
        }
        [Fact]
        public void ApiKeyAuthentication_RejectsDuplicateInlineVerifiers() {
            // Ensure different inline credential IDs cannot enroll the same verifier.
            var builder = CreateBuilder();
            var hash = Hash(LocalKey);
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration {
                Auth = new() { Authentication = new() { Schemes = new() {
                    ["inline"] = Scheme<ApiKeyAuthentication>(new { credentials = new { first = new { hash }, second = new { hash } } })
                } } }
            }));
            Assert.Contains("distinct lowercase hexadecimal SHA-256 verifiers", error.Message);
            Assert.DoesNotContain(hash, error.Message);
        }
        [Theory]
        [InlineData(null, "IIdentityStore")]
        [InlineData(typeof(StoreOnlyRegistrar), "ICredentialSource")]
        [InlineData(typeof(EmptyStoreRegistrar), "IIdentityStore")]
        public async Task IdentityStore_RejectsMissingRuntimeDependencies(Type? registrar, string dependency) {
            // Verify that identity store rejects missing runtime dependencies.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration { Auth = new() {
                IdentityStore = registrar == null ? null! : new() { Handler = registrar.AssemblyQualifiedName!, Options = JsonSerializer.SerializeToElement(new { }) },
                Authentication = new() { Schemes = new() { ["local"] = StoredApiScheme() } }
            } });
            await using var app = builder.Build();
            Assert.Contains(dependency, Assert.Throws<ServerConfigurationException>(app.UseXShell).Message);
        }
        [Theory]
        [InlineData("""{"issuer":" ","identities":{}}""", ".issuer")]
        [InlineData("""{"issuer":"LOCAL AUTHORITY","identities":{}}""", ".issuer")]
        [InlineData("""{"issuer":"issuer","identities":{"member":null}}""", ".identities")]
        [InlineData("""{"issuer":"issuer","identities":{"private-marker":{}}}""", "Unknown property or invalid value")]
        [InlineData("""{"issuer":"issuer","identities":{"member":{"enabled":true,"private-marker":0}}}""", "Unknown property or invalid value")]
        [InlineData("""{"issuer":"issuer","identities":{" member":{"enabled":true}}}""", ".identities")]
        [InlineData("""{"issuer":"issuer","identities":{"member":{"enabled":true,"claims":[{"type":"ISS","value":"private-marker"}]}}}""", ".identities")]
        [InlineData("""{"issuer":"issuer","identities":{"member":{"enabled":true,"claims":[{"type":"sub","value":"private-marker"}]}}}""", ".identities")]
        [InlineData("""{"issuer":"issuer","identities":{"member":{"enabled":true,"claims":[{"type":"http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier","value":"private-marker"}]}}}""", ".identities")]
        [InlineData("""{"issuer":"issuer","identities":{"member":{"enabled":true,"credentials":{"apiKeys":[{"id":"key","scheme":"local","hash":"private-marker"}]}}}}""", ".apiKeys")]
        [InlineData("""{"issuer":"issuer","identities":{"member":{"enabled":true,"credentials":{"apiKeys":[null]}}}}""", ".apiKeys")]
        public void IdentityStore_RejectsMalformedConfiguration(string options, string field) {
            // Verify that identity store rejects malformed configuration.
            var builder = CreateBuilder();
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration {
                Auth = new() { IdentityStore = new() { Handler = typeof(JsonIdentityStoreRegistrar).FullName!, Options = JsonSerializer.Deserialize<JsonElement>(options) } }
            }));
            Assert.Contains("auth.identityStore.options", error.Message);
            Assert.Contains(field, error.Message);
            Assert.DoesNotContain("private-marker", error.Message);
        }
        [Fact]
        public void IdentityStoreRegistrar_BindingErrorSuppressesPropertyPath() {
            // A nested path could include a private identity subject.
            var builder = CreateBuilder();
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    IdentityStore = JsonStore(new { issuer = LocalIssuer, identities = new {
                        privateSubject = new { enabled = "private-value" }
                    } })
                }
            }));
            Assert.Equal("Unknown property or invalid value at auth.identityStore.options. Check the property name and value.", error.Message);
        }
        [Theory]
        [InlineData("key", "local", RotatedKey, "distinct credential IDs")]
        [InlineData("rotated", "local", LocalKey, "distinct lowercase hexadecimal SHA-256 verifiers")]
        [InlineData("rotated", "other", LocalKey, "distinct lowercase hexadecimal SHA-256 verifiers")]
        public void IdentityStore_RejectsDuplicateEnrollments(string id, string scheme, string key, string expected) {
            // Verify that identity store rejects duplicate enrollments.
            var builder = CreateBuilder();
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration { Auth = new() {
                IdentityStore = JsonStore(new { issuer = LocalIssuer, identities = new {
                    first = new { enabled = true, credentials = new { apiKeys = new[] { new { id = "key", scheme = "local", hash = Hash(LocalKey) } } } },
                    second = new { enabled = true, credentials = new { apiKeys = new[] { new { id, scheme, hash = Hash(key) } } } }
                } })
            } }));
            Assert.Contains(expected, error.Message);
            Assert.DoesNotContain(Hash(key), error.Message);
        }
        [Theory]
        [InlineData("Local")]
        [InlineData("inline")]
        [InlineData("jwt")]
        public async Task IdentityStore_RejectsReferencesToSchemesWithoutAStoreSource(string reference) {
            // Verify that identity store rejects references to schemes without astore source.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration { Auth = new() {
                IdentityStore = JsonStore(new { issuer = LocalIssuer, identities = new {
                    member = new { enabled = true, credentials = new { apiKeys = new[] { new { id = "key", scheme = reference, hash = Hash(LocalKey) } } } }
                } }),
                Authentication = new() { Schemes = new() { ["local"] = StoredApiScheme(), ["inline"] = ApiScheme(), ["jwt"] = JwtScheme() } }
            } });
            await using var app = builder.Build();
            Assert.Contains("auth.identityStore.options.identities.credentials.apiKeys.scheme", Assert.Throws<ServerConfigurationException>(app.UseXShell).Message);
        }
        [Fact]
        public async Task IdentityStore_IsOptionalForAnonymousDeployments() {
            // Verify that identity store is optional for anonymous deployments.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration { Middlewares = [Mount("/public", null)] });
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);
            using var response = await Send(client, "/public");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Null(app.Services.GetService<IIdentityStore>());
        }

        // methods private
        private static ServerConfiguration.AuthenticationScheme StoredApiScheme() {
            // Configure an API key scheme backed by stored credentials.
            return Scheme<ApiKeyAuthentication>(new { });
        }
        private static ServerConfiguration.IdentityStoreOptions JsonStore(object options) {
            // Create the JSON identity store declaration using the test's serialized options.
            return new() {
                Handler = typeof(JsonIdentityStoreRegistrar).FullName!, Options = JsonSerializer.SerializeToElement(options)
            };
        }
    }
}
