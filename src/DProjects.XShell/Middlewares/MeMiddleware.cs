using System.Security.Claims;
using System.Text.Json.Serialization;
using DProjects.XShell.Configuration;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Http;

namespace DProjects.XShell.Middlewares {

    public sealed class MeMiddleware {

        // options
        public sealed class Options {
            public string[] Claims { get; init; } = [];
        }

        private sealed record IdentityResponse(
            [property: JsonPropertyName("issuer"), JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Issuer,
            [property: JsonPropertyName("subject"), JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Subject,
            [property: JsonPropertyName("expiresAt"), JsonIgnore(Condition = JsonIgnoreCondition.Never)] DateTime? ExpiresAt,
            [property: JsonPropertyName("claims")] IdentityClaim[] Claims);

        private sealed record IdentityClaim([property: JsonPropertyName("type")] string Type, [property: JsonPropertyName("value")] string Value);

        // vars
        private readonly RequestDelegate mNext;
        private readonly HashSet<string> mClaimTypes;

        // ctor
        public MeMiddleware(RequestDelegate next, Options options) {
            // Validate and snapshot the claim types before handling requests.
            if (options.Claims == null || options.Claims.Any(string.IsNullOrWhiteSpace)) {
                throw new ServerConfigurationException("options.claims: Expected an array of distinct nonblank claim types.");
            }
            mClaimTypes = new HashSet<string>(options.Claims, StringComparer.Ordinal);
            if (mClaimTypes.Count != options.Claims.Length) {
                throw new ServerConfigurationException("options.claims: Expected an array of distinct nonblank claim types.");
            }
            mNext = next;
        }

        // methods
        public Task InvokeAsync(HttpContext context) {
            // Handle only the mount itself, including its trailing-slash form.
            var path = context.Request.Path;
            if (path.HasValue && path != "/") return mNext(context);

            var response = context.Response;
            response.Headers.CacheControl = "private, no-store";
            if (!HttpMethods.IsGet(context.Request.Method)) {
                response.Headers.Allow = HttpMethods.Get;
                response.StatusCode = StatusCodes.Status405MethodNotAllowed;
                return Task.CompletedTask;
            }

            // Use one authenticated identity from the principal established by the host or mount policy.
            var principal = context.User;
            var identities = principal.Identities.Where(identity => identity.IsAuthenticated).Take(2).ToArray();
            if (!context.Request.IsHttps || identities.Length == 0) {
                response.StatusCode = StatusCodes.Status401Unauthorized;
                return Task.CompletedTask;
            }
            if (identities.Length != 1) {
                response.StatusCode = StatusCodes.Status403Forbidden;
                return Task.CompletedTask;
            }

            // Resolve the stable subject and its issuer, rejecting conflicting authenticated values.
            context.RequestAborted.ThrowIfCancellationRequested();
            var claims = identities[0].Claims.ToArray();
            var subjects = claims.Where(claim => claim.Type is "sub" or ClaimTypes.NameIdentifier).ToArray();
            var issuers = claims.Where(claim => claim.Type == "iss").Select(claim => claim.Value)
                .Concat(subjects.Select(claim => claim.Issuer)).Where(issuer => issuer != ClaimsIdentity.DefaultIssuer);
            if (!TryGetUniqueValue(issuers, out var issuer) || !TryGetUniqueValue(subjects.Select(claim => claim.Value), out var subject)) {
                response.StatusCode = StatusCodes.Status403Forbidden;
                return Task.CompletedTask;
            }

            // Accept expiration only from a successful ticket for this principal and project the allowlisted claims in their original order.
            var authentication = context.Features.Get<IAuthenticateResultFeature>()?.AuthenticateResult;
            var expiresAt = authentication is { Succeeded: true } && ReferenceEquals(authentication.Principal, principal)
                ? authentication.Properties?.ExpiresUtc?.UtcDateTime : null;
            var selected = claims.Where(claim => mClaimTypes.Contains(claim.Type)).Select(claim => new IdentityClaim(claim.Type, claim.Value)).ToArray();
            return response.WriteAsJsonAsync(new IdentityResponse(issuer, subject, expiresAt, selected), context.RequestAborted);
        }

        // methods (private)
        private static bool TryGetUniqueValue(IEnumerable<string> candidates, out string? value) {
            // Treat blank values as missing and identical repetitions as one value.
            var values = candidates.Where(candidate => !string.IsNullOrWhiteSpace(candidate)).Distinct(StringComparer.Ordinal).Take(2).ToArray();
            value = values.Length == 1 ? values[0] : null;
            return values.Length < 2;
        }
    }
}
