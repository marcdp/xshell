using System.Security.Claims;
using System.Text.Json.Serialization;
using DProjects.XShell.Configuration;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Routing;

namespace DProjects.XShell.Endpoints {

    // Returns the current authenticated identity with the claims allowed by the endpoint configuration.
    [RequiresTrustedRequestScheme]
    [OpenApiMetadata("Identity API", "1.0.0", Description = "Returns information about the currently authenticated identity.")]
    public sealed class MeEndpoint : IEndpoint {

        // inner classes
        public sealed class Options {
            public string[] Claims { get; init; } = [];
        }

        private sealed record IdentityResponse(
            [property: JsonPropertyName("issuer"), JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Issuer,
            [property: JsonPropertyName("subject"), JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Subject,
            [property: JsonPropertyName("expiresAt"), JsonIgnore(Condition = JsonIgnoreCondition.Never)] DateTime? ExpiresAt,
            [property: JsonPropertyName("claims")] IdentityClaim[] Claims);

        private sealed record IdentityClaim([property: JsonPropertyName("type")] string Type, [property: JsonPropertyName("value")] string Value);

        // fields
        private readonly HashSet<string> mClaimTypes;

        // ctor
        public MeEndpoint(Options options) {
            if (options.Claims == null || options.Claims.Any(string.IsNullOrWhiteSpace)) {
                throw new ServerConfigurationException("options.claims: Expected an array of distinct nonblank claim types.");
            }
            mClaimTypes = new HashSet<string>(options.Claims, StringComparer.Ordinal);
            if (mClaimTypes.Count != options.Claims.Length) {
                throw new ServerConfigurationException("options.claims: Expected an array of distinct nonblank claim types.");
            }
        }

        // methods
        public void Map(IEndpointRouteBuilder endpoints) {
            // Describe the Identity response and the handler's HTTPS and authentication requirements.
            endpoints.MapGet("", GetIdentity)
                .WithSummary("Get the current identity")
                .WithDescription("Requires HTTPS and one authenticated identity.")
                .Produces(StatusCodes.Status403Forbidden);

            // Preserve the mount's method response without matching descendant paths.
            endpoints.MapFallback("", (HttpResponse response) => {
                response.Headers.CacheControl = "private, no-store";
                response.Headers.Allow = HttpMethods.Get;
                return TypedResults.StatusCode(StatusCodes.Status405MethodNotAllowed);
            }).ExcludeFromDescription();
        }

        // methods private
        private Results<Ok<IdentityResponse>, UnauthorizedHttpResult, StatusCodeHttpResult> GetIdentity(HttpContext context) {
            // Use one authenticated identity from the principal established by the host or endpoint policy.
            context.Response.Headers.CacheControl = "private, no-store";
            var principal = context.User;
            var identities = principal.Identities.Where(identity => identity.IsAuthenticated).Take(2).ToArray();
            if (!context.Request.IsHttps || identities.Length == 0) {
                return TypedResults.Unauthorized();
            }
            if (identities.Length != 1) {
                return TypedResults.StatusCode(StatusCodes.Status403Forbidden);
            }

            // Resolve the stable subject and its issuer, rejecting conflicting authenticated values.
            context.RequestAborted.ThrowIfCancellationRequested();
            var claims = identities[0].Claims.ToArray();
            var subjects = claims.Where(claim => claim.Type is "sub" or ClaimTypes.NameIdentifier).ToArray();
            var issuers = claims.Where(claim => claim.Type == "iss").Select(claim => claim.Value)
                .Concat(subjects.Select(claim => claim.Issuer)).Where(issuer => issuer != ClaimsIdentity.DefaultIssuer);
            if (!TryGetUniqueValue(issuers, out var issuer) || !TryGetUniqueValue(subjects.Select(claim => claim.Value), out var subject)) {
                return TypedResults.StatusCode(StatusCodes.Status403Forbidden);
            }

            // Accept expiration only from a successful ticket for this principal and project the allowlisted claims in their original order.
            var authentication = context.Features.Get<IAuthenticateResultFeature>()?.AuthenticateResult;
            var expiresAt = authentication is { Succeeded: true } && ReferenceEquals(authentication.Principal, principal)
                ? authentication.Properties?.ExpiresUtc?.UtcDateTime : null;
            var selected = claims.Where(claim => mClaimTypes.Contains(claim.Type)).Select(claim => new IdentityClaim(claim.Type, claim.Value)).ToArray();
            return TypedResults.Ok(new IdentityResponse(issuer, subject, expiresAt, selected));
        }
        private static bool TryGetUniqueValue(IEnumerable<string> candidates, out string? value) {
            // Treat blank values as missing and identical repetitions as one value.
            var values = candidates.Where(candidate => !string.IsNullOrWhiteSpace(candidate)).Distinct(StringComparer.Ordinal).Take(2).ToArray();
            value = values.Length == 1 ? values[0] : null;
            return values.Length < 2;
        }
    }
}
