namespace DProjects.XShell.Services.Auth.Tokens {

    // Holds an opaque credential and its absolute expiration without exposing its value in diagnostic strings.
    public sealed class Token {

        // ctor
        public Token(string value, DateTimeOffset expiresAt) {
            if (string.IsNullOrWhiteSpace(value)) throw new ArgumentException("Expected a nonblank credential.", nameof(value));
            if (expiresAt == default) throw new ArgumentOutOfRangeException(nameof(expiresAt), "Expected an explicit expiration.");
            Value = value;
            ExpiresAt = expiresAt;
        }

        // props
        public string Value { get; }
        public DateTimeOffset ExpiresAt { get; }
    }

    // Holds the complete credential set returned by issuance or successful renewal.
    public sealed class TokenResult {

        // ctor
        public TokenResult(Token access, Token? refresh = null) {
            ArgumentNullException.ThrowIfNull(access);
            // Compare absolute instants even if the tokens represent them with different offsets.
            if (refresh != null && access.ExpiresAt > refresh.ExpiresAt) {
                throw new ArgumentException("Access expiration must not exceed refresh expiration.", nameof(refresh));
            }
            Access = access;
            Refresh = refresh;
        }

        // props
        public Token Access { get; }
        public Token? Refresh { get; }
    }
}
