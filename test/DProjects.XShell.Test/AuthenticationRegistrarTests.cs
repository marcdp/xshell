using System.Net;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Authentication;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace DProjects.XShell.Test {

    // Exercises configured authentication registrars, their startup diagnostics, and signature replay handling across schemes.
    public sealed partial class ServerSecurityTests {

        // inner classes
        public sealed class TestRegistrar : IAuthenticationRegistrar {
            private sealed class Options {
                public required string Issuer { get; init; }
            }

            public void Register(AuthenticationBuilder builder, string scheme, RegistrarOptions options) {
                // Configure a native test handler and simulate a failure containing an option value.
                var config = options.Bind<Options>();
                if (config.Issuer == "private-marker") throw new InvalidOperationException(config.Issuer);
                builder.AddScheme<AuthenticationSchemeOptions, HostHandler>(scheme, handler => handler.ClaimsIssuer = config.Issuer);
            }
        }

        public abstract class AbstractRegistrar : IAuthenticationRegistrar {
            public abstract void Register(AuthenticationBuilder builder, string scheme, RegistrarOptions options);
        }

        public sealed class NoPublicConstructorRegistrar : IAuthenticationRegistrar {
            private NoPublicConstructorRegistrar() { }

            public void Register(AuthenticationBuilder builder, string scheme, RegistrarOptions options) {
                // Leave the registrar inactive so configuration validation can detect the missing scheme.
            }
        }

        public sealed class FailingConstructorRegistrar : IAuthenticationRegistrar {
            public FailingConstructorRegistrar() {
                throw new InvalidOperationException("private-marker");
            }

            public void Register(AuthenticationBuilder builder, string scheme, RegistrarOptions options) {
                // Leave the registrar inactive so configuration validation can detect the missing scheme.
            }
        }

        public sealed class EmptyRegistrar : IAuthenticationRegistrar {
            public void Register(AuthenticationBuilder builder, string scheme, RegistrarOptions options) {
                // Leave the registrar inactive so configuration validation can detect the missing scheme.
            }
        }

        // methods
        [Fact]
        public async Task ConfiguredRegistrarFromAnotherAssemblyProtectsAnXShellMount() {
            // Use an assembly-qualified name and bind a private option at startup through the shared binder.
            var environmentName = "XSHELL_TEST_REGISTRAR_" + Guid.NewGuid().ToString("N");
            var builder = CreateBuilder();
            Environment.SetEnvironmentVariable(environmentName, "test-issuer");
            try {
                builder.AddXShell(new ServerConfiguration {
                    Auth = new() {
                        Authentication = new() { Schemes = new() {
                            ["custom"] = new() {
                                Handler = typeof(TestRegistrar).AssemblyQualifiedName!,
                                Options = JsonSerializer.SerializeToElement(new { issuer = "${env:" + environmentName + "}" })
                            }
                        } },
                        Authorization = new() { Policies = new() { ["custom"] = new() { Schemes = ["custom"] } } }
                    },
                    Middlewares = [Mount("/custom", "custom")]
                });
            } finally {
                Environment.SetEnvironmentVariable(environmentName, null);
            }
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);

            // The configured class registers a native handler, while the named XShell policy controls access.
            Assert.Equal("test-issuer", app.Services.GetRequiredService<IOptionsMonitor<AuthenticationSchemeOptions>>().Get("custom").ClaimsIssuer);
            using var anonymous = await Send(client, "/custom");
            using var authenticated = await Send(client, "/custom", "X-Test-Host", "yes");
            Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
            Assert.Equal(HttpStatusCode.OK, authenticated.StatusCode);
        }
        [Theory]
        [InlineData(typeof(string), "handler: Expected a public, concrete IAuthenticationRegistrar")]
        [InlineData(typeof(AbstractRegistrar), "handler: Expected a public, concrete IAuthenticationRegistrar")]
        [InlineData(typeof(NoPublicConstructorRegistrar), "handler: Expected a public, concrete IAuthenticationRegistrar")]
        [InlineData(typeof(FailingConstructorRegistrar), "handler: Could not initialize the authentication registrar")]
        [InlineData(typeof(TestRegistrar), "options: Could not register the authentication scheme")]
        public void InvalidRegistrarFailsWithASanitizedConfigurationError(Type type, string expected) {
            // A constructor or registration failure must not expose private values from an exception.
            var builder = CreateBuilder();
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration {
                Auth = new() { Authentication = new() { Schemes = new() {
                    ["custom"] = new() {
                        Handler = type.AssemblyQualifiedName!, Options = JsonSerializer.SerializeToElement(new { issuer = "private-marker" })
                    }
                } } }
            }));
            Assert.Contains($"auth.authentication.schemes.custom.{expected}", error.Message);
            Assert.DoesNotContain("private-marker", error.Message);
        }
        [Fact]
        public void AuthenticationRegistrar_BindingErrorIncludesPropertyPath() {
            // Report the invalid option location without surfacing its value.
            var builder = CreateBuilder();
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration {
                Auth = new() { Authentication = new() { Schemes = new() {
                    ["custom"] = new() {
                        Handler = typeof(TestRegistrar).AssemblyQualifiedName!,
                        Options = JsonSerializer.SerializeToElement(new { issuer = new { value = "private-marker" } })
                    }
                } } }
            }));
            Assert.Equal("Unknown property or invalid value at auth.authentication.schemes.custom.options.issuer. Check the property name and value.", error.Message);
        }
        [Fact]
        public async Task RegistrarMustRegisterTheConfiguredSchemeName() {
            // Verify that a registrar must publish the scheme name selected in the configuration.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() { Authentication = new() { Schemes = new() {
                    ["custom"] = new() { Handler = typeof(EmptyRegistrar).AssemblyQualifiedName!, Options = JsonSerializer.SerializeToElement(new { }) }
                } } }
            });
            await using var app = builder.Build();
            var error = Assert.Throws<ServerConfigurationException>(app.UseXShell);
            Assert.Contains("auth.authentication.schemes.custom.handler: Registrar did not register the configured scheme name", error.Message);
        }
        [Fact]
        public async Task SignatureRegistrarsShareReplayProtectionAndKeepCredentialsAndOptionsIndependent() {
            // Register two schemes with different options and enrollments before building the host.
            var key = Convert.ToBase64String(new byte[32]);
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() { Authentication = new() { Schemes = new() {
                    ["first"] = Scheme<HttpSignatureAuthentication>(new {
                        origin = Origin, maxBodyBytes = 10, credentials = new { first = new { algorithm = "hmac-sha256", secretKey = key } }
                    }),
                    ["second"] = Scheme<HttpSignatureAuthentication>(new {
                        origin = Origin, maxBodyBytes = 20, credentials = new { second = new { algorithm = "hmac-sha256", secretKey = key } }
                    })
                } } }
            });
            await using var app = builder.Build();
            app.UseXShell();

            // Both native handlers use the same replay cache and resolve credentials by scheme name.
            Assert.Single(app.Services.GetServices<HttpSignatureReplayCache>());
            var credentials = Assert.Single(app.Services.GetServices<ICredentialSource<HttpSignatureCredential>>());
            var cancellation = TestContext.Current.CancellationToken;
            Assert.Equal("first", Assert.Single(await credentials.GetAsync("first", cancellation)).Key);
            Assert.Equal("second", Assert.Single(await credentials.GetAsync("second", cancellation)).Key);
            var options = app.Services.GetRequiredService<IOptionsMonitor<HttpSignatureOptions>>();
            Assert.Equal(10, options.Get("first").MaxBodyBytes);
            Assert.Equal(20, options.Get("second").MaxBodyBytes);
        }
    }
}
