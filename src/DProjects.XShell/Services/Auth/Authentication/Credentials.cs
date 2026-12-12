using System.Security.Claims;
using DProjects.XShell.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace DProjects.XShell.Services.Auth.Authentication {

    internal sealed class CredentialClaim {
        public required string Type { get; init; }
        public required string Value { get; init; }
    }

    /// <summary>Retrieves credentials scoped to an exact, case-sensitive authentication scheme name.</summary>
    public interface ICredentialSource<T> {
        ValueTask<IReadOnlyDictionary<string, T>> GetAsync(string scheme, CancellationToken cancellationToken);
    }

    internal sealed class ConfiguredCredentials<T>(IEnumerable<ConfiguredCredentials<T>.SchemeCredentials> schemes) : ICredentialSource<T> {
        internal sealed record SchemeCredentials(string Name, IReadOnlyDictionary<string, T> Credentials);

        private readonly Dictionary<string, IReadOnlyDictionary<string, T>> mSchemes =
            schemes.ToDictionary(item => item.Name, item => item.Credentials, StringComparer.Ordinal);

        internal static void Add(IServiceCollection services, string scheme, IReadOnlyDictionary<string, T> credentials) {
            // Keep each scheme's credentials independent while sharing one source per credential type.
            services.AddSingleton(new SchemeCredentials(scheme, credentials));
            services.TryAddSingleton<ICredentialSource<T>, ConfiguredCredentials<T>>();
        }

        public ValueTask<IReadOnlyDictionary<string, T>> GetAsync(string scheme, CancellationToken cancellationToken) =>
            ValueTask.FromResult(mSchemes[scheme]);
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
