using System.Security.Claims;
using System.Security.Cryptography;
using DProjects.XShell.Services.Auth.IdentityStore;
using DProjects.XShell.Services.Auth.Login;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace DProjects.XShell.Services.Auth.Tokens {

    // Issues short-lived signed access tokens from current local identity data.
    internal sealed class JwtTokenIssuer : ITokenIssuer {

        // inner classes
        internal sealed class SigningKey(ECDsa key, string keyId) : IDisposable {
            private readonly Lock mLock = new();
            private readonly JsonWebTokenHandler mHandler = new() { SetDefaultTimesOnTokenCreation = false };
            private readonly SigningCredentials mCredentials = new(new ECDsaSecurityKey(key) { KeyId = keyId }, JwtAccessToken.Algorithm) {
                CryptoProviderFactory = new() { CacheSignatureProviders = false }
            };
            private bool mDisposed;

            internal string Sign(SecurityTokenDescriptor descriptor, CancellationToken cancellationToken) {
                // Serialize platform key access and check cancellation again after waiting for the key.
                lock (mLock) {
                    ObjectDisposedException.ThrowIf(mDisposed, this);
                    cancellationToken.ThrowIfCancellationRequested();
                    descriptor.SigningCredentials = mCredentials;
                    return mHandler.CreateToken(descriptor);
                }
            }
            public void Dispose() {
                // Release the host-owned private key after any active signing operation.
                lock (mLock) {
                    if (mDisposed) return;
                    mDisposed = true;
                    key.Dispose();
                }
            }
        }

        // fields
        private static readonly HashSet<string> ReservedClaims = new(StringComparer.OrdinalIgnoreCase) {
            "iss", "sub", "aud", "iat", "nbf", "exp", "jti", "typ", "alg", "kid", "cty",
            "acr", "amr", "auth_time", "azp", "client_id", "sid", "cnf",
            "password", "passwordHash", "passwordVerifier", "credentials", "apiKey", "apiKeys", "secretHash", "privateKey", "privateKeyPem", "transaction"
        };
        private readonly IIdentityStore mStore;
        private readonly SigningKey mKey;
        private readonly TimeProvider mClock;
        private readonly string mIssuer;
        private readonly string mAudience;
        private readonly TimeSpan mLifetime;

        // ctor
        internal JwtTokenIssuer(IIdentityStore store, SigningKey key, TimeProvider clock, string issuer, string audience, TimeSpan lifetime) {
            mStore = store;
            mKey = key;
            mClock = clock;
            mIssuer = issuer;
            mAudience = audience;
            mLifetime = lifetime;
        }

        // methods
        public async ValueTask<TokenResult> IssueAsync(LoginResult result, CancellationToken cancellationToken = default) {
            // Snapshot local authentication metadata and reload the authoritative record before issuing credentials.
            cancellationToken.ThrowIfCancellationRequested();
            ArgumentNullException.ThrowIfNull(result);
            var subject = GetSubject(result.Principal);
            var record = await mStore.FindAsync(subject, cancellationToken).ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();
            if (record is not { Enabled: true } || record.Subject != subject || mStore.Issuer != mIssuer) {
                throw new InvalidOperationException("The authenticated local identity is unavailable for token issuance.");
            }

            // Project only current store claims and use the exact whole-second lifetime encoded in the token.
            var claims = record.Claims.Where(claim => !ReservedClaims.Contains(claim.Type))
                .Select(claim => new Claim(claim.Type, claim.Value)).Append(new Claim("sub", subject))
                .Append(new Claim("jti", Guid.NewGuid().ToString("N")));
            var issuedAt = DateTimeOffset.FromUnixTimeSeconds(mClock.GetUtcNow().ToUnixTimeSeconds());
            var expiresAt = issuedAt + mLifetime;
            var value = mKey.Sign(new SecurityTokenDescriptor {
                Issuer = mIssuer, Audience = mAudience, TokenType = JwtAccessToken.Type, Subject = new ClaimsIdentity(claims),
                IssuedAt = issuedAt.UtcDateTime, NotBefore = issuedAt.UtcDateTime, Expires = expiresAt.UtcDateTime
            }, cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            if (expiresAt <= mClock.GetUtcNow()) throw new InvalidOperationException("The access token expired during issuance.");
            return new TokenResult(new Token(value, expiresAt));
        }
        public ValueTask<TokenResult?> RefreshAsync(string refreshToken, CancellationToken cancellationToken = default) {
            // Honor cancellation even though local credential renewal is unavailable in this phase.
            cancellationToken.ThrowIfCancellationRequested();
            return ValueTask.FromResult<TokenResult?>(null);
        }

        // methods private
        private string GetSubject(ClaimsPrincipal principal) {
            // Accept one authenticated identity with exactly the local Identity Store's issuer and subject claims.
            var identities = principal.Identities.Where(identity => identity?.IsAuthenticated == true).Take(2).ToArray();
            if (identities.Length == 1) {
                var claims = identities[0].Claims.ToArray();
                var issuers = claims.Where(claim => claim.Type.Equals("iss", StringComparison.OrdinalIgnoreCase)).ToArray();
                var subjects = claims.Where(claim => claim.Type.Equals("sub", StringComparison.OrdinalIgnoreCase) ||
                    claim.Type.Equals(ClaimTypes.NameIdentifier, StringComparison.OrdinalIgnoreCase)).ToArray();
                if (mStore.Issuer == mIssuer && issuers is [{ Type: "iss", ValueType: ClaimValueTypes.String } issuer] &&
                    subjects is [{ Type: "sub", ValueType: ClaimValueTypes.String } subject] && issuer.Value == mIssuer &&
                    issuer.Issuer == mIssuer && issuer.OriginalIssuer == mIssuer && subject.Issuer == mIssuer && subject.OriginalIssuer == mIssuer &&
                    IdentityRecord.IsIdentifier(subject.Value)) return subject.Value;
            }
            throw new InvalidOperationException("Token issuance requires one unambiguous authenticated local identity.");
        }
    }
}
