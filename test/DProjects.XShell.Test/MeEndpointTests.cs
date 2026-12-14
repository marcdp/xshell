using System.Net;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Serialization;
using DProjects.XShell.Endpoints;
using DProjects.XShell.Middlewares;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Configuration;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace DProjects.XShell.Test {

    // Verifies identity disclosure, authentication ticket selection, and policy enforcement at the identity endpoint.
    public sealed partial class ServerSecurityTests {

        // inner classes
        public sealed class MeHostHandler(IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder) :
            AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder) {
            internal static readonly DateTimeOffset Expires = new(2031, 1, 2, 3, 4, 5, TimeSpan.FromHours(2));

            protected override Task<AuthenticateResult> HandleAuthenticateAsync() {
                // Include an unrelated unauthenticated identity and private ticket properties to exercise response boundaries.
                var anonymous = new ClaimsIdentity([new Claim("sub", "anonymous"), new Claim("role", "anonymous")]);
                var identity = new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, "native-subject", ClaimValueTypes.String, Issuer),
                    new Claim("role", "reader")], Scheme.Name);
                var properties = new AuthenticationProperties { ExpiresUtc = Expires };
                properties.StoreTokens([new AuthenticationToken { Name = "access_token", Value = "private-ticket-token" }]);
                var ticket = new AuthenticationTicket(new ClaimsPrincipal(new[] { anonymous, identity }), properties, Scheme.Name);
                return Task.FromResult(AuthenticateResult.Success(ticket));
            }
        }

        // methods
        [Fact]
        public async Task Me_ApiKeyReturnsOnlySelectedClaimsAndEnforcesTransportPolicyAndRoute() {
            // Verify that me API key returns only selected claims and enforces transport policy and route.
            var api = Scheme<ApiKeyAuthentication>(new { credentials = new {
                writer = new { secretHash = Hash(WriterKey), claims = new[] {
                    new { type = "iss", value = Issuer }, new { type = "sub", value = "writer-id" }, new { type = "sub", value = "writer-id" },
                    new { type = "name", value = "Writer" }, new { type = "role", value = "writer" }, new { type = "role", value = "reviewer" },
                    new { type = "Role", value = "private-role" }, new { type = "email", value = "writer@example.test" },
                    new { type = "exp", value = "1980000000" }, new { type = "exp", value = "1990000000" }
                } },
                reader = new { secretHash = Hash(ReaderKey), claims = new[] {
                    new { type = "name", value = "Reader" }, new { type = "email", value = "reader@example.test" }
                } }
            } });
            const string path = "/api/auth/me";
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    Authentication = new() { Schemes = new() { ["api"] = api } },
                    Authorization = new() { Policies = new() {
                        ["authenticated"] = new() { Schemes = ["api"] }, ["writer"] = new() { Schemes = ["api"], Roles = ["writer"] }
                    } }
                },
                Endpoints = [
                    MeMount(path, "authenticated", new { claims = new[] { "role", "name" } }, openApi: true),
                    MeMount("/api/default-claims", "authenticated"), MeMount("/api/empty-claims", "authenticated", new { claims = Array.Empty<string>() }),
                    MeMount("/api/writer", "writer"), MeMount("/api/no-policy", null)
                ],
                Middlewares = [new() {
                    Handler = typeof(AppMiddleware).FullName!,
                    Options = JsonSerializer.SerializeToElement(new { root = "module:x-demo:0.9.0", repositories = new[] { "/repository/index.json" } })
                }]
            });
            await using var app = builder.Build();
            app.UseXShell();
            app.MapGet(path + "/child", () => "downstream").RequireAuthorization("writer");
            var cancellation = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellation);
            using var client = Client(app);

            // Return just the caller's claim values in declaration order, even with repeated types and a subject in the query.
            foreach (var target in new[] { path, path + "/", path + "?subject=reader" }) {
                using var response = await Send(client, target, "X-API-Key", WriterKey);
                using var json = await ReadIdentity(response);
                AssertIdentity(json.RootElement, Issuer, "writer-id", null, ("name", "Writer"), ("role", "writer"), ("role", "reviewer"));
                var body = json.RootElement.GetRawText();
                Assert.DoesNotContain(WriterKey, body);
                Assert.DoesNotContain(Hash(WriterKey), body);
                Assert.DoesNotContain("writer@example.test", body);
            }
            using (var response = await Send(client, path, "X-API-Key", ReaderKey)) {
                using var json = await ReadIdentity(response);
                AssertIdentity(json.RootElement, null, null, null, ("name", "Reader"));
            }
            foreach (var target in new[] { "/api/default-claims", "/api/empty-claims" }) {
                using var response = await Send(client, target, "X-API-Key", WriterKey);
                using var json = await ReadIdentity(response);
                AssertIdentity(json.RootElement, Issuer, "writer-id", null);
            }

            // The service policy owns challenges and forbids. Me also requires authentication without a policy.
            using var missing = await Send(client, path);
            using var missingTrailingSlash = await Send(client, path + "/");
            using var invalid = await Send(client, path, "X-API-Key", "invalid-key");
            using var noPolicy = await Send(client, "/api/no-policy");
            using var insecure = await Send(client, "http://localhost" + path, "X-API-Key", WriterKey);
            foreach (var rejected in new[] { missing, missingTrailingSlash, invalid, noPolicy, insecure }) {
                await AssertRejected(rejected, HttpStatusCode.Unauthorized);
            }
            using var denied = await Send(client, "/api/writer", "X-API-Key", ReaderKey);
            await AssertRejected(denied, HttpStatusCode.Forbidden);

            // The exact-root fallback enforces the service policy before returning 405.
            foreach (var (method, target) in new[] { (HttpMethod.Post, "/api/writer"), (HttpMethod.Head, "/api/writer/") }) {
                using var anonymousRequest = new HttpRequestMessage(method, target);
                using var anonymousResponse = await client.SendAsync(anonymousRequest, cancellation);
                await AssertRejected(anonymousResponse, HttpStatusCode.Unauthorized);
                using var forbiddenRequest = new HttpRequestMessage(method, target);
                forbiddenRequest.Headers.Add("X-API-Key", ReaderKey);
                using var forbiddenResponse = await client.SendAsync(forbiddenRequest, cancellation);
                await AssertRejected(forbiddenResponse, HttpStatusCode.Forbidden);
                using var request = new HttpRequestMessage(method, target);
                request.Headers.Add("X-API-Key", WriterKey);
                using var response = await client.SendAsync(request, cancellation);
                await AssertRejected(response, HttpStatusCode.MethodNotAllowed);
                Assert.Equal("GET", Assert.Single(response.Content.Headers.Allow));
            }

            // The independent child uses its own policy. Unregistered URLs under the API prefix reach the host's 404.
            using var child = await Send(client, path + "/child", "X-API-Key", WriterKey);
            Assert.Equal(HttpStatusCode.OK, child.StatusCode);
            Assert.Equal("downstream", await child.Content.ReadAsStringAsync(cancellation));
            using var anonymousChild = await Send(client, path + "/child");
            using var forbiddenChild = await Send(client, path + "/child", "X-API-Key", ReaderKey);
            Assert.Equal(HttpStatusCode.Unauthorized, anonymousChild.StatusCode);
            Assert.Equal(HttpStatusCode.Forbidden, forbiddenChild.StatusCode);
            foreach (var target in new[] { path + "/unregistered", path + "-other" }) {
                using var unmatched = await Send(client, target);
                Assert.Equal(HttpStatusCode.NotFound, unmatched.StatusCode);
                Assert.Null(unmatched.Headers.CacheControl);
            }

            // Both the document and SPA fallback remain reachable through their normal paths.
            using var friendly = await Send(client, "/friendly");
            Assert.Equal("text/html", friendly.Content.Headers.ContentType?.MediaType);
            using var hiddenDocument = await Send(client, path + "/openapi.json");
            await AssertRejected(hiddenDocument, HttpStatusCode.Unauthorized);
            using var document = await Send(client, path + "/openapi.json", "X-API-Key", WriterKey);
            using var specification = await ReadIdentity(document);
            var root = specification.RootElement;
            Assert.Equal("Identity API", root.GetProperty("info").GetProperty("title").GetString());
            Assert.Equal(path, root.GetProperty("servers")[0].GetProperty("url").GetString());
            var serviceRoot = Assert.Single(root.GetProperty("paths").EnumerateObject());
            Assert.Equal("/", serviceRoot.Name);
            var operation = Assert.Single(serviceRoot.Value.EnumerateObject());
            Assert.Equal("get", operation.Name);
            Assert.True(Assert.Single(operation.Value.GetProperty("security").EnumerateArray()).TryGetProperty("api", out _));
            var responses = operation.Value.GetProperty("responses");
            Assert.Equal(["200", "401", "403"], responses.EnumerateObject().Select(response => response.Name).Order());
            var schema = responses.GetProperty("200").GetProperty("content").GetProperty("application/json").GetProperty("schema");
            var identitySchema = ResolveSchema(root, schema);
            Assert.Equal(new[] { "claims", "expiresAt", "issuer", "subject" }, identitySchema.GetProperty("required").EnumerateArray()
                .Select(property => property.GetString()).Order());
            var properties = identitySchema.GetProperty("properties");
            Assert.Equal(new[] { "claims", "expiresAt", "issuer", "subject" }, properties.EnumerateObject().Select(property => property.Name).Order());
            foreach (var name in new[] { "issuer", "subject", "expiresAt" }) Assert.True(properties.GetProperty(name).GetProperty("nullable").GetBoolean());
            Assert.Equal("date-time", properties.GetProperty("expiresAt").GetProperty("format").GetString());
            var claims = properties.GetProperty("claims");
            Assert.Equal("array", claims.GetProperty("type").GetString());
            var claimSchema = ResolveSchema(root, claims.GetProperty("items"));
            Assert.Equal(new[] { "type", "value" }, claimSchema.GetProperty("required").EnumerateArray().Select(property => property.GetString()).Order());
            var claim = claimSchema.GetProperty("properties");
            Assert.Equal("string", claim.GetProperty("type").GetProperty("type").GetString());
            Assert.Equal("string", claim.GetProperty("value").GetProperty("type").GetString());
        }
        [Theory]
        [InlineData("iss")]
        [InlineData("sub")]
        public async Task Me_RejectsConflictingIdentityMetadata(string type) {
            // Supply conflicting authenticated claims with no additional claims requested.
            var api = Scheme<ApiKeyAuthentication>(new { credentials = new {
                writer = new { secretHash = Hash(WriterKey), claims = new[] { new { type, value = "first" }, new { type, value = "second" } } }
            } });
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    Authentication = new() { Schemes = new() { ["api"] = api } }
                },
                Endpoints = [MeMount("/me", null)]
            });
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);
            using var response = await Send(client, "/me", "X-API-Key", WriterKey);
            await AssertRejected(response, HttpStatusCode.Forbidden);
        }
        [Fact]
        public async Task Me_UsesTheValidatedJwtTicketAndRejectsAggregatedIdentities() {
            // The explicit endpoint policy establishes the JWT ticket without a default scheme.
            using var rsa = RSA.Create(2048);
            var builder = CreateBuilder();
            builder.AddXShell(new ServerConfiguration {
                Auth = new() {
                    Authentication = new() { Schemes = new() { ["api"] = ApiScheme(), ["jwt"] = JwtScheme() } },
                    Authorization = new() { Policies = new() {
                        ["token"] = new() { Schemes = ["jwt"] }, ["multi"] = new() { Schemes = ["api", "jwt"] }
                    } }
                },
                Endpoints = [MeMount("/me", "token", new { claims = new[] { "name" } }), MeMount("/multi", "multi")]
            });
            UseIssuer(builder, rsa);
            await using var app = builder.Build();
            app.UseXShell();
            app.MapGet("/me/downstream", (HttpContext context) =>
                context.User.Identities.Any(identity => identity.IsAuthenticated) || context.Features.Get<IAuthenticateResultFeature>()?.AuthenticateResult != null
                    ? "unexpected authentication" : "anonymous");
            var cancellation = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellation);
            using var client = Client(app);

            var expiration = DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.AddMinutes(5).ToUnixTimeSeconds()).UtcDateTime;
            var jwt = Token(rsa, expires: expiration);
            using var response = await Send(client, "/me", "Authorization", "Bearer " + jwt);
            using var json = await ReadIdentity(response);
            AssertIdentity(json.RootElement, Issuer, "token-subject", expiration, ("name", "token-user"));
            Assert.DoesNotContain(jwt, json.RootElement.GetRawText());

            // The public descendant receives neither the Me principal nor its ticket, even with credentials supplied.
            using var publicResponse = await Send(client, "/me/downstream");
            using var downstream = await Send(client, "/me/downstream", "Authorization", "Bearer " + jwt);
            foreach (var result in new[] { publicResponse, downstream }) {
                Assert.Equal(HttpStatusCode.OK, result.StatusCode);
                Assert.Equal("anonymous", await result.Content.ReadAsStringAsync(cancellation));
                Assert.Null(result.Headers.CacheControl);
            }
            using var expired = await Send(client, "/me", "Authorization", "Bearer " + Token(rsa, expires: DateTime.UtcNow.AddMinutes(-3)));
            await AssertRejected(expired, HttpStatusCode.Unauthorized);

            // One successful scheme is sufficient. Two successful schemes cannot describe one unambiguous Identity.
            using var onlyBearer = await Send(client, "/multi", "Authorization", "Bearer " + jwt);
            using var single = await ReadIdentity(onlyBearer);
            AssertIdentity(single.RootElement, Issuer, "token-subject", expiration);
            using var request = new HttpRequestMessage(HttpMethod.Get, "/multi");
            request.Headers.Add("Authorization", "Bearer " + jwt);
            request.Headers.Add("X-API-Key", WriterKey);
            using var multiple = await client.SendAsync(request, cancellation);
            await AssertRejected(multiple, HttpStatusCode.Forbidden);
        }
        [Fact]
        public async Task Me_AcceptsNativeAuthenticationAndIgnoresUnauthenticatedIdentities() {
            // Exercise a native default scheme and host JSON settings with a mount that has no separate policy.
            var builder = CreateBuilder();
            builder.Services.AddAuthentication("host").AddScheme<AuthenticationSchemeOptions, MeHostHandler>("host", _ => { });
            builder.Services.ConfigureHttpJsonOptions(options => {
                options.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseUpper;
                options.SerializerOptions.DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull;
            });
            builder.AddXShell(new ServerConfiguration { Endpoints = [MeMount("/me", null, new { claims = new[] { "role" } })] });
            await using var app = builder.Build();
            app.UseXShell();
            await app.StartAsync(TestContext.Current.CancellationToken);
            using var client = Client(app);

            using var response = await Send(client, "/me");
            using var json = await ReadIdentity(response);
            AssertIdentity(json.RootElement, Issuer, "native-subject", MeHostHandler.Expires.UtcDateTime, ("role", "reader"));
            Assert.DoesNotContain("private-ticket-token", json.RootElement.GetRawText());
            using var http = await Send(client, "http://localhost/me");
            await AssertRejected(http, HttpStatusCode.Unauthorized);
        }
        [Theory]
        [InlineData("""{"unknown":true}""", ".options.unknown")]
        [InlineData("""{"claims":null}""", ".options.claims")]
        [InlineData("""{"claims":"name"}""", ".options.claims")]
        [InlineData("""{"claims":[123]}""", ".options.claims")]
        [InlineData("""{"claims":[null]}""", "options.claims")]
        [InlineData("""{"claims":[" "]}""", "options.claims")]
        [InlineData("""{"claims":["name","name"]}""", "options.claims")]
        public async Task Me_RejectsInvalidOptionsAtStartup(string json, string expected) {
            // Verify that me rejects invalid options at startup.
            var error = await Assert.ThrowsAsync<ServerConfigurationException>(async () => {
                var builder = CreateBuilder();
                builder.AddXShell(new ServerConfiguration { Endpoints = [new() {
                    Handler = typeof(MeEndpoint).FullName!, Path = "/me", Options = JsonSerializer.Deserialize<JsonElement>(json)
                }] });
                await using var app = builder.Build();
                app.UseXShell();
                await app.StartAsync(TestContext.Current.CancellationToken);
            });
            Assert.Contains(expected, error.Message);
        }

        // methods private
        private static JsonElement ResolveSchema(JsonElement document, JsonElement schema) {
            // Follow the OpenAPI reference to the schema used by response assertions.
            return schema.TryGetProperty("$ref", out var reference)
                ? document.GetProperty("components").GetProperty("schemas").GetProperty(reference.GetString()!.Split('/')[^1]) : schema;
        }
        private static ServerConfiguration.Endpoint MeMount(string path, string? policy, object? options = null, bool openApi = false) {
            // Declare a Me service with the policy and options that the test exercises.
            return new() {
                Path = path, Handler = typeof(MeEndpoint).FullName!, Authorization = policy, OpenApi = openApi,
                Options = JsonSerializer.SerializeToElement(options ?? new { })
            };
        }
        private static async Task<JsonDocument> ReadIdentity(HttpResponseMessage response) {
            // Read the successful response as the endpoint's identity payload.
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
            Assert.Equal("private, no-store", response.Headers.NonValidated["Cache-Control"].ToString());
            return JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
        private static void AssertIdentity(JsonElement identity, string? issuer, string? subject, DateTime? expires, params (string Type, string Value)[] claims) {
            // Compare the identity response with the expected claims and metadata.
            Assert.Equal(4, identity.EnumerateObject().Count());
            Assert.Equal(issuer, identity.GetProperty("issuer").GetString());
            Assert.Equal(subject, identity.GetProperty("subject").GetString());
            var expiration = identity.GetProperty("expiresAt");
            if (expires == null) Assert.Equal(JsonValueKind.Null, expiration.ValueKind);
            else {
                Assert.EndsWith("Z", expiration.GetString());
                Assert.Equal(expires, expiration.GetDateTime());
            }
            Assert.Equal(claims, identity.GetProperty("claims").EnumerateArray().Select(claim => {
                Assert.Equal(2, claim.EnumerateObject().Count());
                return (Assert.IsType<string>(claim.GetProperty("type").GetString()), Assert.IsType<string>(claim.GetProperty("value").GetString()));
            }).ToArray());
        }
        private static async Task AssertRejected(HttpResponseMessage response, HttpStatusCode status) {
            // Check the denied response status and ensure it contains no identity payload.
            Assert.Equal(status, response.StatusCode);
            Assert.Equal("private, no-store", response.Headers.NonValidated["Cache-Control"].ToString());
            Assert.Empty(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        }
    }
}
