using System.Security.Claims;
using System.Security.Cryptography;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.IdentityStore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace DProjects.XShell.Services.Auth.Authentication {

    // Stores one claim declaration from configured credentials before it is bound to an identity.
    internal sealed class CredentialClaim {

        // props
        public required string Type { get; init; }
        public required string Value { get; init; }
    }

    // Retrieves credentials scoped to an exact, case-sensitive authentication scheme name.
    public interface ICredentialSource<T> {
        ValueTask<IReadOnlyDictionary<string, T>> GetAsync(string scheme, CancellationToken cancellationToken);
    }

    // Serves credentials declared in private configuration by authentication scheme.
    internal sealed class ConfiguredCredentials<T>(IEnumerable<ConfiguredCredentials<T>.SchemeCredentials> schemes) : ICredentialSource<T> {

        // inner classes
        internal sealed record SchemeCredentials(string Name, IReadOnlyDictionary<string, T> Credentials);

        // fields
        private readonly Dictionary<string, IReadOnlyDictionary<string, T>> mSchemes =
            schemes.ToDictionary(item => item.Name, item => item.Credentials, StringComparer.Ordinal);

        // methods
        internal static void Add(IServiceCollection services, string scheme, IReadOnlyDictionary<string, T> credentials) {
            // Keep each scheme's credentials independent while sharing one source per credential type.
            services.AddSingleton(new SchemeCredentials(scheme, credentials));
            services.TryAddSingleton<ICredentialSource<T>, ConfiguredCredentials<T>>();
        }
        public ValueTask<IReadOnlyDictionary<string, T>> GetAsync(string scheme, CancellationToken cancellationToken) {
            // Provide the credentials available for the requested authentication scheme.
            return ValueTask.FromResult(mSchemes[scheme]);
        }
    }

    // Binds configured key material and claims and creates authenticated principals.
    internal static class Credentials {

        // fields
        internal const string NameClaim = "name";
        internal const string RoleClaim = "role";

        // methods
        internal static ClaimsPrincipal CreatePrincipal(string scheme, Claim[] claims) {
            // Attach the credential's claims to an authenticated identity for the active scheme.
            return new(new ClaimsIdentity(claims, scheme, NameClaim, RoleClaim));
        }
        internal static ClaimsPrincipal? CreateIdentityPrincipal(string scheme, string issuer, IdentityRecord identity) {
            // Both store-backed handlers issue the same authoritative metadata and ordered claims.
            if (!IdentityRecord.IsIssuer(issuer)) return null;
            var claims = new Claim[identity.Claims.Count + 2];
            claims[0] = new Claim("iss", issuer, ClaimValueTypes.String, issuer);
            claims[1] = new Claim("sub", identity.Subject, ClaimValueTypes.String, issuer);
            for (var index = 0; index < identity.Claims.Count; index++) {
                var claim = identity.Claims[index];
                claims[index + 2] = new Claim(claim.Type, claim.Value, ClaimValueTypes.String, issuer);
            }
            return CreatePrincipal(scheme, claims);
        }
        internal static Claim[] BindClaims(CredentialClaim[] claims, string field) {
            // Preserve declaration order and independent occurrences of the same claim type.
            if (claims == null || claims.Any(claim => claim == null || string.IsNullOrWhiteSpace(claim.Type) || claim.Value == null)) {
                throw new ServerConfigurationException($"{field}: Expected claims with a nonempty type and a string value.");
            }
            return claims.Select(claim => new Claim(claim.Type, claim.Value)).ToArray();
        }
        internal static ECDsa? ImportP256PublicKey(string? pem, out byte[] der, int maximumDerLength = int.MaxValue) {
            // Require one SPKI block and consume its entire payload when importing the named P-256 key.
            der = [];
            var input = pem.AsSpan();
            if (!PemEncoding.TryFind(input, out var fields) || fields.DecodedDataLength > maximumDerLength || input[fields.Label] is not "PUBLIC KEY" ||
                !input[..fields.Location.Start].Trim().IsEmpty || !input[fields.Location.End..].Trim().IsEmpty) return null;
            var bytes = new byte[fields.DecodedDataLength];
            if (!Convert.TryFromBase64Chars(input[fields.Base64Data], bytes, out var written) || written != bytes.Length) return null;

            var key = ECDsa.Create();
            var valid = false;
            try {
                key.ImportSubjectPublicKeyInfo(bytes, out var consumed);
                valid = consumed == bytes.Length && key.ExportParameters(false).Curve.Oid.Value == ECCurve.NamedCurves.nistP256.Oid.Value;
                if (!valid) return null;
                der = bytes;
                return key;
            } catch (Exception exception) when (exception is CryptographicException or ArgumentException or NotSupportedException) {
                return null;
            } finally {
                if (!valid) key.Dispose();
            }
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
