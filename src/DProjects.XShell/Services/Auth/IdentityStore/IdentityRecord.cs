using System.Security.Claims;

namespace DProjects.XShell.Services.Auth.IdentityStore {

    public sealed record IdentityClaim(string Type, string Value);

    public sealed record IdentityRecord {

        // ctor
        public IdentityRecord(string subject, bool enabled, IReadOnlyList<IdentityClaim> claims) {
            ArgumentNullException.ThrowIfNull(claims);
            var snapshot = claims.ToArray();
            if (!IsIdentifier(subject)) throw new ArgumentException("Expected a valid subject.", nameof(subject));
            // Reserve the metadata supplied by the store and subject lookup.
            if (snapshot.Any(claim => claim == null || string.IsNullOrWhiteSpace(claim.Type) || claim.Value == null || IsReserved(claim.Type))) {
                throw new ArgumentException("Expected claims with a nonempty, non-reserved type and a string value.", nameof(claims));
            }
            Subject = subject;
            Enabled = enabled;
            Claims = Array.AsReadOnly(snapshot);
        }

        // props
        public string Subject { get; }
        public bool Enabled { get; }
        public IReadOnlyList<IdentityClaim> Claims { get; }

        // methods
        internal static bool IsIdentifier(string? value) {
            // Reject blank identity identifiers, surrounding whitespace, and control characters.
            return !string.IsNullOrWhiteSpace(value) && value.Length == value.Trim().Length &&
                !value.Any(char.IsControl);
        }
        internal static bool IsIssuer(string? value) {
            // Validate the issuer used to qualify stored identities.
            return IsIdentifier(value) && value != ClaimsIdentity.DefaultIssuer;
        }

        // methods private
        private static bool IsReserved(string type) {
            // Protect claims maintained by the authentication pipeline.
            return type.Equals("iss", StringComparison.OrdinalIgnoreCase) ||
                type.Equals("sub", StringComparison.OrdinalIgnoreCase) || type.Equals(ClaimTypes.NameIdentifier, StringComparison.OrdinalIgnoreCase);
        }
    }
}
