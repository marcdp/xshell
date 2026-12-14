using System.Net;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Endpoints;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Services.Auth.Login;
using DProjects.XShell.Services.Auth.Tokens;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    // Checks the HTTP transport and generated public contract of the interactive Login Provider protocol.
    public sealed partial class ServerSecurityTests {

        // inner classes
        public sealed class HttpLoginFixtureRegistrar : ILoginProviderRegistrar {
            public void Register(IServiceCollection services, string id, RegistrarOptions options) {
                // Use the ordinary keyed, scoped registration for each test provider instance.
                services.AddKeyedScoped<ILoginProvider>(id, (provider, _) => new HttpLoginFixture(provider.GetRequiredService<HttpLoginProbe>()));
            }
        }

        private sealed class HttpLoginProbe {
            public int Created;
            public int Called;
            public TaskCompletionSource? Hold;
            public TaskCompletionSource Saturated { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
            public TaskCompletionSource Canceled { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        }

        private sealed class HttpLoginFixture : ILoginProvider {
            private readonly HttpLoginProbe mProbe;
            private readonly int mInstance;

            public HttpLoginFixture(HttpLoginProbe probe) {
                mProbe = probe;
                mInstance = Interlocked.Increment(ref probe.Created);
            }

            public async ValueTask<LoginResponse> RequestAsync(LoginRequest request, CancellationToken cancellationToken) {
                // Let the tests hold the provider while exercising the endpoint's concurrency and cancellation boundaries.
                if (Interlocked.Increment(ref mProbe.Called) == 8) mProbe.Saturated.TrySetResult();
                if (mProbe.Hold is { } hold) {
                    try {
                        await hold.Task.WaitAsync(cancellationToken);
                    } catch (OperationCanceledException) {
                        mProbe.Canceled.TrySetResult();
                        throw;
                    }
                }

                // Select synthetic stages through the transaction and preserve arbitrary JSON in each exchange.
                var data = JsonSerializer.SerializeToElement(new { instance = mInstance, input = request.Data });
                return request.Transaction switch {
                    null => new LoginResponse(LoginStatus.Challenge, "opaque+/one", challenge: new LoginChallenge(LoginChallenge.Form,
                        JsonSerializer.SerializeToElement(new { type = "object", title = "Fixture form" })), data: data),
                    "opaque+/one" => new LoginResponse(LoginStatus.Challenge, "opaque+/two", message: "Continue",
                        challenge: new LoginChallenge("fixture-action", JsonSerializer.SerializeToElement(false), JsonSerializer.SerializeToElement(new[] { 1, 2 })), data: data),
                    "opaque+/two" => new LoginResponse(LoginStatus.Success, data: data,
                        result: new LoginResult(new ClaimsPrincipal(new ClaimsIdentity([new Claim("sub", "private-fixture-principal")], "fixture")))),
                    _ => throw new InvalidOperationException("private-provider-exception")
                };
            }
        }

        private sealed class ChunkedLoginContent(string json) : HttpContent {
            protected override bool TryComputeLength(out long length) {
                // Let the test transport stream the body without advertising its size.
                length = 0;
                return false;
            }
            protected override async Task SerializeToStreamAsync(Stream stream, TransportContext? context) {
                // Send the JSON in two writes to exercise streamed request handling.
                var bytes = Encoding.UTF8.GetBytes(json);
                await stream.WriteAsync(bytes.AsMemory(0, 1));
                await stream.WriteAsync(bytes.AsMemory(1));
            }
        }

        // methods
        [Theory]
        [InlineData(false, 404)]
        [InlineData(true, 200)]
        public async Task LoginEndpointIsOptInAndCanExposeAnEmptyCatalog(bool configured, int expected) {
            // Verify that the generic endpoint configuration controls HTTP exposure independently of providers.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration { Endpoints = configured ? [LoginMount("/sign-in")] : [] });
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);
            using var discovery = await Send(client, "/sign-in/providers");
            Assert.Equal(expected, (int)discovery.StatusCode);
            if (configured) {
                using var catalog = await ReadLoginJson(discovery);
                Assert.Empty(catalog.RootElement.EnumerateArray());
                AssertLoginHttpStatus(discovery, HttpStatusCode.OK);
                using var missing = await LoginPostAsync(client, "/sign-in/providers/none", "{}");
                AssertLoginHttpStatus(missing, HttpStatusCode.NotFound);
                using var refresh = await LoginPostAsync(client, "/sign-in/refresh", """{"refreshToken":"unavailable"}""");
                AssertLoginHttpStatus(refresh, HttpStatusCode.NotFound);
            }
            using var document = await Send(client, "/sign-in/openapi.json");
            Assert.Equal(HttpStatusCode.NotFound, document.StatusCode);
        }
        [Fact]
        public async Task LoginEndpointDiscoveryUsesOnlyOrderedPublicMetadata() {
            // Use two mounts and a deliberately different host serializer to check the public discovery representation.
            var builder = CreateBuilder();
            builder.Services.ConfigureHttpJsonOptions(options => options.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseUpper);
            var probe = new LoginProbe();
            builder.Services.AddSingleton(probe);
            builder.AddXShell(new ServerConfiguration {
                Auth = new() { Login = new() { Providers = new() {
                    ["first"] = LoginDeclaration("First login", new { value = "private-one" }),
                    ["Second"] = LoginDeclaration("Second login", new { value = "private-two" })
                } } },
                Endpoints = [LoginMount("/one"), LoginMount("/")]
            });
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            Assert.Null(app.Services.GetService<IAuthenticationSchemeProvider>());
            using var client = Client(app);
            foreach (var path in new[] { "/one/providers", "/providers" }) {
                using var response = await Send(client, path);
                using var document = await ReadLoginJson(response);
                AssertLoginHttpStatus(response, HttpStatusCode.OK);
                Assert.Equal(new[] { "first", "Second" }, document.RootElement.EnumerateArray().Select(item => item.GetProperty("id").GetString()));
                Assert.Equal(new[] { "First login", "Second login" }, document.RootElement.EnumerateArray().Select(item => item.GetProperty("label").GetString()));
                Assert.All(document.RootElement.EnumerateArray(), item => {
                    Assert.Equal(new[] { "id", "label", "description" }, item.EnumerateObject().Select(property => property.Name));
                    Assert.Equal("Test Login Provider", item.GetProperty("description").GetString());
                });
            }
            Assert.Equal(2, probe.Created);
            Assert.Equal(2, probe.Disposed);
        }
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task LoginEndpointConfirmsPasswordAuthenticationWithoutEstablishingASession(bool configureIssuer) {
            // Invoke the built-in provider without an HTTP scheme and observe the request principal after dispatch.
            const string path = "/api/login/providers/local";
            var builder = CreateBuilder();
            var issuer = new IssuerProbe();
            builder.Services.AddSingleton(issuer);
            var providers = new Dictionary<string, ServerConfiguration.LoginProvider> { ["local"] = PasswordLoginDeclaration("Local") };
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    IdentityStore = PasswordLoginStore(),
                    Login = configureIssuer ? new() { Providers = providers, TokenIssuer = IssuerDeclaration(new { prefix = "fixture" }) }
                        : new() { Providers = providers }
                },
                Endpoints = [LoginMount("/api/login")]
            });
            await using var app = builder.Build();
            var authenticated = false;
            app.Use(async (context, next) => {
                context.Response.Headers.CacheControl = "private, max-age=0";
                await next(context);
                authenticated |= context.User.Identities.Any(identity => identity.IsAuthenticated);
            });
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);
            using var start = await LoginPostAsync(client, path, "{}");
            using var challenge = await ReadLoginJson(start);
            AssertLoginHttpStatus(start, HttpStatusCode.OK);
            Assert.True(start.Headers.CacheControl?.Private);
            Assert.Equal(TimeSpan.Zero, start.Headers.CacheControl?.MaxAge);
            Assert.Equal(new[] { "status", "challenge" }, challenge.RootElement.EnumerateObject().Select(property => property.Name));
            Assert.Equal("challenge", challenge.RootElement.GetProperty("status").GetString());
            var form = challenge.RootElement.GetProperty("challenge");
            Assert.Equal("form", form.GetProperty("type").GetString());
            Assert.True(form.GetProperty("schema").GetProperty("properties").GetProperty("password").GetProperty("writeOnly").GetBoolean());

            // Preserve a protocol failure as HTTP 200 and never serialize the successful internal result.
            var failureInput = JsonSerializer.Serialize(new { data = new { username = LoginSubject, password = "wrong-password" } });
            using var failure = await LoginPostAsync(client, path, failureInput);
            AssertLoginHttpStatus(failure, HttpStatusCode.OK);
            Assert.Equal("""{"status":"failure","message":"Sign-in failed."}""", await failure.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
            Assert.Empty(failure.Headers.WwwAuthenticate);
            Assert.Equal(0, issuer.Issued);
            var successInput = JsonSerializer.Serialize(new { data = new { username = LoginSubject, password = LoginPassword } });
            using var success = await LoginPostAsync(client, path, successInput);
            AssertLoginHttpStatus(success, HttpStatusCode.OK);
            using var payload = await ReadLoginJson(success);
            if (configureIssuer) {
                var tokens = payload.RootElement.GetProperty("tokens");
                Assert.Equal($"fixture:{LoginSubject}", tokens.GetProperty("access").GetProperty("value").GetString());
                Assert.Equal("fixture-refresh", tokens.GetProperty("refresh").GetProperty("value").GetString());
                Assert.Equal(new[] { "status", "tokens" }, payload.RootElement.EnumerateObject().Select(property => property.Name));
            } else {
                Assert.Equal("""{"status":"success"}""", payload.RootElement.GetRawText());
            }
            Assert.False(success.Headers.Contains("Set-Cookie"));
            Assert.Empty(success.Headers.WwwAuthenticate);
            Assert.False(authenticated);
            Assert.Equal(configureIssuer ? 2 : 0, issuer.Created);
            Assert.Equal(configureIssuer ? 1 : 0, issuer.Issued);

            using var unknown = await LoginPostAsync(client, "/api/login/providers/unknown", "{}");
            using var wrongCase = await LoginPostAsync(client, "/api/login/providers/Local", "{}");
            AssertLoginHttpStatus(unknown, HttpStatusCode.NotFound);
            AssertLoginHttpStatus(wrongCase, HttpStatusCode.NotFound);
        }
        [Fact]
        public async Task LoginEndpointCarriesSuccessiveChallengesAcrossRequestScopes() {
            // Exchange different challenge types through the same HTTP operation with a fresh provider per request.
            const string path = "/login/providers/fixture";
            var builder = CreateBuilder();
            builder.Services.ConfigureHttpJsonOptions(options => options.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseUpper);
            builder.Services.AddSingleton<HttpLoginProbe>();
            builder.AddXShell(new ServerConfiguration { Auth = HttpLoginAuth(), Endpoints = [LoginMount("/login")] });
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);
            using var start = await LoginPostAsync(client, path, "{}");
            using var first = await ReadLoginJson(start);
            var data = """{"Nested-Key":[{"answer":true},2,null]}""";
            var firstReference = first.RootElement.GetProperty("transaction").GetString();
            Assert.Equal("opaque+/one", firstReference);
            using var next = await LoginPostAsync(client, path, $$"""{"transaction":"{{firstReference}}","data":{{data}}}""", "application/vnd.xshell+json");
            using var second = await ReadLoginJson(next);
            var challenge = second.RootElement.GetProperty("challenge");
            Assert.Equal("fixture-action", challenge.GetProperty("type").GetString());
            Assert.False(challenge.GetProperty("schema").GetBoolean());
            Assert.Equal(new[] { 1, 2 }, challenge.GetProperty("data").EnumerateArray().Select(item => item.GetInt32()));
            Assert.Equal("Continue", second.RootElement.GetProperty("message").GetString());
            Assert.Equal(data, second.RootElement.GetProperty("data").GetProperty("input").GetRawText());
            var secondReference = second.RootElement.GetProperty("transaction").GetString();
            Assert.Equal("opaque+/two", secondReference);
            using var finish = await LoginPostAsync(client, path, $$"""{"transaction":"{{secondReference}}"}""");
            using var complete = await ReadLoginJson(finish);
            Assert.Equal(new[] { "status", "data" }, complete.RootElement.EnumerateObject().Select(item => item.Name));
            Assert.Equal("success", complete.RootElement.GetProperty("status").GetString());
            Assert.DoesNotContain("private-fixture-principal", complete.RootElement.GetRawText());
            Assert.Equal(new[] { 2, 3, 4 }, new[] { first, second, complete }.Select(item => item.RootElement.GetProperty("data").GetProperty("instance").GetInt32()));
            foreach (var response in new[] { start, next, finish }) AssertLoginHttpStatus(response, HttpStatusCode.OK);
        }
        [Fact]
        public async Task LoginEndpointRejectsInvalidBodiesAndCapsDeclaredAndStreamedInput() {
            // Mount distinct size limits and observe that invalid input never activates the provider.
            const string path = "/login/providers/fixture";
            var builder = CreateBuilder();
            var probe = new HttpLoginProbe();
            builder.Services.AddSingleton(probe);
            builder.AddXShell(new ServerConfiguration {
                Auth = HttpLoginAuth(), Endpoints = [LoginMount("/login"), LoginMount("/small", options: new { maxRequestBodyBytes = 12 })]
            });
            await using var app = builder.Build();
            var streamed = false;
            app.Use(async (context, next) => {
                if (context.Request.Headers.TransferEncoding.Count > 0) streamed = context.Request.ContentLength == null;
                await next(context);
            });
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);
            foreach (var body in new[] { "", "{", "[]", "null", "{} {}", """{"user":"test"}""", """{"Transaction":"test"}""",
                """{"transaction":null}""", """{"transaction":1}""", """{"data":null}""", """{"data":[]}""",
                """{"transaction":"a","\u0074ransaction":"b"}""", """{"data":{},"data":{}}""", """{"data":{"a":1,"a":2}}""",
                "{\"data\":{\"deep\":" + new string('[', 33) + "0" + new string(']', 33) + "}}" }) {
                using var response = await LoginPostAsync(client, path, body);
                AssertLoginHttpStatus(response, HttpStatusCode.BadRequest);
                Assert.Empty(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
            }
            foreach (var mediaType in new[] { "text/json", "application/json; charset=utf-16" }) {
                using var response = await LoginPostAsync(client, path, "{}", mediaType);
                AssertLoginHttpStatus(response, HttpStatusCode.UnsupportedMediaType);
            }
            using var declared = await LoginPostAsync(client, path, "{}" + new string(' ', 65535));
            AssertLoginHttpStatus(declared, HttpStatusCode.RequestEntityTooLarge);
            using var small = await LoginPostAsync(client, "/small/providers/fixture", "{}" + new string(' ', 11));
            AssertLoginHttpStatus(small, HttpStatusCode.RequestEntityTooLarge);
            using var oversized = new HttpRequestMessage(HttpMethod.Post, "/small/providers/fixture") { Content = new ChunkedLoginContent("{}" + new string(' ', 11)) };
            oversized.Headers.TransferEncodingChunked = true;
            oversized.Content.Headers.ContentType = new("application/json");
            using var chunked = await client.SendAsync(oversized, TestContext.Current.CancellationToken);
            Assert.True(streamed);
            AssertLoginHttpStatus(chunked, HttpStatusCode.RequestEntityTooLarge);
            Assert.Equal(1, probe.Created);
            Assert.Equal(0, probe.Called);

            // A request at either limit is still accepted, and unexpected provider errors remain sanitized.
            using var defaultBoundary = await LoginPostAsync(client, path, "{}" + new string(' ', 65534));
            using var customBoundary = await LoginPostAsync(client, "/small/providers/fixture", "{}" + new string(' ', 10));
            AssertLoginHttpStatus(defaultBoundary, HttpStatusCode.OK);
            AssertLoginHttpStatus(customBoundary, HttpStatusCode.OK);
            using var failed = await LoginPostAsync(client, path, """{"transaction":"private-input"}""");
            AssertLoginHttpStatus(failed, HttpStatusCode.InternalServerError);
            Assert.Empty(await failed.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        [Fact]
        public async Task LoginEndpointUsesOnlyTheTrustedProxyScheme() {
            // Simulate forwarding from trusted and untrusted immediate peers using the normal server configuration.
            var builder = CreateBuilder();
            var probe = new HttpLoginProbe();
            builder.Services.AddSingleton(probe);
            AddHttpCredentialIssuer(builder, new() { Refresh = (_, _, _) => ValueTask.FromResult<TokenResult?>(new(CreateHttpToken("renewed"))) });
            builder.AddXShell(new ServerConfiguration {
                Server = new() { TrustedProxies = ["192.0.2.10"] }, Auth = HttpLoginAuth(), Endpoints = [LoginMount("/login")]
            });
            await using var app = builder.Build();
            app.Use(async (context, next) => {
                context.Connection.RemoteIpAddress = IPAddress.Parse(context.Request.Headers["X-Test-Peer"].ToString());
                await next(context);
            });
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);
            foreach (var (peer, expected) in new[] { ("192.0.2.11", HttpStatusCode.Forbidden), ("192.0.2.10", HttpStatusCode.OK) }) {
                foreach (var method in new[] { HttpMethod.Get, HttpMethod.Post }) {
                    var target = method == HttpMethod.Get ? "providers" : "providers/fixture";
                    using var request = new HttpRequestMessage(method, "http://localhost/login/" + target);
                    request.Headers.Add("X-Test-Peer", peer);
                    request.Headers.Add("X-Forwarded-For", "192.0.2.20");
                    request.Headers.Add("X-Forwarded-Proto", "https");
                    if (method == HttpMethod.Post) request.Content = new StringContent(expected == HttpStatusCode.OK ? "{}" : "{", Encoding.UTF8, "application/json");
                    using var response = await client.SendAsync(request, TestContext.Current.CancellationToken);
                    AssertLoginHttpStatus(response, expected);
                    Assert.Null(response.Headers.Location);
                }
                using var renewal = new HttpRequestMessage(HttpMethod.Post, "http://localhost/login/refresh") {
                    Content = new StringContent("""{"refreshToken":"opaque"}""", Encoding.UTF8, "application/json")
                };
                renewal.Headers.Add("X-Test-Peer", peer);
                renewal.Headers.Add("X-Forwarded-For", "192.0.2.20");
                renewal.Headers.Add("X-Forwarded-Proto", "https");
                using var refreshed = await client.SendAsync(renewal, TestContext.Current.CancellationToken);
                AssertLoginHttpStatus(refreshed, expected);
                Assert.Null(refreshed.Headers.Location);
            }
            Assert.Equal(1, probe.Called);
        }
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public void HttpsAuthEndpointsRejectImplicitForwardingWithoutConfiguredHttpSchemes(bool login) {
            // Validate native forwarding settings at startup even when no request scheme or policy is configured.
            var builder = CreateBuilder();
            builder.Configuration["ForwardedHeaders_Enabled"] = "true";
            var endpoint = login ? LoginMount("/login") : MeMount("/me", null);
            var error = Assert.Throws<ServerConfigurationException>(() => builder.AddXShell(new ServerConfiguration { Endpoints = [endpoint] }));
            Assert.Contains("Configure trusted proxies explicitly", error.Message);
        }
        [Fact]
        public async Task LoginEndpointLimitsInflightExchangesAndPropagatesCancellation() {
            // Hold the endpoint's eight slots and cancel an admitted request while the provider is running.
            const string path = "/login/providers/fixture";
            var builder = CreateBuilder();
            var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var probe = new HttpLoginProbe { Hold = gate };
            builder.Services.AddSingleton(probe);
            builder.AddXShell(new ServerConfiguration { Auth = HttpLoginAuth(), Endpoints = [LoginMount("/login")] });
            await using var app = builder.Build();
            app.UseXShell();
            var cancellation = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellation);
            using var client = Client(app);
            using var abort = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
            using var aborting = new HttpRequestMessage(HttpMethod.Post, path) { Content = new StringContent("{}", Encoding.UTF8, "application/json") };
            var canceled = client.SendAsync(aborting, abort.Token);
            var admitted = Enumerable.Range(0, 7).Select(_ => LoginPostAsync(client, path, "{}")).ToArray();
            try {
                await probe.Saturated.Task.WaitAsync(TimeSpan.FromSeconds(5), cancellation);
                using var excess = await LoginPostAsync(client, path, "{}").WaitAsync(TimeSpan.FromSeconds(5), cancellation);
                AssertLoginHttpStatus(excess, HttpStatusCode.TooManyRequests);
                Assert.Equal(8, probe.Called);
                Assert.Equal(9, probe.Created);

                await abort.CancelAsync();
                await probe.Canceled.Task.WaitAsync(TimeSpan.FromSeconds(5), cancellation);
                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => canceled);
            } finally {
                gate.TrySetResult();
                foreach (var response in await Task.WhenAll(admitted)) {
                    using (response) AssertLoginHttpStatus(response, HttpStatusCode.OK);
                }
            }
        }
        [Fact]
        public async Task LoginEndpointKeepsOpenApiPolicySeparateFromAnonymousOperations() {
            // Exercise a protected document, a public document, and a separate middleware authorization boundary.
            var builder = CreateBuilder();
            builder.Services.AddSingleton<HttpLoginProbe>();
            var auth = HttpLoginAuth();
            auth.Authentication.Schemes["api"] = Scheme<ApiKeyAuthentication>(new { credentials = new { admin = new { secretHash = Hash(WriterKey) } } });
            auth.Authorization.Policies["admins"] = new() { Schemes = ["api"] };
            builder.AddXShell(new ServerConfiguration {
                Auth = auth, Middlewares = [Mount("/gated", "admins")],
                Endpoints = [LoginMount("/login", "admins", true), LoginMount("/public", openApi: true), LoginMount("/gated/login")]
            });
            await using var app = builder.Build();
            app.UsePathBase("/edge");
            app.Use((context, next) => {
                context.Response.Headers.CacheControl = "private, no-cache, max-age=0";
                return next(context);
            });
            app.UseRouting();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);
            using var discovery = await Send(client, "/edge/login/providers");
            using var submit = await LoginPostAsync(client, "/edge/login/providers/fixture", "{}");
            using var renewal = await LoginPostAsync(client, "/edge/login/refresh", """{"refreshToken":"opaque"}""");
            AssertLoginHttpStatus(discovery, HttpStatusCode.OK);
            AssertLoginHttpStatus(submit, HttpStatusCode.OK);
            AssertLoginHttpStatus(renewal, HttpStatusCode.NotFound);
            Assert.True(renewal.Headers.CacheControl?.Private);
            Assert.True(renewal.Headers.CacheControl?.NoCache);
            Assert.Equal(TimeSpan.Zero, renewal.Headers.CacheControl?.MaxAge);
            using var denied = await Send(client, "/edge/login/openapi.json");
            using var gated = await LoginPostAsync(client, "/edge/gated/login/providers/fixture", "{}");
            using var gatedRenewal = await LoginPostAsync(client, "/edge/gated/login/refresh", """{"refreshToken":"opaque"}""");
            Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
            Assert.Equal(HttpStatusCode.Unauthorized, gated.StatusCode);
            Assert.Equal(HttpStatusCode.Unauthorized, gatedRenewal.StatusCode);
            Assert.True(gated.Headers.CacheControl?.NoStore);
            using var authorized = await Send(client, "/edge/login/openapi.json", "X-API-Key", WriterKey);
            using var anonymous = await Send(client, "/edge/public/openapi.json");
            Assert.Equal(HttpStatusCode.OK, authorized.StatusCode);
            Assert.Equal(HttpStatusCode.OK, anonymous.StatusCode);

            // Verify the route-group metadata as well as native authorization behavior.
            var routes = ((IEndpointRouteBuilder)app).DataSources.SelectMany(source => source.Endpoints).OfType<RouteEndpoint>();
            var group = routes.Where(route => route.RoutePattern.RawText!.StartsWith("/login/", StringComparison.Ordinal)).ToArray();
            Assert.Equal(4, group.Length);
            foreach (var route in group) {
                Assert.Equal("admins", route.Metadata.GetMetadata<IAuthorizeData>()?.Policy);
                Assert.Equal(!route.RoutePattern.RawText!.EndsWith("/openapi.json", StringComparison.Ordinal), route.Metadata.GetMetadata<IAllowAnonymous>() != null);
            }

            using var document = JsonDocument.Parse(await authorized.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
            var spec = document.RootElement;
            Assert.StartsWith("3.0.", spec.GetProperty("openapi").GetString());
            Assert.Equal("/edge/login", Assert.Single(spec.GetProperty("servers").EnumerateArray()).GetProperty("url").GetString());
            var paths = spec.GetProperty("paths");
            Assert.Equal(3, paths.GetPropertyCount());
            var get = paths.GetProperty("/providers").GetProperty("get");
            Assert.False(get.TryGetProperty("security", out _));
            var discoverySchema = GetLoginSchema(spec, get.GetProperty("responses").GetProperty("200").GetProperty("content").GetProperty("application/json").GetProperty("schema"));
            var metadata = GetLoginSchema(spec, discoverySchema.GetProperty("items"));
            Assert.Equal(new[] { "id", "label", "description" }, metadata.GetProperty("properties").EnumerateObject().Select(property => property.Name));
            var post = paths.GetProperty("/providers/{id}").GetProperty("post");
            Assert.False(post.TryGetProperty("security", out _));
            var id = Assert.Single(post.GetProperty("parameters").EnumerateArray());
            Assert.Equal("id", id.GetProperty("name").GetString());
            Assert.Equal("path", id.GetProperty("in").GetString());
            Assert.True(id.GetProperty("required").GetBoolean());
            var request = post.GetProperty("requestBody");
            Assert.True(request.GetProperty("required").GetBoolean());
            var envelope = request.GetProperty("content").GetProperty("application/json").GetProperty("schema");
            Assert.False(envelope.GetProperty("additionalProperties").GetBoolean());
            Assert.Equal("string", envelope.GetProperty("properties").GetProperty("transaction").GetProperty("type").GetString());
            Assert.Equal("object", envelope.GetProperty("properties").GetProperty("data").GetProperty("type").GetString());
            var responses = post.GetProperty("responses");
            Assert.Equal(new[] { "200", "400", "403", "404", "413", "415", "429", "500" }, responses.EnumerateObject().Select(property => property.Name).Order());
            var response = responses.GetProperty("200").GetProperty("content").GetProperty("application/json").GetProperty("schema");
            Assert.Equal("status", Assert.Single(response.GetProperty("required").EnumerateArray()).GetString());
            Assert.Equal("tokens", Assert.Single(response.GetProperty("not").GetProperty("required").EnumerateArray()).GetString());
            var alternatives = response.GetProperty("oneOf").EnumerateArray().ToArray();
            Assert.Equal(2, alternatives.Length);
            Assert.Equal("challenge", Assert.Single(alternatives[0].GetProperty("required").EnumerateArray()).GetString());
            Assert.Equal(new[] { "success", "failure" }, alternatives[1].GetProperty("properties").GetProperty("status").GetProperty("enum")
                .EnumerateArray().Select(value => value.GetString()));
            Assert.Equal(new[] { "transaction", "challenge" }, alternatives[1].GetProperty("not").GetProperty("anyOf").EnumerateArray()
                .Select(rule => Assert.Single(rule.GetProperty("required").EnumerateArray()).GetString()));
            var members = response.GetProperty("properties");
            Assert.Equal(new[] { "challenge", "data", "message", "status", "tokens", "transaction" }, members.EnumerateObject().Select(property => property.Name).Order());
            Assert.Equal(new[] { "challenge", "success", "failure" }, members.GetProperty("status").GetProperty("enum").EnumerateArray().Select(value => value.GetString()));
            var challenge = members.GetProperty("challenge").GetProperty("properties");
            Assert.Equal(new[] { "object", "boolean" }, challenge.GetProperty("schema").GetProperty("anyOf").EnumerateArray().Select(value => value.GetProperty("type").GetString()));

            // Renewal publishes the shared credential schema and describes rejection without an auth challenge.
            var refresh = paths.GetProperty("/refresh").GetProperty("post");
            Assert.False(refresh.TryGetProperty("security", out _));
            var refreshRequest = refresh.GetProperty("requestBody").GetProperty("content").GetProperty("application/json").GetProperty("schema");
            Assert.Equal("refreshToken", Assert.Single(refreshRequest.GetProperty("required").EnumerateArray()).GetString());
            Assert.Equal("string", refreshRequest.GetProperty("properties").GetProperty("refreshToken").GetProperty("type").GetString());
            Assert.False(refreshRequest.GetProperty("additionalProperties").GetBoolean());
            var refreshResponses = refresh.GetProperty("responses");
            Assert.Equal(new[] { "200", "400", "401", "403", "404", "413", "415", "429", "500" },
                refreshResponses.EnumerateObject().Select(property => property.Name).Order());
            var renewalSchema = refreshResponses.GetProperty("200").GetProperty("content").GetProperty("application/json").GetProperty("schema");
            Assert.Equal("tokens", Assert.Single(renewalSchema.GetProperty("required").EnumerateArray()).GetString());
            var tokens = renewalSchema.GetProperty("properties").GetProperty("tokens");
            Assert.True(JsonElement.DeepEquals(members.GetProperty("tokens").GetProperty("properties"), tokens.GetProperty("properties")));
            Assert.Equal("access", Assert.Single(tokens.GetProperty("required").EnumerateArray()).GetString());
            var access = tokens.GetProperty("properties").GetProperty("access");
            Assert.Equal(new[] { "expiresAt", "value" }, access.GetProperty("required").EnumerateArray().Select(value => value.GetString()).Order());
            Assert.Equal("date-time", access.GetProperty("properties").GetProperty("expiresAt").GetProperty("format").GetString());
            Assert.DoesNotContain("LoginResult", spec.GetRawText());
            Assert.DoesNotContain("ClaimsPrincipal", spec.GetRawText());
            Assert.DoesNotContain("privateKeyPem", spec.GetRawText());
        }
        [Theory]
        [InlineData("""{"maxRequestBodyBytes":0}""")]
        [InlineData("""{"maxRequestBodyBytes":1048577}""")]
        public async Task LoginEndpointRejectsInvalidSizeOptionsBeforeListening(string json) {
            // Bind the ordinary endpoint declaration and let its startup constructor reject the invalid bound.
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration { Endpoints = [LoginMount("/login", options: JsonSerializer.Deserialize<JsonElement>(json))] });
            await using var app = builder.Build();
            var error = Assert.Throws<ServerConfigurationException>(app.UseXShell);
            Assert.Contains("options.maxRequestBodyBytes", error.Message);
        }
        [Fact]
        public void LoginEndpointRejectsUnsupportedOptions() {
            // Unknown options are rejected by the normal endpoint binder before activation.
            var error = Assert.Throws<ServerConfigurationException>(() => CreateBuilder().AddXShell(
                new ServerConfiguration { Endpoints = [LoginMount("/login", options: new { unsupported = true })] }));
            Assert.Contains("endpoints[0].options", error.Message);
        }

        // methods private
        private static ServerConfiguration.Endpoint LoginMount(string path, string? policy = null, bool openApi = false, object? options = null) {
            // Configure a mount through the normal endpoint declaration.
            return new() { Path = path, Handler = typeof(LoginEndpoint).FullName!, Authorization = policy, OpenApi = openApi,
                Options = JsonSerializer.SerializeToElement(options ?? new { }) };
        }
        private static ServerConfiguration.AuthOptions HttpLoginAuth() {
            // Configure a synthetic HTTP provider through the existing registrar binding.
            return new() { Login = new() { Providers = new() { ["fixture"] = LoginDeclaration("Fixture", new { }, typeof(HttpLoginFixtureRegistrar)) } } };
        }
        private static async Task<HttpResponseMessage> LoginPostAsync(HttpClient client, string path, string json, string mediaType = "application/json") {
            // Submit a JSON exchange while retaining control of its content type for negative cases.
            using var request = new HttpRequestMessage(HttpMethod.Post, path);
            request.Content = new StringContent(json, Encoding.UTF8);
            request.Content.Headers.ContentType = System.Net.Http.Headers.MediaTypeHeaderValue.Parse(mediaType);
            return await client.SendAsync(request, TestContext.Current.CancellationToken);
        }
        private static void AssertLoginHttpStatus(HttpResponseMessage response, HttpStatusCode expected) {
            // Require the cache boundary on both successful outcomes and HTTP errors.
            Assert.Equal(expected, response.StatusCode);
            Assert.True(response.Headers.CacheControl?.NoStore);
        }
        private static async Task<JsonDocument> ReadLoginJson(HttpResponseMessage response) {
            // Read a successful public response without requiring cache directives beyond no-store.
            AssertLoginHttpStatus(response, HttpStatusCode.OK);
            Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
            return JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        private static JsonElement GetLoginSchema(JsonElement spec, JsonElement schema) {
            // Follow native OpenAPI schema references when ASP.NET Core factors a model into components.
            return schema.TryGetProperty("$ref", out var reference)
                ? spec.GetProperty("components").GetProperty("schemas").GetProperty(reference.GetString()!.Split('/')[^1])
                : schema;
        }
    }
}
