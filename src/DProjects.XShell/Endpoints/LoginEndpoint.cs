using System.Buffers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Threading.RateLimiting;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Login;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.OpenApi;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Net.Http.Headers;
using Microsoft.OpenApi;

namespace DProjects.XShell.Endpoints {

    // Exposes provider discovery and interactive exchanges through the native HTTPS endpoint group.
    [OpenApiMetadata("Login API", "1.0.0", Description = "Interactive authentication through configured Login Providers.")]
    public sealed class LoginEndpoint : IEndpoint, IDisposable {

        // inner classes
        public sealed class Options {
            public int MaxRequestBodyBytes { get; init; } = 64 * 1024;
        }

        private sealed record ProviderResponse(
            [property: JsonPropertyName("id"), JsonRequired] string Id,
            [property: JsonPropertyName("label"), JsonRequired] string Label,
            [property: JsonPropertyName("description"), JsonRequired] string Description);

        private sealed record ExchangeResponse(string Status, string? Transaction, string? Message, ChallengeResponse? Challenge, JsonElement? Data);
        private sealed record ChallengeResponse(string Type, JsonElement? Schema, JsonElement? Data);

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
            // Give the two login operations anonymous access while leaving the document on the group's policy.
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
                .WithDescription("Anonymous over HTTPS. All authentication outcomes use HTTP 200. Success confirms authentication without issuing credentials or establishing a session.")
                .Produces(StatusCodes.Status200OK)
                .Produces(StatusCodes.Status400BadRequest)
                .Produces(StatusCodes.Status403Forbidden)
                .Produces(StatusCodes.Status404NotFound)
                .Produces(StatusCodes.Status413PayloadTooLarge)
                .Produces(StatusCodes.Status415UnsupportedMediaType)
                .Produces(StatusCodes.Status429TooManyRequests)
                .Produces(StatusCodes.Status500InternalServerError)
                .AddOpenApiOperationTransformer(DescribeExchange);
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
        private async Task<IResult> ExchangeAsync(HttpContext context, string id) {
            // Require the effective HTTPS scheme before accessing the body or resolving a provider.
            PreventCaching(context.Response);
            var request = context.Request;
            var cancellationToken = context.RequestAborted;
            if (!request.IsHttps) return TypedResults.StatusCode(StatusCodes.Status403Forbidden);
            try {
                cancellationToken.ThrowIfCancellationRequested();
                var providers = context.RequestServices.GetRequiredService<LoginProviders>();
                if (!providers.Providers.Any(provider => provider.Id == id)) return TypedResults.NotFound();
                if (request.ContentLength > mBodyLimit) return TypedResults.StatusCode(StatusCodes.Status413PayloadTooLarge);
                if (!request.HasJsonContentType() || !MediaTypeHeaderValue.TryParse(request.ContentType, out var mediaType) ||
                    (mediaType.Charset.HasValue && !HeaderUtilities.RemoveQuotes(mediaType.Charset).Equals("utf-8", StringComparison.OrdinalIgnoreCase))) {
                    return TypedResults.StatusCode(StatusCodes.Status415UnsupportedMediaType);
                }

                // Bound concurrent exchanges and their admission rate without queues or caller-supplied keys.
                using var exchange = mExchanges.AttemptAcquire();
                if (!exchange.IsAcquired) return TypedResults.StatusCode(StatusCodes.Status429TooManyRequests);
                using var attempt = mAttempts.AttemptAcquire();
                if (!attempt.IsAcquired) return TypedResults.StatusCode(StatusCodes.Status429TooManyRequests);
                if (context.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } size &&
                    (size.MaxRequestBodySize == null || size.MaxRequestBodySize > mBodyLimit)) size.MaxRequestBodySize = mBodyLimit;
                var (input, error) = await ReadRequestAsync(request, cancellationToken);
                if (input == null) return TypedResults.StatusCode(error);

                // Invoke the selected scoped provider and map only public exchange values.
                cancellationToken.ThrowIfCancellationRequested();
                var provider = providers.Get(id);
                if (provider == null) return TypedResults.NotFound();
                var response = await provider.RequestAsync(input, cancellationToken);
                cancellationToken.ThrowIfCancellationRequested();
                var challenge = response.Challenge is { } item ? new ChallengeResponse(item.Type, item.Schema, item.Data) : null;
                return WriteJson(new ExchangeResponse(StatusName(response.Status), response.Transaction, response.Message, challenge, response.Data));
            } catch (Exception) {
                // Keep provider, activation, and serialization errors private while honoring request cancellation.
                cancellationToken.ThrowIfCancellationRequested();
                return TypedResults.StatusCode(StatusCodes.Status500InternalServerError);
            }
        }
        private async Task<(LoginRequest? Input, int Error)> ReadRequestAsync(HttpRequest request, CancellationToken cancellationToken) {
            // Read at most one byte past the limit even when the host cannot enforce a native body limit.
            var buffer = ArrayPool<byte>.Shared.Rent(mBodyLimit + 1);
            try {
                var length = 0;
                while (length <= mBodyLimit) {
                    var count = await request.Body.ReadAsync(buffer.AsMemory(length, mBodyLimit + 1 - length), cancellationToken);
                    if (count == 0) return (ParseRequest(buffer.AsMemory(0, length)), StatusCodes.Status400BadRequest);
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
        private static LoginRequest? ParseRequest(ReadOnlyMemory<byte> body) {
            // Enforce strict UTF-8, bounded JSON depth, and unambiguous property names throughout the payload.
            try {
                _ = Utf8.GetCharCount(body.Span);
                using var document = JsonDocument.Parse(body, DocumentOptions);
                if (document.RootElement.ValueKind != JsonValueKind.Object) return null;
                string? transaction = null;
                JsonElement? data = null;
                foreach (var property in document.RootElement.EnumerateObject()) {
                    if (property.NameEquals("transaction"u8) && property.Value.ValueKind == JsonValueKind.String) transaction = property.Value.GetString();
                    else if (property.NameEquals("data"u8) && property.Value.ValueKind == JsonValueKind.Object) data = property.Value;
                    else return null;
                }
                return new LoginRequest(data, transaction);
            } catch (Exception error) when (error is JsonException or DecoderFallbackException or InvalidOperationException) {
                return null;
            }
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
                        ["data"] = new OpenApiSchema { Type = JsonSchemaType.Object, Description = "Provider-specific response data." }
                    }
                };
                success.Content = new Dictionary<string, OpenApiMediaType> { [JsonType] = new() { Schema = response } };
            }
            return Task.CompletedTask;
        }
    }
}
