using System.Security.Claims;
using System.Text.Json;
using DProjects.XShell.Services.Auth.Login;

namespace DProjects.XShell.Test {

    // Exercises the transport-independent envelopes and a synthetic interactive workflow.
    public sealed class LoginProtocolTests {

        // inner classes
        private sealed class FixtureWorkflow {
            public Queue<string> Fields { get; } = new(["alias", "selection", "acknowledgment"]);
            public string? Transaction { get; set; }
        }

        private sealed class MultiStageProvider(FixtureWorkflow workflow) : ILoginProvider {
            public ValueTask<LoginResponse> RequestAsync(LoginRequest request, CancellationToken cancellationToken) {
                // Check cancellation before reading or advancing the synthetic workflow.
                cancellationToken.ThrowIfCancellationRequested();
                if (request.Transaction != workflow.Transaction || !workflow.Fields.TryPeek(out var field)) {
                    return ValueTask.FromResult(new LoginResponse(LoginStatus.Failure));
                }

                // Keep the current form after invalid input and advance only after the expected fixture value.
                if (request.Transaction == null) {
                    workflow.Transaction = Guid.NewGuid().ToString("N");
                } else if (request.Data is { } data && data.TryGetProperty(field, out var input) &&
                    input.ValueKind == JsonValueKind.String && input.ValueEquals("fixture-input")) {
                    workflow.Fields.Dequeue();
                }

                // Use the fixture identity after the final answer and close the transaction.
                if (!workflow.Fields.TryPeek(out field)) {
                    workflow.Transaction = null;
                    return ValueTask.FromResult(new LoginResponse(LoginStatus.Success, result: new LoginResult(FixturePrincipal())));
                }

                // Describe the current stage with a form that names its own input.
                var schema = JsonSerializer.SerializeToElement(new {
                    type = "object",
                    properties = new Dictionary<string, object> { [field] = new { type = "string" } },
                    required = new[] { field }
                });
                return ValueTask.FromResult(new LoginResponse(LoginStatus.Challenge, workflow.Transaction,
                    challenge: new LoginChallenge(LoginChallenge.Form, schema)));
            }
        }

