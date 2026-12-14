using System.Security.Claims;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.IdentityStore;
using DProjects.XShell.Services.Auth.Login;
using DProjects.XShell.Services.Auth.Tokens;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace DProjects.XShell.Test {

    // Verifies the credential contracts and configured issuer lifecycle independently of HTTP authentication.
    public sealed partial class ServerSecurityTests {

        // inner classes
        public sealed class FixtureTokenIssuerRegistrar : ITokenIssuerRegistrar {
            private sealed class Options {
                public required string Prefix { get; init; }
                public ServiceLifetime Lifetime { get; init; } = ServiceLifetime.Scoped;
                public string? Dependency { get; init; }
            }

            public void Register(IServiceCollection services, RegistrarOptions options) {
                // Capture bound issuer settings and let the host supply the dependencies and lifetime.
                var config = options.Bind<Options>();
                services.Add(new ServiceDescriptor(typeof(ITokenIssuer), provider => {
                    if (config.Dependency != null) provider.GetRequiredKeyedService<IssuerProbe>(config.Dependency);
                    return new FixtureTokenIssuer(config.Prefix, provider.GetRequiredService<IssuerProbe>());
                }, config.Lifetime));
            }
        }

        public sealed class InvalidTokenIssuerRegistrar : ITokenIssuerRegistrar {
            private sealed class Options {
                public required string Mode { get; init; }
            }

            public void Register(IServiceCollection services, RegistrarOptions options) {
                // Exercise registrar failures and invalid descriptor sets without issuing credentials.
                switch (options.Bind<Options>().Mode) {
                    case "keyed":
                        services.AddKeyedScoped<ITokenIssuer>("fixture", (_, _) => throw new InvalidOperationException());
                        break;
                    case "duplicate":
                        services.AddScoped<ITokenIssuer>(_ => throw new InvalidOperationException());
                        services.AddSingleton<ITokenIssuer>(_ => throw new InvalidOperationException());
                        break;
                    case "throw":
                        throw new InvalidOperationException("private-registrar-detail");
                }
            }
        }

        private sealed class IssuerProbe {
            public int Created { get; set; }
            public int Disposed { get; set; }
            public int Issued { get; set; }
        }

        private sealed class FixtureTokenIssuer : ITokenIssuer, IAsyncDisposable {
            private static readonly DateTimeOffset Expiration = new(2031, 1, 1, 0, 0, 0, TimeSpan.Zero);
            private readonly string mPrefix;
            private readonly IssuerProbe mProbe;

            public FixtureTokenIssuer(string prefix, IssuerProbe probe) {
                mPrefix = prefix;
                mProbe = probe;
                mProbe.Created++;
            }

            public ValueTask<TokenResult> IssueAsync(LoginResult result, CancellationToken cancellationToken) {
                // Echo the successful subject in synthetic credentials so the caller can verify the handoff.
                cancellationToken.ThrowIfCancellationRequested();
                mProbe.Issued++;
                var subject = result.Principal.FindFirst("sub")!.Value;
                return ValueTask.FromResult(new TokenResult(new Token($"{mPrefix}:{subject}", Expiration), new Token("fixture-refresh", Expiration.AddDays(1))));
            }
            public ValueTask<TokenResult?> RefreshAsync(string refreshToken, CancellationToken cancellationToken) {
                // Distinguish an accepted fixture credential, ordinary rejection and a simulated service outage.
                cancellationToken.ThrowIfCancellationRequested();
                return refreshToken switch {
                    "fixture-refresh" => ValueTask.FromResult<TokenResult?>(new(new Token($"{mPrefix}:renewed", Expiration.AddHours(1)),
                        new Token(refreshToken, Expiration.AddDays(1)))),
                    "fixture-unavailable" => ValueTask.FromException<TokenResult?>(new InvalidOperationException("Service unavailable.")),
                    _ => ValueTask.FromResult<TokenResult?>(null)
                };
            }
            public ValueTask DisposeAsync() {
                // Record native asynchronous disposal by the validation scope, caller scope or host.
                mProbe.Disposed++;
                return ValueTask.CompletedTask;
            }
        }

        // methods
        [Theory]
        [InlineData("""{"auth":{}}""")]
        [InlineData("""{"auth":{"login":{}}}""")]
        public async Task LoginConfigurationCanOmitBothServices(string json) {
            // Confirm the catalog remains available when the optional declarations are absent.
            var builder = CreateBuilder();
            builder.AddXShell((ServerConfiguration)ServerConfigurationLoader.Deserialize(JsonSerializer.Deserialize<JsonElement>(json), typeof(ServerConfiguration)));
            await using var app = builder.Build();
            app.UseXShell();
            using var scope = app.Services.CreateScope();
            Assert.Empty(scope.ServiceProvider.GetRequiredService<LoginProviders>().Providers);
            Assert.Null(scope.ServiceProvider.GetService<ITokenIssuer>());
        }
        [Theory]
        [InlineData("""{"loginProviders":{}}""", "$.auth.loginProviders")]
        [InlineData("""{"login":null}""", "$.auth.login")]
        [InlineData("""{"login":[]}""", "$.auth.login")]
        [InlineData("""{"login":{"extra":true}}""", "$.auth.login.extra")]
        [InlineData("""{"login":{"providers":null}}""", "$.auth.login.providers")]
        [InlineData("""{"login":{"tokenIssuer":null}}""", "$.auth.login.tokenIssuer")]
        [InlineData("""{"login":{"tokenIssuer":[]}}""", "$.auth.login.tokenIssuer")]
        [InlineData("""{"login":{"tokenIssuer":{"options":{}}}}""", "$.auth.login.tokenIssuer")]
        [InlineData("""{"login":{"tokenIssuer":{"handler":"Example"}}}""", "$.auth.login.tokenIssuer")]
        [InlineData("""{"login":{"tokenIssuer":{"handler":"Example","options":{},"extra":true}}}""", "$.auth.login.tokenIssuer.extra")]
        public void LoginConfigurationRejectsInvalidDeclarations(string auth, string path) {
            // Use the startup binder to check case-sensitive configuration shape and diagnostic paths.
            var json = JsonSerializer.Deserialize<JsonElement>($"{{\"auth\":{auth}}}");
            var error = Assert.Throws<ServerConfigurationException>(() => ServerConfigurationLoader.Deserialize(json, typeof(ServerConfiguration)));
            Assert.Contains(path, error.Message);
        }
        [Theory]
        [InlineData("singleton", 1, 0, 1)]
        [InlineData("scoped", 3, 1, 3)]
        [InlineData("transient", 4, 1, 4)]
        public async Task ConfiguredIssuerRunsIndependentlyWithNativeLifetime(string lifetime, int created, int disposedAtStartup, int disposed) {
            // Bind an issuer-only login declaration and resolve it after normal host startup validation.
            var declaration = IssuerDeclaration(new { prefix = "opaque", lifetime, dependency = "available" });
            var json = JsonSerializer.SerializeToElement(new { auth = new { login = new { tokenIssuer = new { handler = declaration.Handler, options = declaration.Options } } } });
            var builder = CreateBuilder();
            var probe = new IssuerProbe();
            builder.Services.AddSingleton(probe);
            builder.AddXShell((ServerConfiguration)ServerConfigurationLoader.Deserialize(json, typeof(ServerConfiguration)));
            builder.Services.AddKeyedSingleton<IssuerProbe>("available", probe);
            await using (var app = builder.Build()) {
                app.UseXShell();
                await app.StartAsync(TestContext.Current.CancellationToken);
                Assert.Equal(1, probe.Created);
                Assert.Equal(disposedAtStartup, probe.Disposed);
                Assert.Null(app.Services.GetService<IIdentityStore>());
                Assert.Null(app.Services.GetService<IAuthenticationSchemeProvider>());

                // Exercise scoped resolution and the full programmatic issuance and renewal contract.
                await using var scope = app.Services.CreateAsyncScope();
                await using var otherScope = app.Services.CreateAsyncScope();
                var services = scope.ServiceProvider;
                Assert.Empty(services.GetRequiredService<LoginProviders>().Providers);
                var issuer = services.GetRequiredService<ITokenIssuer>();
                Assert.Equal(lifetime != "transient", ReferenceEquals(issuer, services.GetRequiredService<ITokenIssuer>()));
                Assert.Equal(lifetime == "singleton", ReferenceEquals(issuer, otherScope.ServiceProvider.GetRequiredService<ITokenIssuer>()));
                var result = new LoginResult(new ClaimsPrincipal(new ClaimsIdentity([new Claim("sub", "member")], "fixture")));
                var tokens = await issuer.IssueAsync(result, TestContext.Current.CancellationToken);
                Assert.Equal("opaque:member", tokens.Access.Value);
                var refresh = Assert.IsType<Token>(tokens.Refresh);
                var renewed = Assert.IsType<TokenResult>(await issuer.RefreshAsync(refresh.Value, TestContext.Current.CancellationToken));
                Assert.Equal("opaque:renewed", renewed.Access.Value);
                Assert.Equal(refresh.ExpiresAt, renewed.Refresh?.ExpiresAt);
                Assert.Null(await issuer.RefreshAsync("unknown", TestContext.Current.CancellationToken));
                await Assert.ThrowsAsync<InvalidOperationException>(async () => await issuer.RefreshAsync("fixture-unavailable", TestContext.Current.CancellationToken));
                using var canceled = new CancellationTokenSource();
                canceled.Cancel();
                await Assert.ThrowsAnyAsync<OperationCanceledException>(async () => await issuer.IssueAsync(result, canceled.Token));
                await Assert.ThrowsAnyAsync<OperationCanceledException>(async () => await issuer.RefreshAsync(refresh.Value, canceled.Token));
                Assert.Equal(created, probe.Created);
            }
            Assert.Equal(disposed, probe.Disposed);
        }
        [Fact]
        public async Task TokenIssuerDependencyFailureIsRedactedAtStartup() {
            // Leave a dependency unresolved and verify that activation fails before the host starts listening.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration { Auth = new() {
                Login = new() { TokenIssuer = IssuerDeclaration(new { prefix = "private-value", dependency = "private-dependency" }) }
            } });
            await using var app = builder.Build();
            var error = Assert.Throws<ServerConfigurationException>(app.UseXShell);
            Assert.Equal("auth.login.tokenIssuer.handler: A required ITokenIssuer service is missing or could not be initialized.", error.Message);
            Assert.DoesNotContain("private-", error.ToString());
        }
        [Theory]
        [InlineData(" ", "{}", "handler: Expected a class reference")]
        [InlineData("Missing.PrivateRegistrar", "{}", "handler: Registrar type could not be resolved")]
        [InlineData("System.String, System.Private.CoreLib", "{}", "handler: Expected a public, concrete ITokenIssuerRegistrar")]
        [InlineData(null, "[]", "options: Expected an object")]
        [InlineData(null, """{"prefix":"private-value","private-key":"private-value"}""", "auth.login.tokenIssuer.options.")]
        public void InvalidIssuerHandlersAndOptionsFailWithoutPrivateValues(string? handler, string options, string expected) {
            // Verify that invalid class references and private option payloads produce safe diagnostics.
            var builder = CreateBuilder();
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration { Auth = new() {
                Login = new() { TokenIssuer = new() {
                    Handler = handler ?? typeof(FixtureTokenIssuerRegistrar).AssemblyQualifiedName!, Options = JsonSerializer.Deserialize<JsonElement>(options)
                } }
            } }));
            Assert.Contains(expected, error.Message);
            Assert.DoesNotContain("Missing.PrivateRegistrar", error.ToString());
            Assert.DoesNotContain("private-", error.ToString());
        }
        [Theory]
        [InlineData("missing", "handler: Registrar must register a single unkeyed ITokenIssuer")]
        [InlineData("keyed", "handler: Registrar must register a single unkeyed ITokenIssuer")]
        [InlineData("duplicate", "handler: Multiple ITokenIssuer registrations")]
        [InlineData("throw", "options: Could not register the Token Issuer")]
        public void TokenIssuerRegistrarMustInstallExactlyOneUnkeyedService(string mode, string expected) {
            // Reject invalid registrar output and redact registrar exceptions.
            var builder = CreateBuilder();
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration { Auth = new() {
                Login = new() { TokenIssuer = IssuerDeclaration(new { mode }, typeof(InvalidTokenIssuerRegistrar)) }
            } }));
            Assert.StartsWith($"auth.login.tokenIssuer.{expected}", error.Message);
            Assert.DoesNotContain("private-registrar-detail", error.ToString());
        }
        [Theory]
        [InlineData("before", "An ITokenIssuer is already registered")]
        [InlineData("after", "Multiple ITokenIssuer registrations")]
        [InlineData("replacement", "The configured ITokenIssuer registration was replaced")]
        public async Task HostCannotOverrideConfiguredTokenIssuer(string registration, string expected) {
            // Check conflicts before activation, including replacements that leave a single descriptor.
            var builder = CreateBuilder();
            var probe = new IssuerProbe();
            builder.Services.AddSingleton(probe);
            var configuration = new ServerConfiguration { Auth = new() { Login = new() { TokenIssuer = IssuerDeclaration(new { prefix = "configured" }) } } };
            var hostIssuer = ServiceDescriptor.Scoped<ITokenIssuer>(_ => throw new InvalidOperationException("private-host-detail"));
            if (registration == "before") {
                builder.Services.Add(hostIssuer);
                Assert.Contains(expected, Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(configuration)).Message);
                return;
            }
            builder.AddXShell(configuration);
            if (registration == "replacement") builder.Services.RemoveAll<ITokenIssuer>();
            builder.Services.Add(hostIssuer);
            await using var app = builder.Build();
            var error = Assert.Throws<ServerConfigurationException>(app.UseXShell);
            Assert.Contains(expected, error.Message);
            Assert.DoesNotContain("private-host-detail", error.ToString());
            Assert.Equal(0, probe.Created);
        }
        [Fact]
        public void TokenResultPreservesOpaqueValuesAndComparesAbsoluteExpiration() {
            // Use equivalent instants with different offsets and verify values survive unchanged.
            var expiration = new DateTimeOffset(2020, 1, 1, 1, 0, 0, TimeSpan.FromHours(1));
            const string opaque = " private+/value= ";
            var access = new Token(opaque, expiration);
            var refresh = new Token("private-refresh", expiration.ToUniversalTime());
            Assert.Equal(opaque, access.Value);
            Assert.Equal(expiration.Offset, access.ExpiresAt.Offset);
            Assert.Same(access, new TokenResult(access).Access);
            Assert.Null(new TokenResult(access).Refresh);
            var result = new TokenResult(access, refresh);
            Assert.Same(refresh, result.Refresh);
            Assert.DoesNotContain("private", access.ToString());
            Assert.DoesNotContain("private", refresh.ToString());
            Assert.DoesNotContain("private", result.ToString());
            var error = Assert.Throws<ArgumentException>(() => new TokenResult(access, new Token("private-expired", refresh.ExpiresAt.AddTicks(-1))));
            Assert.DoesNotContain("private", error.ToString());
            Assert.Throws<ArgumentNullException>(() => new TokenResult(null!, refresh));
            Assert.DoesNotContain(opaque, Assert.Throws<ArgumentOutOfRangeException>(() => new Token(opaque, default)).ToString());
        }
        [Theory]
        [InlineData(null)]
        [InlineData("")]
        [InlineData(" \t\r\n\u2000")]
        public void TokenRequiresANonblankValue(string? value) {
            // Reject incomplete credential data at construction.
            Assert.Throws<ArgumentException>(() => new Token(value!, new DateTimeOffset(2020, 1, 1, 0, 0, 0, TimeSpan.Zero)));
        }

        // methods private
        private static ServerConfiguration.TokenIssuerOptions IssuerDeclaration(object options, Type? registrar = null) {
            // Build a declaration for the installed test-only issuer registrar.
            return new() { Handler = (registrar ?? typeof(FixtureTokenIssuerRegistrar)).AssemblyQualifiedName!, Options = JsonSerializer.SerializeToElement(options) };
        }
    }
}
