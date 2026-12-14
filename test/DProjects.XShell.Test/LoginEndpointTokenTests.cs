using System.Net;
using System.Reflection;
using System.Text;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Endpoints;
using DProjects.XShell.Services.Auth.Login;
using DProjects.XShell.Services.Auth.Tokens;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Test {

    // Checks the HTTP credential contract with opaque tokens and a request-scoped test issuer.
    public sealed partial class ServerSecurityTests {

        // inner classes
        private sealed class HttpCredentialScope {
            public Guid Id { get; } = Guid.NewGuid();
        }

        private sealed class HttpIssuerProbe {
            public Func<LoginResult, Guid, CancellationToken, ValueTask<TokenResult>> Issue { get; set; } =
                (_, _, _) => ValueTask.FromException<TokenResult>(new InvalidOperationException("Issuance was not expected."));
            public Func<string, Guid, CancellationToken, ValueTask<TokenResult?>> Refresh { get; set; } = (_, _, _) => ValueTask.FromResult<TokenResult?>(null);
        }

        private sealed class HttpCredentialIssuer(HttpIssuerProbe probe, HttpCredentialScope scope) : ITokenIssuer {
            public ValueTask<TokenResult> IssueAsync(LoginResult result, CancellationToken cancellationToken) {
                // Observe the request scope, trusted principal and cancellation token handed to the issuer.
                return probe.Issue(result, scope.Id, cancellationToken);
            }
            public ValueTask<TokenResult?> RefreshAsync(string refreshToken, CancellationToken cancellationToken) {
                // Pass the submitted credential verbatim to the synthetic issuer.
                return probe.Refresh(refreshToken, scope.Id, cancellationToken);
            }
        }

        // fields
        private const string SuccessfulExchange = """{"transaction":"opaque+/two","data":{"sub":"client-claim"}}""";

        // methods
        [Fact]
        public void LoginEndpointCredentialDtosDoNotFormatPrivateValues() {
            // Construct the exact private wire model and exercise its ordinary diagnostic representation.
            var type = typeof(LoginEndpoint).GetNestedType("TokenResponse", BindingFlags.NonPublic)!;
            const string credential = "opaque credential fixture";
            var token = Activator.CreateInstance(type, credential, DateTime.UnixEpoch);
            Assert.NotNull(token);
            Assert.DoesNotContain(credential, token.ToString());
            Assert.Equal(credential, type.GetProperty("Value")!.GetValue(token));
        }
        [Fact]
        public async Task LoginEndpointDeliversOpaqueTokensFromTheCurrentRequestScopeAndSanitizesIssuanceFailure() {
            // Use an unrelated host JSON policy and a scoped issuer that sees the server-side result.
            var builder = CreateBuilder();
            builder.Services.ConfigureHttpJsonOptions(options => options.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseUpper);
            builder.Services.AddSingleton<HttpLoginProbe>();
            var scopeIds = new List<Guid>();
            var probe = new HttpIssuerProbe {
                Issue = (result, scope, cancellationToken) => {
                    Assert.True(cancellationToken.CanBeCanceled);
                    Assert.Equal("private-fixture-principal", result.Principal.FindFirst("sub")?.Value);
                    scopeIds.Add(scope);
                    return ValueTask.FromResult(new TokenResult(CreateHttpToken(" access+/ ☃ "), CreateHttpToken(" refresh+/ ")));
                }
            };
            AddHttpCredentialIssuer(builder, probe);
            builder.AddXShell(new ServerConfiguration { Auth = HttpLoginAuth(), Endpoints = [LoginMount("/login")] });
            await using var app = builder.Build();
            app.Use(async (context, next) => {
                context.Response.Headers["X-Test-Scope"] = context.RequestServices.GetRequiredService<HttpCredentialScope>().Id.ToString();
                await next(context);
            });
            app.UseXShell();
            var cancellationToken = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellationToken);
            using var client = Client(app);
            using var challenge = await LoginPostAsync(client, "/login/providers/fixture", "{}");
            AssertLoginHttpStatus(challenge, HttpStatusCode.OK);
            Assert.Empty(scopeIds);

            // Check the precise public projection and confirm that each call resolves its own request-scoped issuer.
            for (var index = 0; index < 2; index++) {
                using var response = await LoginPostAsync(client, "/login/providers/fixture", SuccessfulExchange);
                AssertLoginHttpStatus(response, HttpStatusCode.OK);
                using var document = await ReadLoginJson(response);
                var root = document.RootElement;
                Assert.Equal(new[] { "status", "data", "tokens" }, root.EnumerateObject().Select(property => property.Name));
                Assert.Equal("success", root.GetProperty("status").GetString());
                Assert.Equal("client-claim", root.GetProperty("data").GetProperty("input").GetProperty("sub").GetString());
                Assert.DoesNotContain("private-fixture-principal", root.GetRawText());
                var credentials = root.GetProperty("tokens");
                Assert.Equal(new[] { "access", "refresh" }, credentials.EnumerateObject().Select(property => property.Name));
                AssertHttpToken(credentials.GetProperty("access"), " access+/ ☃ ");
                AssertHttpToken(credentials.GetProperty("refresh"), " refresh+/ ");
                Assert.Equal(scopeIds[index].ToString(), Assert.Single(response.Headers.GetValues("X-Test-Scope")));
            }
            Assert.NotEqual(scopeIds[0], scopeIds[1]);
            probe.Issue = (_, _, _) => throw new InvalidOperationException("private-issuer-detail");
            using var failed = await LoginPostAsync(client, "/login/providers/fixture", SuccessfulExchange);
            AssertLoginHttpStatus(failed, HttpStatusCode.InternalServerError);
            Assert.Empty(await failed.Content.ReadAsStringAsync(cancellationToken));
        }
        [Fact]
        public async Task LoginEndpointRefreshReturnsTheIssuersCurrentCredentialSetWithoutProviders() {
            // Return both an access-only set and a replacement refresh token from a host with no login providers.
            const string original = " opaque+/ ☃ ";
            var builder = CreateBuilder();
            builder.Services.ConfigureHttpJsonOptions(options => options.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseUpper);
            var renewals = new List<Guid>();
            AddHttpCredentialIssuer(builder, new() { Refresh = (value, scope, _) => {
                if (value == "private-error") throw new InvalidOperationException("private-renewal-detail");
                if (value != original) return ValueTask.FromResult<TokenResult?>(null);
                renewals.Add(scope);
                return ValueTask.FromResult<TokenResult?>(new(CreateHttpToken(" access "), renewals.Count == 1 ? null : CreateHttpToken(" replacement ")));
            } });
            builder.AddXShell(new ServerConfiguration { Endpoints = [LoginMount("/login")] });
            await using var app = builder.Build();
            app.UseXShell();
            var cancellationToken = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellationToken);
            using var client = Client(app);
            using var discovery = await Send(client, "/login/providers");
            using var providers = await ReadLoginJson(discovery);
            Assert.Empty(providers.RootElement.EnumerateArray());
            for (var index = 0; index < 2; index++) {
                using var response = await LoginPostAsync(client, "/login/refresh", JsonSerializer.Serialize(new { refreshToken = original }));
                AssertLoginHttpStatus(response, HttpStatusCode.OK);
                Assert.False(response.Headers.Contains("Set-Cookie"));
                using var document = await ReadLoginJson(response);
                Assert.Equal("tokens", Assert.Single(document.RootElement.EnumerateObject()).Name);
                var tokens = document.RootElement.GetProperty("tokens");
                AssertHttpToken(tokens.GetProperty("access"), " access ");
                if (index == 0) Assert.False(tokens.TryGetProperty("refresh", out _));
                else AssertHttpToken(tokens.GetProperty("refresh"), " replacement ");
            }
            Assert.Equal(2, renewals.Distinct().Count());
            using var rejected = await LoginPostAsync(client, "/login/refresh", """{"refreshToken":"private-rejected"}""");
            AssertLoginHttpStatus(rejected, HttpStatusCode.Unauthorized);
            Assert.Empty(rejected.Headers.WwwAuthenticate);
            Assert.Empty(await rejected.Content.ReadAsStringAsync(cancellationToken));
            using var failed = await LoginPostAsync(client, "/login/refresh", """{"refreshToken":"private-error"}""");
            AssertLoginHttpStatus(failed, HttpStatusCode.InternalServerError);
            Assert.Empty(await failed.Content.ReadAsStringAsync(cancellationToken));
        }
        [Fact]
        public async Task LoginEndpointRefreshEnforcesTheSharedBodyAndJsonPolicyBeforeCallingTheIssuer() {
            // Cover malformed envelopes, rejected transport and the byte limit without invoking renewal.
            var builder = CreateBuilder();
            var calls = 0;
            AddHttpCredentialIssuer(builder, new() { Refresh = (_, _, _) => {
                calls++;
                return ValueTask.FromResult<TokenResult?>(new(CreateHttpToken("renewed")));
            } });
            builder.AddXShell(new ServerConfiguration { Endpoints = [LoginMount("/login", options: new { maxRequestBodyBytes = 128 })] });
            await using var app = builder.Build();
            app.UseXShell();
            var cancellationToken = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellationToken);
            using var client = Client(app);
            const string path = "/login/refresh";
            foreach (var invalid in new[] { "", "{", "[]", "{}", """{"refreshToken":null}""", """{"refreshToken":" \t \u2000"}""",
                """{"refreshToken":5}""", """{"refreshToken":"valid","refreshToken":"duplicate"}""", """{"RefreshToken":"valid"}""",
                """{"refreshToken":"valid","unexpected":true}""", """{"refreshToken":"\ud800"}""",
                """{"refreshToken":""" + new string('[', 34) + "0" + new string(']', 34) + "}" }) {
                using var response = await LoginPostAsync(client, path, invalid);
                AssertLoginHttpStatus(response, HttpStatusCode.BadRequest);
            }
            using var malformed = new HttpRequestMessage(HttpMethod.Post, path) { Content = new ByteArrayContent([0xff]) };
            malformed.Content.Headers.ContentType = new("application/json");
            using var malformedResponse = await client.SendAsync(malformed, cancellationToken);
            AssertLoginHttpStatus(malformedResponse, HttpStatusCode.BadRequest);
            const string valid = """{"refreshToken":"opaque"}""";
            foreach (var mediaType in new[] { "text/plain", "application/json; charset=utf-16" }) {
                using var response = await LoginPostAsync(client, path, valid, mediaType);
                AssertLoginHttpStatus(response, HttpStatusCode.UnsupportedMediaType);
            }
            var oversized = valid.PadRight(129);
            using var declared = await LoginPostAsync(client, path, oversized);
            AssertLoginHttpStatus(declared, HttpStatusCode.RequestEntityTooLarge);
            using var stream = new HttpRequestMessage(HttpMethod.Post, path) { Content = new ChunkedLoginContent(oversized) };
            stream.Content.Headers.ContentType = new("application/json");
            using var streamed = await client.SendAsync(stream, cancellationToken);
            AssertLoginHttpStatus(streamed, HttpStatusCode.RequestEntityTooLarge);
            using var insecure = await LoginPostAsync(client, "http://localhost/login/refresh", valid);
            AssertLoginHttpStatus(insecure, HttpStatusCode.Forbidden);
            Assert.Null(insecure.Headers.Location);
            Assert.Equal(0, calls);
            using var accepted = await LoginPostAsync(client, path, valid.PadRight(128), "application/vnd.xshell+json");
            AssertLoginHttpStatus(accepted, HttpStatusCode.OK);
            Assert.Equal(1, calls);
        }
        [Fact]
        public async Task LoginEndpointSharesAdmissionThroughIssuanceAndRenewalAndPropagatesCancellation() {
            // Keep a mix of login issuances and renewals inside the same eight in-flight slots.
            const string exchangePath = "/login/providers/fixture";
            const string refreshPath = "/login/refresh";
            const string refreshBody = """{"refreshToken":"opaque"}""";
            var builder = CreateBuilder();
            builder.Services.AddSingleton<HttpLoginProbe>();
            var entered = 0;
            var full = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var issueCanceled = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var refreshCanceled = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            AddHttpCredentialIssuer(builder, new() {
                Issue = async (_, _, cancellationToken) => await HoldAsync(issueCanceled, cancellationToken),
                Refresh = async (_, _, cancellationToken) => await HoldAsync(refreshCanceled, cancellationToken)
            });
            builder.AddXShell(new ServerConfiguration { Auth = HttpLoginAuth(), Endpoints = [LoginMount("/login")] });
            await using var app = builder.Build();
            app.UseXShell();
            var cancellation = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellation);
            using var client = Client(app);
            using var abortIssue = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
            using var abortRefresh = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
            using var issuing = new HttpRequestMessage(HttpMethod.Post, exchangePath) { Content = new StringContent(SuccessfulExchange, Encoding.UTF8, "application/json") };
            using var refreshing = new HttpRequestMessage(HttpMethod.Post, refreshPath) { Content = new StringContent(refreshBody, Encoding.UTF8, "application/json") };
            var canceledIssue = client.SendAsync(issuing, abortIssue.Token);
            var canceledRefresh = client.SendAsync(refreshing, abortRefresh.Token);
            var remaining = Enumerable.Range(0, 3).SelectMany(_ => new[] {
                LoginPostAsync(client, exchangePath, SuccessfulExchange), LoginPostAsync(client, refreshPath, refreshBody)
            }).ToArray();
            try {
                await full.Task.WaitAsync(TimeSpan.FromSeconds(5), cancellation);
                using var excessIssue = await LoginPostAsync(client, exchangePath, SuccessfulExchange).WaitAsync(TimeSpan.FromSeconds(5), cancellation);
                using var excessRefresh = await LoginPostAsync(client, refreshPath, refreshBody).WaitAsync(TimeSpan.FromSeconds(5), cancellation);
                AssertLoginHttpStatus(excessIssue, HttpStatusCode.TooManyRequests);
                AssertLoginHttpStatus(excessRefresh, HttpStatusCode.TooManyRequests);
                Assert.Equal(8, Volatile.Read(ref entered));

                // Propagate aborts arriving while each issuer operation is active.
                await abortIssue.CancelAsync();
                await abortRefresh.CancelAsync();
                await issueCanceled.Task.WaitAsync(TimeSpan.FromSeconds(5), cancellation);
                await refreshCanceled.Task.WaitAsync(TimeSpan.FromSeconds(5), cancellation);
                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => canceledIssue);
                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => canceledRefresh);
            } finally {
                release.TrySetResult();
                foreach (var response in await Task.WhenAll(remaining)) {
                    using (response) AssertLoginHttpStatus(response, HttpStatusCode.OK);
                }
            }
            // Completed and cancelled exchanges release their slots for both operations.
            using var nextExchange = await LoginPostAsync(client, exchangePath, SuccessfulExchange);
            using var nextRefresh = await LoginPostAsync(client, refreshPath, refreshBody);
            AssertLoginHttpStatus(nextExchange, HttpStatusCode.OK);
            AssertLoginHttpStatus(nextRefresh, HttpStatusCode.OK);

            async Task<TokenResult> HoldAsync(TaskCompletionSource canceled, CancellationToken cancellationToken) {
                // Signal saturation deterministically and release only on cancellation or test completion.
                if (Interlocked.Increment(ref entered) == 8) full.TrySetResult();
                try {
                    await release.Task.WaitAsync(cancellationToken);
                } catch (OperationCanceledException) {
                    canceled.TrySetResult();
                    throw;
                }
                return new TokenResult(CreateHttpToken("issued"));
            }
        }
        [Fact]
        public async Task LoginEndpointReplenishesTheSharedAdmissionBucketAfterSaturation() {
            // Make sequential exchanges so only the admission bucket can reject a request.
            var builder = CreateBuilder();
            builder.Services.AddSingleton<HttpLoginProbe>();
            AddHttpCredentialIssuer(builder, new() { Refresh = (_, _, _) => ValueTask.FromResult<TokenResult?>(new(CreateHttpToken("renewed"))) });
            builder.AddXShell(new ServerConfiguration { Auth = HttpLoginAuth(), Endpoints = [LoginMount("/login")] });
            await using var app = builder.Build();
            app.UseXShell();
            var cancellationToken = TestContext.Current.CancellationToken;
            await app.StartAsync(cancellationToken);
            using var client = Client(app);
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            deadline.CancelAfter(TimeSpan.FromSeconds(8));
            const string exchangePath = "/login/providers/fixture";
            const string renewPath = "/login/refresh";
            const string renewBody = """{"refreshToken":"opaque"}""";

            // Sustain traffic until the admission limit is observed by a refresh request after login exchanges.
            var saturated = false;
            while (!saturated) {
                deadline.Token.ThrowIfCancellationRequested();
                for (var index = 0; index < 8; index++) {
                    using var exchange = await LoginPostAsync(client, exchangePath, "{}");
                    Assert.Contains(exchange.StatusCode, new[] { HttpStatusCode.OK, HttpStatusCode.TooManyRequests });
                }
                using var renewal = await LoginPostAsync(client, renewPath, renewBody);
                saturated = renewal.StatusCode == HttpStatusCode.TooManyRequests;
                AssertLoginHttpStatus(renewal, saturated ? HttpStatusCode.TooManyRequests : HttpStatusCode.OK);
            }

            // Observe recovery by polling for an admission, without relying on a particular scheduling tick.
            using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(50));
            while (await timer.WaitForNextTickAsync(deadline.Token)) {
                using var renewal = await LoginPostAsync(client, renewPath, renewBody);
                if (renewal.StatusCode == HttpStatusCode.OK) {
                    AssertLoginHttpStatus(renewal, HttpStatusCode.OK);
                    return;
                }
                AssertLoginHttpStatus(renewal, HttpStatusCode.TooManyRequests);
            }
        }

        // methods private
        private static void AddHttpCredentialIssuer(WebApplicationBuilder builder, HttpIssuerProbe probe) {
            // Register an opaque-credential issuer directly with native request-scoped DI.
            builder.Services.AddSingleton(probe);
            builder.Services.AddScoped<HttpCredentialScope>();
            builder.Services.AddScoped<ITokenIssuer, HttpCredentialIssuer>();
        }
        private static Token CreateHttpToken(string value) {
            // Use a non-UTC offset to check canonical UTC wire serialization.
            return new Token(value, new DateTimeOffset(2031, 1, 1, 3, 0, 0, TimeSpan.FromHours(3)));
        }
        private static void AssertHttpToken(JsonElement token, string value) {
            // Check the exact public names, opaque value, and UTC timestamp.
            Assert.Equal(new[] { "value", "expiresAt" }, token.EnumerateObject().Select(property => property.Name));
            Assert.Equal(value, token.GetProperty("value").GetString());
            Assert.Equal("2031-01-01T00:00:00Z", token.GetProperty("expiresAt").GetString());
        }
    }
}
