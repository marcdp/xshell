using System.Security.Claims;

namespace DProjects.XShell.Services.Auth.Authentication {

    internal sealed class CredentialClaim {
        public required string Type { get; init; }
        public required string Value { get; init; }
    }

    internal interface ICredentialSource<T> {
        ValueTask<IReadOnlyDictionary<string, T>> GetAsync(string scheme, CancellationToken cancellationToken);
    }

    internal sealed class ConfiguredCredentials<T>(Dictionary<string, IReadOnlyDictionary<string, T>> schemes) : ICredentialSource<T> {
        public ValueTask<IReadOnlyDictionary<string, T>> GetAsync(string scheme, CancellationToken cancellationToken) =>
            ValueTask.FromResult(schemes[scheme]);
    }

    internal static class Credentials {

        internal const string NameClaim = "name";
        internal const string RoleClaim = "role";

        internal static ClaimsPrincipal CreatePrincipal(string scheme, Claim[] claims) =>
            new(new ClaimsIdentity(claims, scheme, NameClaim, RoleClaim));

        internal static Claim[] BindClaims(CredentialClaim[] claims, string field) {
            // Preserve declaration order and independent occurrences of the same claim type.
            if (claims == null || claims.Any(claim => claim == null || string.IsNullOrWhiteSpace(claim.Type) || claim.Value == null)) {
                throw new ServerConfigurationException($"{field}: Expected claims with a nonempty type and a string value.");
            }
            return claims.Select(claim => new Claim(claim.Type, claim.Value)).ToArray();
        }

        internal static bool TryDecode(string? value, int minimum, int maximum, out byte[] bytes) {
            // Accept only canonical standard Base64 and bound allocations before decoding.
            bytes = [];
            if (value == null || value.Length > (maximum + 2) / 3 * 4) return false;
            Span<byte> buffer = stackalloc byte[maximum + 2];
            if (!Convert.TryFromBase64String(value, buffer, out var length) || length < minimum || length > maximum ||
                !value.AsSpan().SequenceEqual(Convert.ToBase64String(buffer[..length]))) return false;
            bytes = buffer[..length].ToArray();
            return true;
        }
    }
}