        // methods
        [Fact]
        public void LoginRequestsSupportEmptyAndContinuationExchanges() {
            // Both inputs are independently optional and the transaction is preserved verbatim.
            var initial = JsonSerializer.Deserialize<LoginRequest>("{}")!;
            Assert.Null(initial.Transaction);
            Assert.Null(initial.Data);
            var continuation = new LoginRequest(transaction: "Opaque+/=");
            Assert.Equal("Opaque+/=", continuation.Transaction);
            Assert.Null(continuation.Data);
            var stateless = new LoginRequest(JsonSerializer.SerializeToElement(new { answers = new[] { 1, 2 } }));
            Assert.Null(stateless.Transaction);
            Assert.Equal(2, stateless.Data!.Value.GetProperty("answers").GetArrayLength());
        }
        [Fact]
        public void LoginProtocolOwnsJsonAfterDocumentDisposal() {
            // Reuse a caller-owned document across all payloads and dispose it before inspecting them.
            LoginRequest request;
            LoginResponse response;
            using (var document = JsonDocument.Parse("""
                {"schema":{"type":"object","properties":{"answer":{"type":"string","writeOnly":true}},"required":["answer"],"additionalProperties":false},
                 "data":{"answer":"synthetic"},"challengeData":["hint",1]}
                """)) {
                var data = document.RootElement.GetProperty("data");
                request = new LoginRequest(data, "opaque");
                var challenge = new LoginChallenge(LoginChallenge.Form, document.RootElement.GetProperty("schema"),
                    document.RootElement.GetProperty("challengeData"));
                response = new LoginResponse(LoginStatus.Challenge, request.Transaction, challenge: challenge, data: data);
            }
            Assert.Equal("synthetic", request.Data!.Value.GetProperty("answer").GetString());
            Assert.True(JsonElement.DeepEquals(request.Data.Value, response.Data!.Value));
            Assert.Equal("opaque", response.Transaction);
            Assert.Equal("hint", response.Challenge!.Data!.Value[0].GetString());
            var schema = response.Challenge.Schema!.Value;
            Assert.Equal("object", schema.GetProperty("type").GetString());
            Assert.True(schema.GetProperty("properties").GetProperty("answer").GetProperty("writeOnly").GetBoolean());
            Assert.Equal("answer", schema.GetProperty("required")[0].GetString());
            Assert.False(schema.GetProperty("additionalProperties").GetBoolean());
        }
        [Theory]
        [InlineData("null")]
        [InlineData("[]")]
        [InlineData("42")]
        [InlineData("\"text\"")]
        public void LoginExchangeDataRequiresObjects(string json) {
            // Reject supplied JSON values other than objects in the exchange envelopes.
            var value = JsonSerializer.Deserialize<JsonElement>(json);
            Assert.Throws<ArgumentException>("data", () => new LoginRequest(value));
            Assert.Throws<ArgumentException>("data", () => new LoginResponse(LoginStatus.Failure, data: value));
        }
        [Theory]
        [InlineData(null)]
        [InlineData("{}")]
        [InlineData("[]")]
        [InlineData("false")]
        [InlineData("{\"type\":\"string\"}")]
        [InlineData("{\"type\":[\"object\",\"null\"]}")]
        public void LoginFormChallengesRequireObjectSchemas(string? json) {
            // A form requires a schema object declaring object input explicitly.
            JsonElement? schema = json == null ? null : JsonSerializer.Deserialize<JsonElement>(json);
            Assert.Throws<ArgumentException>("schema", () => new LoginChallenge(LoginChallenge.Form, schema));
        }
        [Fact]
        public void LoginChallengesSupportProviderDefinedTypes() {
            // Accept extension types and optional data while rejecting invalid challenge structure.
            Assert.Throws<ArgumentException>("type", () => new LoginChallenge(" \t"));
            Assert.Throws<ArgumentException>("schema", () => new LoginChallenge("custom", JsonSerializer.SerializeToElement(123)));
            Assert.Throws<ArgumentException>("data", () => new LoginChallenge("custom", data: default(JsonElement)));
            var custom = new LoginChallenge("custom", JsonSerializer.SerializeToElement(true), JsonSerializer.SerializeToElement("hint"));
            Assert.Equal("custom", custom.Type);
            Assert.True(custom.Schema!.Value.GetBoolean());
            Assert.Equal("hint", custom.Data!.Value.GetString());
            Assert.Null(new LoginChallenge("another").Schema);
        }
        [Fact]
        public void LoginResponsesEnforceStatusInvariants() {
            // Cover the valid combinations and reject missing, conflicting, or unknown outcomes.
            var challenge = new LoginChallenge("custom");
            var result = new LoginResult(FixturePrincipal());
            var pending = new LoginResponse(LoginStatus.Challenge, challenge: challenge);
            Assert.Same(challenge, pending.Challenge);
            Assert.Null(pending.Transaction);
            Assert.Null(pending.Result);
            var success = new LoginResponse(LoginStatus.Success, result: result);
            Assert.Same(result, success.Result);
            Assert.Null(success.Challenge);
            Assert.Null(success.Transaction);
            var failure = new LoginResponse(LoginStatus.Failure, message: "Try again later");
            Assert.Equal("Try again later", failure.Message);
            Assert.Null(failure.Result);
            Assert.Null(failure.Challenge);
            Assert.Null(failure.Transaction);

            Assert.Throws<ArgumentNullException>("challenge", () => new LoginResponse(LoginStatus.Challenge));
            Assert.Throws<ArgumentException>("result", () => new LoginResponse(LoginStatus.Challenge, challenge: challenge, result: result));
            Assert.Throws<ArgumentNullException>("result", () => new LoginResponse(LoginStatus.Success));
            Assert.Throws<ArgumentException>(() => new LoginResponse(LoginStatus.Success, challenge: challenge, result: result));
            Assert.Throws<ArgumentException>(() => new LoginResponse(LoginStatus.Success, transaction: "opaque", result: result));
            Assert.Throws<ArgumentException>(() => new LoginResponse(LoginStatus.Failure, challenge: challenge));
            Assert.Throws<ArgumentException>(() => new LoginResponse(LoginStatus.Failure, transaction: "opaque"));
            Assert.Throws<ArgumentException>("result", () => new LoginResponse(LoginStatus.Failure, result: result));
            Assert.Throws<ArgumentOutOfRangeException>("status", () => new LoginResponse((LoginStatus)99));
        }
        [Fact]
        public void LoginResultRequiresAndPreservesAnAuthenticatedPrincipal() {
            // A claimed subject alone is insufficient and an authenticated identity need not be the first identity.
            Assert.Throws<ArgumentNullException>("principal", () => new LoginResult(null!));
            var anonymous = new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, "asserted-subject")]);
            Assert.Throws<ArgumentException>("principal", () => new LoginResult(new ClaimsPrincipal(anonymous)));
            var authenticated = FixturePrincipal().Identities.Single();
            var principal = new ClaimsPrincipal([anonymous, authenticated]);
            var result = new LoginResult(principal);
            Assert.Same(principal, result.Principal);
            Assert.Same(authenticated, result.Principal.Identities.Last());
            Assert.Equal("fixture-subject", authenticated.FindFirst(ClaimTypes.NameIdentifier)!.Value);
        }
        [Fact]
        public void LoginResponseJsonOmitsTheInternalResult() {
            // Even direct serialization of a successful response cannot expose its principal or claims.
            var response = new LoginResponse(LoginStatus.Success, message: "Accepted", result: new LoginResult(FixturePrincipal()));
            var json = JsonSerializer.SerializeToElement(response, JsonSerializerOptions.Web);
            Assert.Equal("Accepted", json.GetProperty("message").GetString());
            Assert.False(json.TryGetProperty("result", out _));
            Assert.DoesNotContain("fixture-subject", json.GetRawText());
        }
        [Fact]
        public async Task LoginProviderCanChallengeRepeatedlyBeforeCompleting() {
            // Share fixture state across fresh provider instances, as independent requests can have separate DI scopes.
            var workflow = new FixtureWorkflow();
            var cancellationToken = TestContext.Current.CancellationToken;
            ILoginProvider provider = new MultiStageProvider(workflow);
            var response = await provider.RequestAsync(new LoginRequest(), cancellationToken);
            var transaction = Assert.IsType<string>(response.Transaction);
            foreach (var field in new[] { "alias", "selection", "acknowledgment" }) {
                Assert.Equal(LoginStatus.Challenge, response.Status);
                Assert.Equal(transaction, response.Transaction);
                Assert.Equal(field, response.Challenge!.Schema!.Value.GetProperty("required")[0].GetString());

                provider = new MultiStageProvider(workflow);
                var retry = await provider.RequestAsync(new LoginRequest(transaction: transaction), cancellationToken);
                Assert.Equal(LoginStatus.Challenge, retry.Status);
                Assert.Equal(field, retry.Challenge!.Schema!.Value.GetProperty("required")[0].GetString());

                var data = JsonSerializer.SerializeToElement(new Dictionary<string, string> { [field] = "fixture-input", ["subject"] = "ignored" });
                response = await provider.RequestAsync(new LoginRequest(data, transaction), cancellationToken);
            }
            Assert.Equal(LoginStatus.Success, response.Status);
            Assert.Null(response.Transaction);
            Assert.Equal("fixture-subject", response.Result!.Principal.FindFirst(ClaimTypes.NameIdentifier)!.Value);
            var reuse = await provider.RequestAsync(new LoginRequest(transaction: transaction), cancellationToken);
            Assert.Equal(LoginStatus.Failure, reuse.Status);
        }
        [Fact]
        public async Task LoginProviderPropagatesCancellation() {
            // Pass the caller's canceled token through the same provider operation.
            var workflow = new FixtureWorkflow();
            ILoginProvider provider = new MultiStageProvider(workflow);
            var token = new CancellationToken(canceled: true);
            var exception = await Assert.ThrowsAsync<OperationCanceledException>(async () => await provider.RequestAsync(new LoginRequest(), token));
            Assert.Equal(token, exception.CancellationToken);
            Assert.Null(workflow.Transaction);
        }

        // methods private
        private static ClaimsPrincipal FixturePrincipal() {
            // Supply a fixed identity and claim from the test provider's trusted side of the exchange.
            return new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, "fixture-subject")], "fixture"));
        }
    }
}
