using System.Buffers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Threading.RateLimiting;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Login;
using DProjects.XShell.Services.Auth.Tokens;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.OpenApi;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Net.Http.Headers;
using Microsoft.OpenApi;

namespace DProjects.XShell.Endpoints {

    // Exposes interactive authentication and credential renewal through the native HTTPS endpoint group.
    [RequiresTrustedRequestScheme]
    [OpenApiMetadata("Login API", "1.0.0", Description = "Interactive authentication and credential renewal.")]
    public sealed class LoginEndpoint : IEndpoint, IDisposable {

        // inner classes
        public sealed class Options {
            public int MaxRequestBodyBytes { get; init; } = 64 * 1024;
        }

        private sealed record ProviderResponse(
            [property: JsonPropertyName("id"), JsonRequired] string Id,
            [property: JsonPropertyName("label"), JsonRequired] string Label,
            [property: JsonPropertyName("description"), JsonRequired] string Description);

        private sealed class ExchangeResponse(string status, string? transaction, string? message, ChallengeResponse? challenge, JsonElement? data,
            TokenSetResponse? tokens) {
            public string Status { get; } = status;
            public string? Transaction { get; } = transaction;
            public string? Message { get; } = message;
            public ChallengeResponse? Challenge { get; } = challenge;
            public JsonElement? Data { get; } = data;
            public TokenSetResponse? Tokens { get; } = tokens;
        }
        private sealed class ChallengeResponse(string type, JsonElement? schema, JsonElement? data) {
            public string Type { get; } = type;
            public JsonElement? Schema { get; } = schema;
            public JsonElement? Data { get; } = data;
        }
        private sealed class RefreshResponse(TokenSetResponse tokens) {
            public TokenSetResponse Tokens { get; } = tokens;
        }
        private sealed class TokenSetResponse(TokenResponse access, TokenResponse? refresh) {
            public TokenResponse Access { get; } = access;
            public TokenResponse? Refresh { get; } = refresh;
        }
        private sealed class TokenResponse(string value, DateTime expiresAt) {
            public string Value { get; } = value;
            public DateTime ExpiresAt { get; } = expiresAt;
        }

        // fields
        private const int MaxBodyLimit = 1024 * 1024;
        private const string JsonType = "application/json";
        private static readonly JsonSerializerOptions WireOptions = new(JsonSerializerDefaults.Web) { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };
        private static readonly JsonDocumentOptions DocumentOptions = new() { MaxDepth = 32, AllowDuplicateProperties = false };
        private static readonly UTF8Encoding Utf8 = new(false, true);
        private readonly int mBodyLimit;
        private readonly ConcurrencyLimiter mExchanges;
        private readonly TokenBucketRateLimiter mAttempts;

        // ctor
        public LoginEndpoint(Options options) {
            if (options.MaxRequestBodyBytes is < 1 or > MaxBodyLimit) {
                throw new ServerConfigurationException($"options.maxRequestBodyBytes: Expected a value between 1 and {MaxBodyLimit} bytes.");
            }
            mBodyLimit = options.MaxRequestBodyBytes;
            mExchanges = new(new ConcurrencyLimiterOptions { PermitLimit = 8, QueueLimit = 0 });
            mAttempts = new(new TokenBucketRateLimiterOptions {
                TokenLimit = 32, TokensPerPeriod = 16, ReplenishmentPeriod = TimeSpan.FromSeconds(1), AutoReplenishment = true, QueueLimit = 0
            });
        }

