using System.IdentityModel.Tokens.Jwt;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using DProjects.XShell.Middlewares;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Configuration;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;
using Microsoft.IdentityModel.Tokens;

namespace DProjects.XShell.Test {

    // Exercises host security policies across authentication, CORS, trusted proxies, and protected XShell mounts.
    public sealed partial class ServerSecurityTests {

        // inner classes
        public sealed class EchoMiddleware(RequestDelegate next) {
            public async Task InvokeAsync(HttpContext context) {
                // Make the fixture middleware's handling visible to the request assertions.
                if (context.GetEndpoint() != null) {
                    await next(context);
                    return;
                }
                using var reader = new StreamReader(context.Request.Body, leaveOpen: true);
                var body = await reader.ReadToEndAsync(context.RequestAborted);
                await context.Response.WriteAsync($"{context.User.Identity?.Name}|{context.User.FindFirst("role")?.Value}|" +
                    $"{string.Join(',', context.User.FindAll("scope").Select(claim => claim.Value))}|{body}");
            }
        }

        public sealed class HostHandler(Microsoft.Extensions.Options.IOptionsMonitor<AuthenticationSchemeOptions> options,
            Microsoft.Extensions.Logging.ILoggerFactory logger, System.Text.Encodings.Web.UrlEncoder encoder) :
            AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder) {
            protected override Task<AuthenticateResult> HandleAuthenticateAsync() {
                // Return the fixture's authentication result only for requests marked for the host handler.
                var result = !Request.Headers.ContainsKey("X-Test-Host") ? AuthenticateResult.NoResult() :
                    AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(new ClaimsIdentity([], Scheme.Name)), Scheme.Name));
                return Task.FromResult(result);
            }
        }

        // fields
        private const string Issuer = "https://issuer.example";
        private const string Audience = "xshell-tests";
        private const string WriterKey = "test-writer-credential";
        private const string ReaderKey = "test-reader-credential";
        private const string Origin = "https://application.example";

        // methods
        [Fact]
        public async Task NamedSchemes_EnforceRolesClaimsAndNativeDefaultsBeforeMiddleware() {
            // Verify that named schemes enforce roles claims and native defaults before middleware.
            const string backupWriter = "backup-writer-credential";
            const string backupReader = "backup-reader-credential";
            using var rsa = RSA.Create(2048);
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    Authentication = new() {
                        DefaultAuthenticateScheme = "first",
                        DefaultChallengeScheme = "jwt",
                        Schemes = new() {
                            ["first"] = ApiScheme(),
                            ["second"] = ApiScheme("X-Backup-Key", backupWriter, backupReader),
                            ["jwt"] = JwtScheme()
                        }
                    },
                    Authorization = new() { Policies = new() {
                        ["write"] = new() {
                            Schemes = ["second"], Roles = ["owner", "writer"], Claims = [new() { Type = "scope", Values = ["write"] }]
                        },
                        ["default"] = new()
                    } }
                },
                Middlewares = [
                    Mount("/write", null), // An earlier public declaration cannot handle the protected URL anonymously.
                    Mount("/write", "write"), Mount("/default", "default"), Mount("/public", null), Mount("/second", "write")
                ]
            });
            UseIssuer(builder, rsa);
            await using var app = builder.Build();
            app.UseXShell();
            app.MapGet("/second/host-ticket", (HttpContext context) => {
                // Confirm that both the default principal and its ticket survive the mount gate.
                var authentication = context.Features.Get<IAuthenticateResultFeature>()?.AuthenticateResult;
                return ReferenceEquals(authentication?.Principal, context.User) ? authentication!.Ticket!.AuthenticationScheme : "missing";
            });
            var cancellation = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellation);
            using var client = Client(app);

            var provider = app.Services.GetRequiredService<IAuthenticationSchemeProvider>();
            Assert.Equal(3, (await provider.GetAllSchemesAsync()).Count());
            Assert.Equal("first", (await provider.GetDefaultAuthenticateSchemeAsync())!.Name);
            Assert.Equal("jwt", (await provider.GetDefaultChallengeSchemeAsync())!.Name);
            using var missing = await Send(client, "/default");
            Assert.Equal(HttpStatusCode.Unauthorized, missing.StatusCode);
            Assert.Equal("Bearer", Assert.Single(missing.Headers.WwwAuthenticate).Scheme);
            using var publicResponse = await Send(client, "/public");
            Assert.Equal(HttpStatusCode.OK, publicResponse.StatusCode);
            using var earlier = await Send(client, "/write", "X-API-Key", WriterKey);
            Assert.Equal(HttpStatusCode.Unauthorized, earlier.StatusCode);
            using var denied = await Send(client, "/second", "X-Backup-Key", backupReader);
            Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
            using var valid = await Send(client, "/second", "X-Backup-Key", backupWriter);
            Assert.Equal("writer|writer|other,write|", await valid.Content.ReadAsStringAsync(cancellation));
            Assert.True(valid.Headers.CacheControl is { Private: true, NoStore: true });
            using var invalid = await Send(client, "/second", "X-Backup-Key", "unknown");
            Assert.Equal(HttpStatusCode.Unauthorized, invalid.StatusCode);
            using var wrongCredential = await Send(client, "/second", "X-Backup-Key", WriterKey);
            Assert.Equal(HttpStatusCode.Unauthorized, wrongCredential.StatusCode);
            using var wrongHeader = await Send(client, "/second", "X-API-Key", backupWriter);
            Assert.Equal(HttpStatusCode.Unauthorized, wrongHeader.StatusCode);
            using var combined = await Send(client, "/second", "X-Backup-Key", $"{backupWriter}, {backupReader}");
            Assert.Equal(HttpStatusCode.Unauthorized, combined.StatusCode);
            using var defaultIdentity = await Send(client, "/default", "X-API-Key", ReaderKey);
            Assert.Equal("reader|reader||", await defaultIdentity.Content.ReadAsStringAsync(cancellation));
            using var routed = new HttpRequestMessage(HttpMethod.Get, "/second/host-ticket");
            routed.Headers.Add("X-API-Key", ReaderKey);
            routed.Headers.Add("X-Backup-Key", backupWriter);
            using var routedResponse = await client.SendAsync(routed, cancellation);
            Assert.Equal("first", await routedResponse.Content.ReadAsStringAsync(cancellation));
            using var plaintext = await Send(client, "http://localhost/default", "X-API-Key", WriterKey);
            Assert.Equal(HttpStatusCode.Unauthorized, plaintext.StatusCode);
        }
        [Fact]
        public async Task OverlappingMiddlewareMountsRequireEveryMatchingPolicy() {
            // Give each mount its own scheme and let the outer handler serve requests before the inner one runs.
            const string outer = "/protected";
            const string nested = outer + "/nested/file";
            const string backupWriter = "backup-writer-credential";
            const string backupReader = "backup-reader-credential";
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    Authentication = new() { Schemes = new() {
                        ["primary"] = ApiScheme(), ["backup"] = ApiScheme("X-Backup-Key", backupWriter, backupReader)
                    } },
                    Authorization = new() { Policies = new() {
                        ["reader"] = new() { Schemes = ["primary"], Roles = ["reader"] },
                        ["writer"] = new() { Schemes = ["backup"], Roles = ["writer"] }
                    } }
                },
                Middlewares = [Mount(outer, "reader"), Mount(outer + "/nested", "writer")]
            });
            await using var app = builder.Build();
            app.UseXShell();
            var cancellation = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellation);
            using var client = Client(app);

            // A request outside the inner mount needs only the outer credential.
            using var outerResponse = await Send(client, outer + "/file", "X-API-Key", ReaderKey);
            Assert.Equal(HttpStatusCode.OK, outerResponse.StatusCode);
            foreach (var (primary, backup, status) in new (string?, string?, HttpStatusCode)[] {
                (ReaderKey, null, HttpStatusCode.Unauthorized), (null, backupWriter, HttpStatusCode.Unauthorized),
                (ReaderKey, backupReader, HttpStatusCode.Forbidden), (ReaderKey, backupWriter, HttpStatusCode.OK)
            }) {
                using var request = new HttpRequestMessage(HttpMethod.Get, nested);
                if (primary != null) request.Headers.Add("X-API-Key", primary);
                if (backup != null) request.Headers.Add("X-Backup-Key", backup);
                using var response = await client.SendAsync(request, cancellation);
                Assert.Equal(status, response.StatusCode);
                Assert.True(response.Headers.CacheControl is { Private: true, NoStore: true });
                if (status == HttpStatusCode.OK) Assert.Equal("reader|reader||", await response.Content.ReadAsStringAsync(cancellation));
            }
        }
        [Fact]
        public async Task Jwt_UsesNativeSignatureIssuerAudienceAndLifetimeValidation() {
            // Verify that JWT uses native signature issuer audience and lifetime validation.
            using var rsa = RSA.Create(2048);
            using var other = RSA.Create(2048);
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    Authentication = new() { Schemes = new() { ["jwt"] = JwtScheme() } },
                    Authorization = new() { Policies = new() { ["token"] = new() { Roles = ["writer"] } } }
                },
                Middlewares = [Mount("/jwt", "token")]
            });
            UseIssuer(builder, rsa);
            await using var app = builder.Build();
            app.UseXShell();
            var cancellation = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellation);
            using var client = Client(app);

            using var valid = await Send(client, "/jwt", "Authorization", "Bearer " + Token(rsa));
            Assert.Equal("token-user|writer|write|", await valid.Content.ReadAsStringAsync(cancellation));
            foreach (var invalid in new[] {
                Token(other), Token(rsa, issuer: "https://different.example"), Token(rsa, audience: Audience + "/"),
                Token(rsa, expires: DateTime.UtcNow.AddMinutes(-3)), Token(null)
            }) {
                using var response = await Send(client, "/jwt", "Authorization", "Bearer " + invalid);
                Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
                Assert.Equal("Bearer", Assert.Single(response.Headers.WwwAuthenticate).ToString());
            }
            using var denied = await Send(client, "/jwt", "Authorization", "Bearer " + Token(rsa, role: "reader"));
            Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
        }
        [Fact]
        public async Task Cors_PreflightBypassesTheGateAndActualRequestsStillRequireAuthentication() {
            // Verify that CORS preflight bypasses the gate and actual requests still require authentication.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    Authentication = new() { Schemes = new() { ["key"] = ApiScheme() } },
                    Authorization = new() { Policies = new() { ["key"] = new() } }
                },
                Cors = new() { Origins = [Origin], Methods = ["POST"], Headers = ["X-API-Key", "Content-Type"] },
                Middlewares = [Mount("/write", "key")]
            });
            await using var app = builder.Build();
            app.UseXShell();
            var cancellation = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellation);
            using var client = Client(app);
            foreach (var origin in new[] { Origin, "https://other.example" }) {
                using var preflight = new HttpRequestMessage(HttpMethod.Options, "/write");
                preflight.Headers.Add("Origin", origin);
                preflight.Headers.Add("Access-Control-Request-Method", "POST");
                preflight.Headers.Add("Access-Control-Request-Headers", "X-API-Key, Content-Type");
                using var response = await client.SendAsync(preflight, cancellation);
                Assert.Equal(origin == Origin, response.Headers.Contains("Access-Control-Allow-Origin"));
                if (origin == Origin) {
                    Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
                    Assert.Contains("X-API-Key", Assert.Single(response.Headers.GetValues("Access-Control-Allow-Headers")));
                }
            }
            using var actual = new HttpRequestMessage(HttpMethod.Post, "/write");
            actual.Headers.Add("Origin", Origin);
            using var denied = await client.SendAsync(actual, cancellation);
            Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
            Assert.Equal(Origin, Assert.Single(denied.Headers.GetValues("Access-Control-Allow-Origin")));
        }
        [Fact]
        public async Task OnlyAnExplicitlyTrustedProxyCanForwardHttps() {
            // Verify that only an explicitly trusted proxy can forward HTTPS.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Server = new() { TrustedProxies = ["192.0.2.10"] },
                Auth = new() {
                    Authentication = new() { Schemes = new() { ["key"] = ApiScheme() } },
                    Authorization = new() { Policies = new() { ["key"] = new() } }
                },
                Middlewares = [Mount("/write", "key")]
            });
            await using var app = builder.Build();
            app.UseXShell();
            var cancellation = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellation);
            foreach (var address in new[] { "192.0.2.10", "192.0.2.11" }) {
                // Simulate the immediate peer and the pair of forwarding headers from the TLS proxy.
                var response = await app.GetTestServer().SendAsync(context => {
                    context.Connection.RemoteIpAddress = IPAddress.Parse(address);
                    context.Request.Scheme = "http";
                    context.Request.Path = "/write";
                    context.Request.Headers["X-API-Key"] = WriterKey;
                    context.Request.Headers["X-Forwarded-For"] = "192.0.2.20";
                    context.Request.Headers["X-Forwarded-Proto"] = "https";
                }, cancellation);
                Assert.Equal(address == "192.0.2.10" ? StatusCodes.Status200OK : StatusCodes.Status401Unauthorized, response.Response.StatusCode);
            }
        }
        [Theory]
        [InlineData("""{"auth":{"authentication":{"schemes":{"example":{"implementation":"api-key","options":{}}}}}}""", "auth.authentication.schemes.example.implementation")]
        [InlineData("""{"auth":{"authentication":{"schemes":{"example":{"handler":"DProjects.XShell.Services.Auth.Authentication.ApiKeyAuthentication","options":{"password":"private-marker"}}}}}}""", "auth.authentication.schemes.example.options.password")]
        [InlineData("""{"auth":{"authentication":{"defaultScheme":"absent"}}}""", "auth.authentication.defaultScheme: References an unregistered scheme")]
        [InlineData("""{"auth":{"authorization":{"policies":{"one":{"schemes":["absent"]}}}}}""", "auth.authorization.policies.one.schemes: References an unregistered scheme")]
        [InlineData("""{"auth":{"authorization":{"policies":{"one":{"requireAuthenticatedUser":false}}}}}""", "auth.authorization.policies.one: Invalid authorization policy")]
        [InlineData("""{"middlewares":[{"handler":"DProjects.XShell.Middlewares.StaticFilesMiddleware","authorization":"absent"}]}""", "not registered")]
        [InlineData("""{"endpoints":[{"handler":"DProjects.XShell.Endpoints.MeEndpoint","authorization":"absent"}]}""", "Authorization policy 'absent' is not registered")]
        [InlineData("""{"endpoints":[{"handler":"DProjects.XShell.Endpoints.FilesystemEndpoint","authorization":"absent","options":{"filesystemUrl":"mem:"}}]}""", "Authorization policy 'absent' is not registered")]
        [InlineData("""{"cors":{"origins":["*"],"methods":["GET"]}}""", "explicit origins")]
        [InlineData("""{"auth":{"authentication":{"schemes":{"example":{"handler":"DProjects.XShell.Services.Auth.Authentication.JwtBearerAuthentication","options":{"authority":"http://issuer.example","audience":"xshell"}}}}}}""", "HTTPS authority")]
        [InlineData("""{"auth":{"authentication":{"schemes":{"example":{"handler":"DProjects.XShell.Services.Auth.Authentication.HttpSignatureAuthentication","options":{"origin":"https://service.example","credentials":{"key":{"algorithm":"ml-dsa-65","secretKey":"private-marker"}}}}}}}}""", "Unsupported HTTP Message Signature algorithm")]
        public void InvalidConfigurationFailsBeforeListening(string json, string expected) {
            // Verify that invalid configuration fails before listening.
            var error = Assert.Throws<ServerConfigurationException>(() => {
                var configuration = (ServerConfiguration)ServerConfigurationLoader.Deserialize(JsonSerializer.Deserialize<JsonElement>(json), typeof(ServerConfiguration));
                var builder = CreateBuilder();
                builder.AddXShell(configuration);
                using var app = builder.Build();
                app.UseXShell();
            });
            Assert.Contains(expected, error.Message);
            Assert.DoesNotContain("private-marker", error.Message);
        }
        [Fact]
        public async Task MultipleSchemesRequireExplicitPolicySchemesOrNativeDefaults() {
            // Verify that multiple schemes require explicit policy schemes or native defaults.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    Authentication = new() { Schemes = new() { ["first"] = ApiScheme(), ["second"] = ApiScheme() } },
                    Authorization = new() { Policies = new() { ["ambiguous"] = new() } }
                }
            });
            await using var app = builder.Build();
            Assert.Contains("unambiguous", Assert.Throws<ServerConfigurationException>(app.UseXShell).Message);
        }
        [Fact]
        public async Task ExistingNativePolicyAndSchemeCanProtectAnXShellMount() {
            // Verify that existing native policy and scheme can protect an XShell mount.
            var builder = CreateBuilder();
            builder.Services.AddAuthentication("host").AddScheme<AuthenticationSchemeOptions, HostHandler>("host", _ => { });
            builder.Services.AddAuthorization(options => {
                options.AddPolicy("host-only", policy => policy.RequireAuthenticatedUser());
                options.FallbackPolicy = new AuthorizationPolicyBuilder("host").RequireAuthenticatedUser().Build();
            });
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    Authentication = new() { Schemes = new() { ["key"] = ApiScheme() } }
                },
                Middlewares = [Mount("/host", "host-only"), Mount("/fallback", null)]
            });
            await using var app = builder.Build();
            app.UseRouting();
            app.UseAuthentication();
            app.UseAuthorization();
            app.UseXShell();
            app.MapGet("/endpoint", () => "ok").RequireAuthorization("host-only");
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);
            foreach (var path in new[] { "/host", "/fallback", "/endpoint" }) {
                using var anonymous = await Send(client, path);
                Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
                using var authenticated = await Send(client, path, "X-Test-Host", "yes");
                Assert.Equal(HttpStatusCode.OK, authenticated.StatusCode);
            }
        }
        [Fact]
        public async Task Bootstrap_RequiresApplicationMountAuthorization() {
            // Gate the generated application script with the same native policy as the application mount.
            var builder = CreateBuilder();
            builder.Services.AddAuthentication("host").AddScheme<AuthenticationSchemeOptions, HostHandler>("host", _ => { });
            builder.Services.AddAuthorization(options => options.AddPolicy("host-only", policy => policy.RequireAuthenticatedUser()));
            builder.AddXShell(new ServerConfiguration {
                Middlewares = [new() {
                    Path = "/app", Handler = typeof(AppMiddleware).FullName!, Authorization = "host-only",
                    Options = JsonSerializer.SerializeToElement(new { root = "module:x-demo:latest", repositories = new[] { "/repository/index.json" } })
                }]
            });
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);

            using var anonymous = await Send(client, "/app/index.js");
            Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
            using var authenticated = await Send(client, "/app/index.js", "X-Test-Host", "yes");
            Assert.Equal(HttpStatusCode.OK, authenticated.StatusCode);
            Assert.Equal("application/javascript", authenticated.Content.Headers.ContentType?.MediaType);
        }
        [Fact]
        public async Task PrivateConfigurationAndProtectedFileAliasesAreNotServed() {
            // Verify that private configuration and protected file aliases are not served.
            var workspace = Directory.CreateTempSubdirectory("xshell-server-security-");
            try {
                var cancellation = TestContext.Current.CancellationToken;
                var path = Path.Combine(workspace.FullName, "server.jsonc");
                var hash = Hash(WriterKey);
                await File.WriteAllTextAsync(path, """
                    {
                        "auth": {"authentication": {"schemes":{"key":{"handler":"DProjects.XShell.Services.Auth.Authentication.ApiKeyAuthentication","options":{"credentials":{"writer":{"hash":"HASH"}}}}}}},
                        "middlewares":[{"handler":"DProjects.XShell.Middlewares.AppMiddleware","options":{"root":"module:x-demo:0.9.0","repositories":["/repository/index.json"]}}]
                    }
                    """.Replace("HASH", hash, StringComparison.Ordinal), cancellation);
                var (config, configuration) = await ServerConfigurationLoader.LoadAsync(path, cancellation);
                var builder = CreateBuilder();
                builder.Services.AddSingleton(configuration);
                builder.AddXShell(config);
                await using var app = builder.Build();
                app.UseXShell();
                await app.StartAsync(cancellation);
                using var client = Client(app);
                var bootstrap = await client.GetStringAsync("/", cancellation);
                var startup = await client.GetStringAsync("/index.js", cancellation);
                var worker = await client.GetStringAsync("/sw.js", cancellation);
                using var index = BootstrapFilesBuilderTests.ReadEmbeddedConfiguration(startup);
                Assert.Equal("module:x-demo:0.9.0", index.RootElement.GetProperty("root").GetString());
                foreach (var document in new[] { bootstrap, startup, worker }) {
                    Assert.DoesNotContain(hash, document);
                    Assert.DoesNotContain("\"credentials\"", document);
                }

                builder = CreateBuilder();
                builder.Services.AddSingleton(configuration);
                builder.AddXShell(new ServerConfiguration {
                    Auth = new() {
                        Authentication = new() { Schemes = new() { ["key"] = ApiScheme() } },
                        Authorization = new() { Policies = new() { ["private"] = new() } }
                    },
                    Middlewares = [Files("/protected", "private", workspace.FullName), Files("/alias", null, workspace.FullName)]
                });
                await using var alias = builder.Build();
                Assert.Contains("Overlapping middleware resource directories", Assert.Throws<ServerConfigurationException>(alias.UseXShell).Message);

                builder = CreateBuilder();
                builder.Services.AddSingleton(configuration);
                builder.AddXShell(new ServerConfiguration {
                    Endpoints = [new ServerConfiguration.Endpoint {
                        Path = "/hosted", Handler = "DProjects.XShell.Endpoints.FilesystemEndpoint",
                        Options = JsonSerializer.SerializeToElement(new { filesystemUrl = new Uri(workspace.FullName).AbsoluteUri })
                    }]
                });
                await using var hosted = builder.Build();
                Assert.Contains("private server configuration file", Assert.Throws<ServerConfigurationException>(hosted.UseXShell).Message);
            } finally {
                workspace.Delete(recursive: true);
            }
        }
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task AccountsAuthFetch_InteroperatesOverHttps(bool useIdentityStore) {
            // Start the real XShell pipeline over loopback TLS and invoke the Accounts worker from Chromium.
            var cancellation = TestContext.Current.CancellationToken;
            var project = typeof(XShellExtensions).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>().Single(item => item.Key == "ProjectDirectory").Value!;
            using var portProbe = new TcpListener(IPAddress.Loopback, 0);
            portProbe.Start();
            var port = ((IPEndPoint)portProbe.LocalEndpoint).Port;
            portProbe.Stop();
            var origin = $"https://127.0.0.1:{port}";
            using var certificate = CreateCertificate();
            using var rsa = RSA.Create(2048);
            var generated = await GenerateKeyPairTests.RunAsync("--algorithm", "ES256", "--format", "json");
            Assert.Equal(0, generated.ExitCode);
            using var keyPair = JsonDocument.Parse(generated.Out);
            var publicKeyPem = keyPair.RootElement.GetProperty("publicKeyPem").GetString()!;
            using var ecdsa = ECDsa.Create();
            ecdsa.ImportFromPem(keyPair.RootElement.GetProperty("privateKeyPem").GetString()!);
            // Enroll the CLI-generated value and use it to sign requests from an Account Connection.
            var sharedKey = await GenerateSecretKeyTests.GenerateAsync(32);
            const string ecdsaId = "ECDSA \"\\";
            var signature = useIdentityStore
                ? Scheme<HttpSignatureAuthentication>(new { origin, maxBodyBytes = 256, requiredHeaders = new[] { "x-test-content" } })
                : Scheme<HttpSignatureAuthentication>(new {
                    origin, maxBodyBytes = 256, requiredHeaders = new[] { "x-test-content" },
                    credentials = new Dictionary<string, object> {
                        ["hmac"] = new { algorithm = "hmac-sha256", secretKey = sharedKey, claims = Claims("hmac", "writer", "write") },
                        [ecdsaId] = new { algorithm = "ecdsa-p256-sha256", publicKeyPem, claims = Claims("ecdsa", "writer", "write") }
                    }
                });
            var builder = WebApplication.CreateBuilder();
            builder.WebHost.ConfigureKestrel(options => options.Listen(IPAddress.Loopback, port, listener => listener.UseHttps(certificate)));
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    IdentityStore = useIdentityStore ? JsonStore(new { issuer = LocalIssuer, identities = new {
                        operator1 = new { enabled = true, claims = Claims("operator", "writer", "write"), credentials = new { httpSignatures = new object[] {
                            new { keyId = "hmac", scheme = "signature", algorithm = "hmac-sha256", secretKey = sharedKey },
                            new { keyId = ecdsaId, scheme = "signature", algorithm = "ecdsa-p256-sha256", publicKeyPem },
                            new { keyId = "hmac", scheme = "isolated", algorithm = "hmac-sha256", secretKey = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)) }
                        } } }
                    } }) : null!,
                    Authentication = new() { Schemes = new() {
                        ["api"] = ApiScheme(), ["jwt"] = JwtScheme(), ["signature"] = signature, ["isolated"] = signature
                    } },
                    Authorization = new() { Policies = new() {
                        ["api"] = new() { Schemes = ["api"] }, ["jwt"] = new() { Schemes = ["jwt"] }, ["signature"] = new() { Schemes = ["signature"] },
                        ["isolated"] = new() { Schemes = ["isolated"] }
                    } }
                },
                Middlewares = [
                    Mount("/api-key", "api"), Mount("/bearer", "jwt"), Mount("/signed", "signature"), Mount("/isolated", "isolated"),
                    new ServerConfiguration.Middleware {
                        Path = "/_assets", Handler = "DProjects.XShell.Middlewares.DevRepositoryMiddleware",
                        Options = JsonSerializer.SerializeToElement(new { directory = Path.Combine(project, "Resources", "DProjects.XShell") })
                    }
                ],
                Endpoints = [MeMount("/signed/hmac/me", "signature", new { claims = new[] { "name", "role" } })]
            });
            UseIssuer(builder, rsa);
            await using var app = builder.Build();
            app.UseXShell();
            app.MapGet("/interop", () => Results.Content("<!doctype html><title>Accounts HTTPS interoperability</title>", "text/html"));
            await app.StartAsync(cancellation);
            var harness = Path.GetFullPath(Path.Combine(project, "..", "..", "test", "DProjects.XShell.Client.Test", "helpers", "server-security.mjs"));
            var trustFile = Path.GetTempFileName();
            try {
                // Hand the ephemeral certificate and fixture credentials to the browser harness.
                await File.WriteAllTextAsync(trustFile, certificate.ExportCertificatePem(), cancellation);
                using var process = NodeTestRuntime.Start(harness, [origin], redirectInput: true,
                    environment: new Dictionary<string, string> { ["XSHELL_INTEROP_CERTIFICATE"] = trustFile });
                var output = process.StandardOutput.ReadToEndAsync(cancellation);
                var errors = process.StandardError.ReadToEndAsync(cancellation);
                try {
                    await process.StandardInput.WriteLineAsync(JsonSerializer.Serialize(new {
                        apiKey = WriterKey, token = Token(rsa), hmac = sharedKey, useIdentityStore, issuer = LocalIssuer,
                        ecdsa = Convert.ToBase64String(ecdsa.ExportPkcs8PrivateKey())
                    }));
                    process.StandardInput.Close();
                    await process.WaitForExitAsync(cancellation);
                    Assert.True(process.ExitCode == 0, (await output) + (await errors));
                } finally {
                    if (!process.HasExited) {
                        process.Kill(entireProcessTree: true);
                        await process.WaitForExitAsync(CancellationToken.None);
                    }
                }
            } finally {
                File.Delete(trustFile);
            }
        }

        // methods private
        private static WebApplicationBuilder CreateBuilder() {
            // Prepare a host builder with the options used by the test.
            var builder = WebApplication.CreateBuilder();
            builder.WebHost.UseTestServer();
            return builder;
        }
        private static HttpClient Client(WebApplication app) {
            // Set the test client's base address to HTTPS for policy and transport checks.
            var client = app.GetTestClient();
            client.BaseAddress = new Uri("https://localhost");
            return client;
        }
        private static async Task<HttpResponseMessage> Send(HttpClient client, string path, string? header = null, string? value = null) {
            // Send the send and return the result to the test.
            using var request = new HttpRequestMessage(HttpMethod.Get, path);
            if (header != null) request.Headers.TryAddWithoutValidation(header, value);
            return await client.SendAsync(request, TestContext.Current.CancellationToken);
        }
        private static ServerConfiguration.Middleware Mount(string path, string? policy) {
            // Build the middleware mount declaration with the policy that the test exercises.
            return new() {
                Path = path, Handler = typeof(EchoMiddleware).AssemblyQualifiedName!, Authorization = policy
            };
        }
        private static ServerConfiguration.Middleware Files(string path, string? policy, string directory) {
            // Configure a static-file mount protected by the requested policy.
            return new() {
                Path = path, Handler = typeof(StaticFilesMiddleware).FullName!, Authorization = policy,
                Options = JsonSerializer.SerializeToElement(new { directory })
            };
        }
        private static object[] Claims(string name, string role, params string[] scopes) {
            // Build the identity claim set expected by the policy tests.
            return [new { type = "name", value = name }, new { type = "role", value = role },
                .. scopes.Select(scope => new { type = "scope", value = scope })];
        }
        private static string Hash(string key) {
            // Compute the fixture key verifier in the format expected by authentication registration.
            return Convert.ToHexStringLower(SHA256.HashData(Encoding.ASCII.GetBytes(key)));
        }
        private static ServerConfiguration.AuthenticationScheme Scheme<T>(object options) where T : IAuthenticationRegistrar {
            // Construct the named authentication scheme from a handler and its fixture options.
            return new() {
                Handler = typeof(T).FullName!, Options = JsonSerializer.SerializeToElement(options)
            };
        }
        private static ServerConfiguration.AuthenticationScheme ApiScheme(string headerName = "X-API-Key", string writerKey = WriterKey,
            string readerKey = ReaderKey) {
            // Create a named authentication scheme using the fixture's handler settings.
            return Scheme<ApiKeyAuthentication>(new {
                headerName, credentials = new {
                    writer = new { hash = Hash(writerKey), claims = Claims("writer", "writer", "other", "write") },
                    reader = new { hash = Hash(readerKey), claims = Claims("reader", "reader") }
                }
            });
        }
        private static ServerConfiguration.AuthenticationScheme JwtScheme() {
            // Create a named authentication scheme using the fixture's handler settings.
            return Scheme<JwtBearerAuthentication>(new { authority = Issuer, audience = Audience });
        }
        private static void UseIssuer(WebApplicationBuilder builder, RSA rsa) {
            // Supply a local discovery document while leaving native token validation enabled.
            var metadata = new OpenIdConnectConfiguration { Issuer = Issuer };
            metadata.SigningKeys.Add(new RsaSecurityKey(rsa));
            builder.Services.Configure<JwtBearerOptions>("jwt", options => options.Configuration = metadata);
        }
        private static string Token(RSA? rsa, string issuer = Issuer, string audience = Audience, DateTime? expires = null, string role = "writer") {
            // Create the JWT fixture with the claims and validation parameters selected by the test.
            var token = new JwtSecurityToken(issuer, audience,
                [new Claim("sub", "token-subject"), new Claim("name", "token-user"), new Claim("role", role), new Claim("scope", "write")],
                DateTime.UtcNow.AddMinutes(-5), expires ?? DateTime.UtcNow.AddMinutes(5),
                rsa == null ? null : new SigningCredentials(new RsaSecurityKey(rsa), SecurityAlgorithms.RsaSha256));
            return new JwtSecurityTokenHandler().WriteToken(token);
        }
        private static X509Certificate2 CreateCertificate(X509KeyStorageFlags storageFlags = X509KeyStorageFlags.DefaultKeySet) {
            // Construct the certificate for use by the fixture.
            using var key = RSA.Create(2048);
            var request = new CertificateRequest("CN=localhost", key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
            var names = new SubjectAlternativeNameBuilder();
            names.AddIpAddress(IPAddress.Loopback);
            request.CertificateExtensions.Add(names.Build());
            request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(new OidCollection { new("1.3.6.1.5.5.7.3.1") }, critical: false));
            using var certificate = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddDays(1));
            // Import the key through the platform store so Windows Schannel can use it for the listener.
            return X509CertificateLoader.LoadPkcs12(certificate.Export(X509ContentType.Pkcs12), null, storageFlags);
        }
    }
}
