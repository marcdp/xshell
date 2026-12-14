using System.Net;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Services.Auth.IdentityStore;
using DProjects.XShell.Services.Auth.Login;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    // Exercises configured interactive login alongside the existing server Auth services.
    public sealed partial class ServerSecurityTests {

        // inner classes
        public sealed class FixtureLoginRegistrar : ILoginProviderRegistrar {
            private sealed class Options {
                public required string Value { get; init; }
                public ServiceLifetime Lifetime { get; init; } = ServiceLifetime.Scoped;
                public string? Dependency { get; init; }
            }

            public void Register(IServiceCollection services, string id, RegistrarOptions options) {
                // Bind each test instance independently and let native DI own its activation and lifetime.
                var config = options.Bind<Options>();
                services.Add(new ServiceDescriptor(typeof(ILoginProvider), id, (provider, _) => {
                    if (config.Dependency != null) provider.GetRequiredKeyedService<LoginProbe>(config.Dependency);
                    return new FixtureLoginProvider(config.Value, provider.GetRequiredService<LoginProbe>());
                }, config.Lifetime));
            }
        }

        public sealed class EmptyLoginRegistrar : ILoginProviderRegistrar {
            public void Register(IServiceCollection services, string id, RegistrarOptions options) {
                // Leave the configured key unregistered to exercise startup diagnostics.
            }
        }

        public sealed class DuplicateLoginRegistrar : ILoginProviderRegistrar {
            public void Register(IServiceCollection services, string id, RegistrarOptions options) {
                // Install two descriptors whose factories must never run during duplicate validation.
                services.AddKeyedScoped<ILoginProvider>(id, (_, _) => throw new InvalidOperationException());
                services.AddKeyedSingleton<ILoginProvider>(id, (_, _) => throw new InvalidOperationException());
            }
        }

        private sealed class LoginProbe {
            public int Created { get; set; }
            public int Disposed { get; set; }
        }

        private sealed class FixtureLoginProvider : ILoginProvider, IAsyncDisposable {
            private readonly string mValue;
            private readonly LoginProbe mProbe;

            public FixtureLoginProvider(string value, LoginProbe probe) {
                mValue = value;
                mProbe = probe;
                mProbe.Created++;
            }

            public ValueTask<LoginResponse> RequestAsync(LoginRequest request, CancellationToken cancellationToken) {
                // Echo arbitrary data and the bound instance option to make dispatch observable.
                cancellationToken.ThrowIfCancellationRequested();
                return ValueTask.FromResult(new LoginResponse(LoginStatus.Challenge, challenge: new LoginChallenge("fixture"),
                    data: JsonSerializer.SerializeToElement(new { marker = mValue, data = request.Data })));
            }
            public ValueTask DisposeAsync() {
                // Record when DI releases the fixture instance, including its startup validation scope.
                mProbe.Disposed++;
                return ValueTask.CompletedTask;
            }
        }

        // methods
        [Fact]
        public async Task LoginProvidersAreOptional() {
            // Start the server with default Auth settings and discover the empty catalog.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration());
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var scope = app.Services.CreateScope();
            var login = scope.ServiceProvider.GetRequiredService<LoginProviders>();
            Assert.Empty(login.Providers);
            Assert.Null(login.Get("local"));
            Assert.Null(app.Services.GetService<IIdentityStore>());
            Assert.Null(app.Services.GetService<IAuthenticationSchemeProvider>());
        }
        [Fact]
        public async Task LoginProvidersDiscoverAndInvokeIndependentInstances() {
            // Bind two declarations of the same assembly-qualified registrar through the private server binder.
            var handler = typeof(FixtureLoginRegistrar).AssemblyQualifiedName!;
            var json = JsonSerializer.SerializeToElement(new { auth = new { login = new { providers = new {
                local = new { label = "Local login", description = "Use the local account", handler, options = new { value = "private-local" } },
                second = new { label = "Second login", description = "Use the second account", handler, options = new { value = "private-second" } }
            } } } });
            var config = (ServerConfiguration)ServerConfigurationLoader.Deserialize(json, typeof(ServerConfiguration));
            var builder = CreateBuilder();
            var probe = new LoginProbe();
            builder.Services.AddSingleton(probe);
            builder.Services.AddKeyedTransient<ILoginProvider>("unconfigured", (_, _) => throw new InvalidOperationException());
            builder.Services.AddKeyedTransient<ILoginProvider>("Local", (_, _) => throw new InvalidOperationException());
            builder.AddXShell(config);
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            Assert.Equal(2, probe.Created);
            Assert.Equal(2, probe.Disposed);
            Assert.Null(app.Services.GetService<IIdentityStore>());
            Assert.Null(app.Services.GetService<IAuthenticationSchemeProvider>());

            // Discovery exposes only display metadata and does not create providers in the caller's scope.
            await using var scope = app.Services.CreateAsyncScope();
            var login = scope.ServiceProvider.GetRequiredService<LoginProviders>();
            Assert.Equal(new LoginProviderMetadata("local", "Local login", "Use the local account"), login.Providers[0]);
            Assert.Equal(new LoginProviderMetadata("second", "Second login", "Use the second account"), login.Providers[1]);
            Assert.Equal(2, login.Providers.Count);
            foreach (var item in JsonSerializer.SerializeToElement(login.Providers).EnumerateArray()) {
                Assert.Equal(new[] { "Description", "Id", "Label" }, item.EnumerateObject().Select(property => property.Name).Order());
            }
            Assert.Null(login.Get("Local"));
            Assert.Null(login.Get("unconfigured"));
            Assert.Equal(2, probe.Created);

            // Dispatch the same request to both IDs and verify their separate configuration and JSON responses.
            var request = new LoginRequest(JsonSerializer.SerializeToElement(new { values = new object?[] { "example", 3, true, null } }));
            foreach (var (id, value) in new[] { ("local", "private-local"), ("second", "private-second") }) {
                var provider = Assert.IsType<FixtureLoginProvider>(login.Get(id));
                var response = await provider.RequestAsync(request, TestContext.Current.CancellationToken);
                Assert.Equal(LoginStatus.Challenge, response.Status);
                Assert.Equal(value, response.Data!.Value.GetProperty("marker").GetString());
                Assert.True(JsonElement.DeepEquals(request.Data!.Value, response.Data.Value.GetProperty("data")));
            }
        }
        [Fact]
        public async Task LoginProvidersUseConfiguredNativeLifetimes() {
            // Verify scoped, singleton and transient instances and let DI dispose the scoped instances.
            var builder = CreateBuilder();
            var probe = new LoginProbe();
            builder.Services.AddSingleton(probe);
            builder.AddXShell(new ServerConfiguration { Auth = new() { Login = new() { Providers = new() {
                ["scoped"] = LoginDeclaration("scoped", new { value = "scoped" }),
                ["singleton"] = LoginDeclaration("singleton", new { value = "singleton", lifetime = "singleton" }),
                ["transient"] = LoginDeclaration("transient", new { value = "transient", lifetime = "transient" })
            } } } });
            await using (var app = builder.Build()) {
                app.UseXShell();
                Assert.Equal(3, probe.Created);
                Assert.Equal(2, probe.Disposed);

                await using (var first = app.Services.CreateAsyncScope()) {
                    var login = first.ServiceProvider.GetRequiredService<LoginProviders>();
                    var scoped = Assert.IsAssignableFrom<ILoginProvider>(login.Get("scoped"));
                    Assert.Same(scoped, login.Get("scoped"));
                    Assert.NotSame(login.Get("transient"), login.Get("transient"));
                    await using var second = app.Services.CreateAsyncScope();
                    var other = second.ServiceProvider.GetRequiredService<LoginProviders>();
                    Assert.NotSame(scoped, other.Get("scoped"));
                    Assert.Same(login.Get("singleton"), other.Get("singleton"));
                }
                Assert.Equal(7, probe.Created);
                Assert.Equal(6, probe.Disposed);
            }
            Assert.Equal(7, probe.Disposed);
        }
        [Fact]
        public async Task LoginProviderDependencyValidationUsesTheConfiguredInstance() {
            // Supply one dependency after XShell registration and leave the other instance's dependency missing.
            var builder = CreateBuilder();
            var probe = new LoginProbe();
            builder.Services.AddSingleton(probe);
            builder.AddXShell(new ServerConfiguration { Auth = new() { Login = new() { Providers = new() {
                ["valid"] = LoginDeclaration("valid", new { value = "valid", dependency = "available" }),
                ["invalid"] = LoginDeclaration("invalid", new { value = "invalid", dependency = "private-missing-key" })
            } } } });
            builder.Services.AddKeyedScoped<LoginProbe>("available", (_, _) => new());
            await using var app = builder.Build();
            var error = Assert.Throws<ServerConfigurationException>(app.UseXShell);
            Assert.Contains("auth.login.providers.invalid.handler: A required ILoginProvider service is missing or could not be initialized.", error.Message);
            Assert.DoesNotContain("private-missing-key", error.ToString());
            Assert.Equal(1, probe.Created);
            Assert.Equal(1, probe.Disposed);
        }
        [Theory]
        [InlineData("bad/id", "Label", "Description", "auth.login.providers:")]
        [InlineData("valid", " ", "Description", "auth.login.providers.valid.label:")]
        [InlineData("valid", "Label", " ", "auth.login.providers.valid.description:")]
        public void LoginProviderDeclarationsRequireValidDisplayMetadata(string id, string label, string description, string expected) {
            // Check validation for programmatic declarations as well as file-bound settings.
            var builder = CreateBuilder();
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration { Auth = new() { Login = new() { Providers = new() {
                [id] = new() { Label = label, Description = description, Handler = "Unused", Options = JsonSerializer.SerializeToElement(new { }) }
            } } } }));
            Assert.StartsWith(expected, error.Message);
        }
        [Theory]
        [InlineData(" ", "{}", "handler: Expected a class reference")]
        [InlineData("Missing.PrivateRegistrar", "{}", "handler: Registrar type could not be resolved")]
        [InlineData("System.String, System.Private.CoreLib", "{}", "handler: Expected a public, concrete ILoginProviderRegistrar")]
        [InlineData(null, "[]", "options: Expected an object")]
        [InlineData(null, "{\"private-option-key\":\"private-option-value\"}", "auth.login.providers.test.options.")]
        public void InvalidLoginProviderHandlersAndOptionsFailWithoutPrivateValues(string? handler, string options, string expected) {
            // Reject invalid references and malformed options without displaying their private content.
            var builder = CreateBuilder();
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration { Auth = new() { Login = new() { Providers = new() {
                ["test"] = new() {
                    Label = "Test login", Description = "Test configuration", Handler = handler ?? typeof(FixtureLoginRegistrar).AssemblyQualifiedName!,
                    Options = JsonSerializer.Deserialize<JsonElement>(options)
                }
            } } } }));
            Assert.Contains(expected, error.Message);
            Assert.DoesNotContain("Missing.PrivateRegistrar", error.Message);
            Assert.DoesNotContain("private-option", error.Message);
        }
        [Fact]
        public void LoginProviderRegistrarMustRegisterUnderTheConfiguredId() {
            // Reject a registrar that never installs the configured keyed service.
            var builder = CreateBuilder();
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration { Auth = new() { Login = new() { Providers = new() {
                ["empty"] = LoginDeclaration("empty", new { }, typeof(EmptyLoginRegistrar))
            } } } }));
            Assert.Contains("auth.login.providers.empty.handler: Registrar did not register a keyed ILoginProvider under the configured ID.", error.Message);
        }
        [Fact]
        public void LoginProviderRegistrarCannotRegisterTheSameKeyTwice() {
            // Reject duplicate registrations from a single registrar during configuration.
            var builder = CreateBuilder();
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration { Auth = new() { Login = new() { Providers = new() {
                ["duplicate"] = LoginDeclaration("duplicate", new { }, typeof(DuplicateLoginRegistrar))
            } } } }));
            Assert.Contains("auth.login.providers.duplicate.handler: Multiple keyed ILoginProvider registrations use the configured ID.", error.Message);
        }
        [Fact]
        public void LoginProviderRegistrarCannotReuseAnExistingKey() {
            // Ensure a host registration cannot satisfy or shadow the configured provider declaration.
            var builder = CreateBuilder();
            builder.Services.AddKeyedScoped<ILoginProvider>("local", (_, _) => throw new InvalidOperationException());
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration { Auth = new() { Login = new() { Providers = new() {
                ["local"] = LoginDeclaration("local", new { }, typeof(EmptyLoginRegistrar))
            } } } }));
            Assert.Contains("auth.login.providers.local.handler: A keyed ILoginProvider is already registered under the configured ID.", error.Message);
        }
        [Fact]
        public async Task LoginProviderStartupRejectsDuplicateKeysAddedAfterConfiguration() {
            // Catch late additions before DI can activate either descriptor or select the last one.
            var builder = CreateBuilder();
            var probe = new LoginProbe();
            builder.Services.AddSingleton(probe);
            builder.AddXShell(new ServerConfiguration { Auth = new() { Login = new() { Providers = new() {
                ["local"] = LoginDeclaration("local", new { value = "configured" })
            } } } });
            builder.Services.AddKeyedScoped<ILoginProvider>("local", (_, _) => throw new InvalidOperationException("private constructor detail"));
            await using var app = builder.Build();
            var error = Assert.Throws<ServerConfigurationException>(app.UseXShell);
            Assert.Contains("auth.login.providers.local.handler: Multiple keyed ILoginProvider registrations use the configured ID.", error.Message);
            Assert.DoesNotContain("private constructor detail", error.ToString());
            Assert.Equal(0, probe.Created);
        }
        [Fact]
        public async Task LoginProviderIdsAreIndependentOfRequestSchemesAndPolicies() {
            // Use the same ID in Auth configuration and verify existing store-backed request authorization.
            var builder = CreateBuilder();
            builder.Services.AddSingleton<LoginProbe>();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    IdentityStore = JsonStore(new { issuer = LocalIssuer, identities = new {
                        member = new { enabled = true, credentials = new { apiKeys = new[] { new { id = "key", scheme = "local", secretHash = Hash(LocalKey) } } } }
                    } }),
                    Login = new() { Providers = new() { ["local"] = LoginDeclaration("local", new { value = "interactive" }) } },
                    Authentication = new() { Schemes = new() { ["local"] = Scheme<ApiKeyAuthentication>(new { }) } },
                    Authorization = new() { Policies = new() { ["local"] = new() { Schemes = ["local"] } } }
                },
                Middlewares = [Mount("/protected", "local")]
            });
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);
            using var anonymous = await Send(client, "/protected");
            using var authenticated = await Send(client, "/protected", "X-API-Key", LocalKey);
            Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
            Assert.Equal(HttpStatusCode.OK, authenticated.StatusCode);
            Assert.NotNull(app.Services.GetRequiredService<IAuthorizationPolicyProvider>());
            await using var scope = app.Services.CreateAsyncScope();
            Assert.IsType<FixtureLoginProvider>(scope.ServiceProvider.GetRequiredService<LoginProviders>().Get("local"));
        }

        // methods private
        private static ServerConfiguration.LoginProvider LoginDeclaration(string label, object options, Type? registrar = null) {
            // Build private settings for a test-only provider.
            return new() {
                Label = label, Description = "Test Login Provider", Handler = (registrar ?? typeof(FixtureLoginRegistrar)).AssemblyQualifiedName!,
                Options = JsonSerializer.SerializeToElement(options)
            };
        }
    }
}