        // methods
        public void Map(IEndpointRouteBuilder endpoints) {
            // Give login and renewal operations anonymous access while leaving the document on the group's policy.
            endpoints.MapGet("/providers", Discover)
                .AllowAnonymous()
                .WithSummary("Discover Login Providers")
                .WithDescription("Anonymous over HTTPS. Returns the configured providers in discovery order.")
                .Produces<ProviderResponse[]>()
                .Produces(StatusCodes.Status403Forbidden)
                .Produces(StatusCodes.Status500InternalServerError);
            endpoints.MapPost("/providers/{id}", ExchangeAsync)
                .AllowAnonymous()
                .WithSummary("Exchange an interactive login request")
                .WithDescription("Anonymous over HTTPS. Authentication outcomes use HTTP 200. Success also returns credentials when a Token Issuer is configured.")
                .Produces(StatusCodes.Status200OK)
                .Produces(StatusCodes.Status400BadRequest)
                .Produces(StatusCodes.Status403Forbidden)
                .Produces(StatusCodes.Status404NotFound)
                .Produces(StatusCodes.Status413PayloadTooLarge)
                .Produces(StatusCodes.Status415UnsupportedMediaType)
                .Produces(StatusCodes.Status429TooManyRequests)
                .Produces(StatusCodes.Status500InternalServerError)
                .AddOpenApiOperationTransformer(DescribeExchange);
            endpoints.MapPost("/refresh", (Delegate)RefreshAsync)
                .AllowAnonymous()
                .WithSummary("Renew credentials")
                .WithDescription("Anonymous over HTTPS. Uses the supplied refresh credential. Availability requires a Token Issuer.")
                .Produces(StatusCodes.Status200OK)
                .Produces(StatusCodes.Status400BadRequest)
                .Produces(StatusCodes.Status401Unauthorized)
                .Produces(StatusCodes.Status403Forbidden)
                .Produces(StatusCodes.Status404NotFound)
                .Produces(StatusCodes.Status413PayloadTooLarge)
                .Produces(StatusCodes.Status415UnsupportedMediaType)
                .Produces(StatusCodes.Status429TooManyRequests)
                .Produces(StatusCodes.Status500InternalServerError)
                .AddOpenApiOperationTransformer(DescribeRefresh);
        }
        public void Dispose() {
            // Release the endpoint's admission controls when the configured singleton is disposed.
            mAttempts.Dispose();
            mExchanges.Dispose();
        }

        // methods private
        private static IResult Discover(HttpContext context) {
            // Publish only display metadata without resolving any provider instance.
            PreventCaching(context.Response);
            if (!context.Request.IsHttps) return TypedResults.StatusCode(StatusCodes.Status403Forbidden);
            try {
                context.RequestAborted.ThrowIfCancellationRequested();
                var providers = context.RequestServices.GetRequiredService<LoginProviders>().Providers;
                return WriteJson(providers.Select(item => new ProviderResponse(item.Id, item.Label, item.Description)).ToArray());
            } catch (Exception) {
                context.RequestAborted.ThrowIfCancellationRequested();
                return TypedResults.StatusCode(StatusCodes.Status500InternalServerError);
            }
        }
        private Task<IResult> ExchangeAsync(HttpContext context, string id) {
            // Check discovery metadata before reading the body, then resolve the provider inside the admission lease.
            return ProcessJsonAsync(context, () => context.RequestServices.GetRequiredService<LoginProviders>().Providers.Any(provider => provider.Id == id),
                ParseExchange, async (input, cancellationToken) => {
                    var provider = context.RequestServices.GetRequiredService<LoginProviders>().Get(id);
                    if (provider == null) return TypedResults.NotFound();
                    var response = await provider.RequestAsync(input, cancellationToken);
                    cancellationToken.ThrowIfCancellationRequested();

                    // Pass only the authoritative success result to the optional request-scoped issuer.
                    TokenSetResponse? tokens = null;
                    if (response.Status == LoginStatus.Success && ResolveIssuer(context.RequestServices) is { } issuer) {
                        var result = await issuer.IssueAsync(response.Result!, cancellationToken);
                        cancellationToken.ThrowIfCancellationRequested();
                        tokens = ProjectTokens(result);
                    }
                    var challenge = response.Challenge is { } item ? new ChallengeResponse(item.Type, item.Schema, item.Data) : null;
                    return WriteJson(new ExchangeResponse(StatusName(response.Status), response.Transaction, response.Message, challenge, response.Data, tokens));
                });
        }
        private Task<IResult> RefreshAsync(HttpContext context) {
            // Detect a missing issuer without activating it outside the admission lease.
            return ProcessJsonAsync(context, () => context.RequestServices.GetService<IServiceProviderIsService>()?.IsService(typeof(ITokenIssuer)) != false,
                ParseRefresh, async (input, cancellationToken) => {
                    var issuer = ResolveIssuer(context.RequestServices);
                    if (issuer == null) return TypedResults.NotFound();
                    var result = await issuer.RefreshAsync(input, cancellationToken);
                    cancellationToken.ThrowIfCancellationRequested();
                    return result == null ? TypedResults.StatusCode(StatusCodes.Status401Unauthorized) : WriteJson(new RefreshResponse(ProjectTokens(result)));
                });
        }
        private async Task<IResult> ProcessJsonAsync<T>(HttpContext context, Func<bool> isAvailable, Func<JsonElement, T?> parse,
            Func<T, CancellationToken, Task<IResult>> handle) where T : class {
            // Require the effective HTTPS scheme before accessing the body or resolving a credential service.
            PreventCaching(context.Response);
            var request = context.Request;
            var cancellationToken = context.RequestAborted;
            if (!request.IsHttps) return TypedResults.StatusCode(StatusCodes.Status403Forbidden);
            try {
                cancellationToken.ThrowIfCancellationRequested();
                if (!isAvailable()) return TypedResults.NotFound();
                if (request.ContentLength > mBodyLimit) return TypedResults.StatusCode(StatusCodes.Status413PayloadTooLarge);
                if (!request.HasJsonContentType() || !MediaTypeHeaderValue.TryParse(request.ContentType, out var mediaType) ||
                    (mediaType.Charset.HasValue && !HeaderUtilities.RemoveQuotes(mediaType.Charset).Equals("utf-8", StringComparison.OrdinalIgnoreCase))) {
                    return TypedResults.StatusCode(StatusCodes.Status415UnsupportedMediaType);
                }

                // Share the mount's admission budget and hold the lease through provider and issuer work.
                using var exchange = mExchanges.AttemptAcquire();
                if (!exchange.IsAcquired) return TypedResults.StatusCode(StatusCodes.Status429TooManyRequests);
                using var attempt = mAttempts.AttemptAcquire();
                if (!attempt.IsAcquired) return TypedResults.StatusCode(StatusCodes.Status429TooManyRequests);
                if (context.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } size &&
                    (size.MaxRequestBodySize == null || size.MaxRequestBodySize > mBodyLimit)) size.MaxRequestBodySize = mBodyLimit;
                var (input, error) = await ReadRequestAsync(request, parse, cancellationToken);
                if (input == null) return TypedResults.StatusCode(error);
                cancellationToken.ThrowIfCancellationRequested();
                return await handle(input, cancellationToken);
            } catch (Exception) {
                // Keep activation, provider, issuer and serialization errors private while honoring request cancellation.
                cancellationToken.ThrowIfCancellationRequested();
                return TypedResults.StatusCode(StatusCodes.Status500InternalServerError);
            }
        }
        private async Task<(T? Input, int Error)> ReadRequestAsync<T>(HttpRequest request, Func<JsonElement, T?> parse,
            CancellationToken cancellationToken) where T : class {
            // Read at most one byte past the limit even when the host cannot enforce a native body limit.
            var buffer = ArrayPool<byte>.Shared.Rent(mBodyLimit + 1);
            try {
                var length = 0;
                while (length <= mBodyLimit) {
                    var count = await request.Body.ReadAsync(buffer.AsMemory(length, mBodyLimit + 1 - length), cancellationToken);
                    if (count == 0) return (ParseJson(buffer.AsMemory(0, length), parse), StatusCodes.Status400BadRequest);
                    length += count;
                }
                return (null, StatusCodes.Status413PayloadTooLarge);
            } catch (Microsoft.AspNetCore.Http.BadHttpRequestException error) when (error.StatusCode is StatusCodes.Status400BadRequest or StatusCodes.Status413PayloadTooLarge) {
                cancellationToken.ThrowIfCancellationRequested();
                return (null, error.StatusCode);
            } finally {
                ArrayPool<byte>.Shared.Return(buffer, clearArray: true);
            }
        }
        private static T? ParseJson<T>(ReadOnlyMemory<byte> body, Func<JsonElement, T?> parse) where T : class {
            // Enforce strict UTF-8, bounded JSON depth, and unambiguous property names throughout the payload.
            try {
                _ = Utf8.GetCharCount(body.Span);
                using var document = JsonDocument.Parse(body, DocumentOptions);
                return document.RootElement.ValueKind == JsonValueKind.Object ? parse(document.RootElement) : null;
            } catch (Exception error) when (error is JsonException or DecoderFallbackException or InvalidOperationException) {
                return null;
            }
        }
        private static LoginRequest? ParseExchange(JsonElement root) {
            // Allow only the continuation reference and provider-specific input.
            string? transaction = null;
            JsonElement? data = null;
            foreach (var property in root.EnumerateObject()) {
                if (property.NameEquals("transaction"u8) && property.Value.ValueKind == JsonValueKind.String) transaction = property.Value.GetString();
                else if (property.NameEquals("data"u8) && property.Value.ValueKind == JsonValueKind.Object) data = property.Value;
                else return null;
            }
            return new LoginRequest(data, transaction);
        }
        private static string? ParseRefresh(JsonElement root) {
            // Accept exactly one nonblank string and preserve its opaque value for the issuer.
            if (root.GetPropertyCount() != 1 || !root.TryGetProperty("refreshToken"u8, out var property) ||
                property.ValueKind != JsonValueKind.String) return null;
            var value = property.GetString();
            return string.IsNullOrWhiteSpace(value) ? null : value;
        }
        private static ITokenIssuer? ResolveIssuer(IServiceProvider services) {
            // Distinguish an absent issuer from a registered service that fails to supply an instance.
            return services.GetService<IServiceProviderIsService>()?.IsService(typeof(ITokenIssuer)) == true
                ? services.GetRequiredService<ITokenIssuer>() : services.GetService<ITokenIssuer>();
        }
        private static TokenSetResponse ProjectTokens(TokenResult result) {
            // Use an explicit UTC wire representation independent of the host serializer and issuer format.
            return new TokenSetResponse(new TokenResponse(result.Access.Value, result.Access.ExpiresAt.UtcDateTime),
                result.Refresh is { } refresh ? new TokenResponse(refresh.Value, refresh.ExpiresAt.UtcDateTime) : null);
        }
        private static void PreventCaching(HttpResponse response) {
            // Preserve a host's cache directives while ensuring every operation response includes no-store.
            response.OnStarting(() => {
                if (response.GetTypedHeaders().CacheControl?.NoStore != true) response.Headers.Append(HeaderNames.CacheControl, "no-store");
                return Task.CompletedTask;
            });
        }
        private static IResult WriteJson<T>(T value) {
            // Serialize the mapped response before starting HTTP output so serialization failures remain private.
            return TypedResults.Bytes(JsonSerializer.SerializeToUtf8Bytes(value, WireOptions), JsonType);
        }
        private static string StatusName(LoginStatus status) {
            // Keep the public status vocabulary independent of the host serializer.
            return status switch {
                LoginStatus.Challenge => "challenge",
                LoginStatus.Success => "success",
                LoginStatus.Failure => "failure",
                _ => throw new ArgumentOutOfRangeException(nameof(status))
            };
        }
        private static Task DescribeExchange(OpenApiOperation operation, OpenApiOperationTransformerContext context, CancellationToken cancellationToken) {
            // Describe the manually read envelope without a routing media-type constraint masking its other errors.
            var request = new OpenApiSchema {
                Type = JsonSchemaType.Object, AdditionalPropertiesAllowed = false,
                Properties = new Dictionary<string, IOpenApiSchema> {
                    ["transaction"] = new OpenApiSchema { Type = JsonSchemaType.String, Description = "Opaque provider continuation reference." },
                    ["data"] = new OpenApiSchema { Type = JsonSchemaType.Object, Description = "Provider-specific input." }
                }
            };
            operation.RequestBody = new OpenApiRequestBody {
                Required = true, Description = "UTF-8 JSON. An empty object begins an exchange. JSON types with a +json suffix are also accepted.",
                Content = new Dictionary<string, OpenApiMediaType> { [JsonType] = new() { Schema = request } }
            };
            if (operation.Parameters?.FirstOrDefault(parameter => parameter.Name == "id") is OpenApiParameter id) {
                id.Description = "Exact, case-sensitive configured Login Provider ID.";
            }

            // Publish the stable public projection while leaving dynamic schemas and provider data extensible.
            if (operation.Responses?["200"] is OpenApiResponse success) {
                var response = new OpenApiSchema {
                    Type = JsonSchemaType.Object, Required = new HashSet<string> { "status" }, AdditionalPropertiesAllowed = false,
                    Not = new OpenApiSchema {
                        Type = JsonSchemaType.Object, Required = new HashSet<string> { "tokens" },
                        Properties = new Dictionary<string, IOpenApiSchema> {
                            ["status"] = new OpenApiSchema { Enum = [JsonValue.Create("challenge")!, JsonValue.Create("failure")!] }
                        }
                    },
                    OneOf = [
                        new OpenApiSchema {
                            Required = new HashSet<string> { "challenge" },
                            Properties = new Dictionary<string, IOpenApiSchema> {
                                ["status"] = new OpenApiSchema { Enum = [JsonValue.Create("challenge")!] }
                            }
                        },
                        new OpenApiSchema {
                            Not = new OpenApiSchema { AnyOf = [
                                new OpenApiSchema { Required = new HashSet<string> { "transaction" } },
                                new OpenApiSchema { Required = new HashSet<string> { "challenge" } }
                            ] },
                            Properties = new Dictionary<string, IOpenApiSchema> {
                                ["status"] = new OpenApiSchema { Enum = [JsonValue.Create("success")!, JsonValue.Create("failure")!] }
                            }
                        }
                    ],
                    Properties = new Dictionary<string, IOpenApiSchema> {
                        ["status"] = new OpenApiSchema { Type = JsonSchemaType.String, Enum = Enum.GetValues<LoginStatus>().Select(status => (JsonNode)JsonValue.Create(StatusName(status))!).ToList() },
                        ["transaction"] = new OpenApiSchema { Type = JsonSchemaType.String, Description = "Optional continuation reference for a challenge." },
                        ["message"] = new OpenApiSchema { Type = JsonSchemaType.String },
                        ["challenge"] = new OpenApiSchema {
                            Type = JsonSchemaType.Object, Required = new HashSet<string> { "type" }, AdditionalPropertiesAllowed = false,
                            Properties = new Dictionary<string, IOpenApiSchema> {
                                ["type"] = new OpenApiSchema { Type = JsonSchemaType.String, MinLength = 1 },
                                ["schema"] = new OpenApiSchema {
                                    Description = "Dynamic JSON Schema for the provider's interaction.",
                                    AnyOf = [new OpenApiSchema { Type = JsonSchemaType.Object }, new OpenApiSchema { Type = JsonSchemaType.Boolean }]
                                },
                                ["data"] = new OpenApiSchema { Description = "Provider-specific challenge data of any JSON type." }
                            }
                        },
                        ["data"] = new OpenApiSchema { Type = JsonSchemaType.Object, Description = "Provider-specific response data." },
                        ["tokens"] = DescribeTokens("Credentials issued only when status is success and a Token Issuer is configured.")
                    }
                };
                success.Content = new Dictionary<string, OpenApiMediaType> { [JsonType] = new() { Schema = response } };
            }
            return Task.CompletedTask;
        }
        private static Task DescribeRefresh(OpenApiOperation operation, OpenApiOperationTransformerContext context, CancellationToken cancellationToken) {
            // Document the manually parsed credential envelope and the shared token projection.
            operation.RequestBody = new OpenApiRequestBody {
                Required = true, Description = "UTF-8 JSON. JSON types with a +json suffix are also accepted.",
                Content = new Dictionary<string, OpenApiMediaType> { [JsonType] = new() { Schema = new OpenApiSchema {
                    Type = JsonSchemaType.Object, Required = new HashSet<string> { "refreshToken" }, AdditionalPropertiesAllowed = false,
                    Properties = new Dictionary<string, IOpenApiSchema> {
                        ["refreshToken"] = new OpenApiSchema { Type = JsonSchemaType.String, Pattern = "\\S", Description = "Opaque refresh credential." }
                    }
                } } }
            };
            if (operation.Responses?["200"] is OpenApiResponse success) {
                success.Content = new Dictionary<string, OpenApiMediaType> { [JsonType] = new() { Schema = new OpenApiSchema {
                    Type = JsonSchemaType.Object, Required = new HashSet<string> { "tokens" }, AdditionalPropertiesAllowed = false,
                    Properties = new Dictionary<string, IOpenApiSchema> { ["tokens"] = DescribeTokens("Current credentials returned by the issuer.") }
                } } };
            }
            if (operation.Responses?["401"] is OpenApiResponse rejected) rejected.Description = "Refresh credential rejected or renewal unavailable.";
            if (operation.Responses?["404"] is OpenApiResponse unavailable) unavailable.Description = "No Token Issuer is configured.";
            return Task.CompletedTask;
        }
        private static OpenApiSchema DescribeTokens(string description) {
            // Use the same token set schema for login and renewal.
            var token = new OpenApiSchema {
                Type = JsonSchemaType.Object, Required = new HashSet<string> { "value", "expiresAt" }, AdditionalPropertiesAllowed = false,
                Properties = new Dictionary<string, IOpenApiSchema> {
                    ["value"] = new OpenApiSchema { Type = JsonSchemaType.String, Description = "Opaque credential." },
                    ["expiresAt"] = new OpenApiSchema { Type = JsonSchemaType.String, Format = "date-time", Description = "Absolute UTC expiration." }
                }
            };
            return new OpenApiSchema {
                Type = JsonSchemaType.Object, Description = description, Required = new HashSet<string> { "access" }, AdditionalPropertiesAllowed = false,
                Properties = new Dictionary<string, IOpenApiSchema> { ["access"] = token, ["refresh"] = token }
            };
        }
    }
}
