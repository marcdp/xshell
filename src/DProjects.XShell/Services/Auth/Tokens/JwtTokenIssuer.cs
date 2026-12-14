using System.Security.Claims;
using System.Security.Cryptography;
using DProjects.XShell.Services.Auth.IdentityStore;
using DProjects.XShell.Services.Auth.Login;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace DProjects.XShell.Services.Auth.Tokens {

    // Issues and renews local access credentials using current Identity Store data.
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
            internal JsonWebKey ExportPublicKey() {
                // Export the point used to compare signing keys and validate the refresh profile.
                lock (mLock) {
                    ObjectDisposedException.ThrowIf(mDisposed, this);
                    var point = key.ExportParameters(false).Q;
                    return new JsonWebKey { Kty = "EC", Crv = "P-256", X = Base64UrlEncoder.Encode(point.X!), Y = Base64UrlEncoder.Encode(point.Y!),
                        Kid = keyId, Alg = JwtAccessToken.Algorithm };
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
        private readonly JwtRefreshToken? mRefresh;

        // ctor
        internal JwtTokenIssuer(IIdentityStore store, SigningKey key, TimeProvider clock, string issuer, string audience, TimeSpan lifetime, JwtRefreshToken? refresh) {
            mStore = store;
            mKey = key;
            mClock = clock;
            mIssuer = issuer;
            mAudience = audience;
            mLifetime = lifetime;
            mRefresh = refresh;
        }

        // methods
        public async ValueTask<TokenResult> IssueAsync(LoginResult result, CancellationToken cancellationToken = default) {
            // Snapshot local authentication metadata and reload the authoritative record before issuing credentials.
            cancellationToken.ThrowIfCancellationRequested();
            ArgumentNullException.ThrowIfNull(result);
            var subject = GetSubject(result.Principal);
            var record = await FindEligibleAsync(subject, cancellationToken).ConfigureAwait(false) ??
                throw new InvalidOperationException("The authenticated local identity is unavailable for token issuance.");

            // Establish the absolute expiration once, using the same whole-second issuance time for both credentials.
            var issuedAt = DateTimeOffset.FromUnixTimeSeconds(mClock.GetUtcNow().ToUnixTimeSeconds());
            var refresh = mRefresh?.Issue(subject, issuedAt, cancellationToken);
            var access = IssueAccess(record, issuedAt, issuedAt + mLifetime, cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            if (access.ExpiresAt <= mClock.GetUtcNow()) throw new InvalidOperationException("The access token expired during issuance.");
            return new TokenResult(access, refresh);
        }
        public async ValueTask<TokenResult?> RefreshAsync(string refreshToken, CancellationToken cancellationToken = default) {
            // Reject invalid credentials before consulting the Identity Store.
            cancellationToken.ThrowIfCancellationRequested();
            if (mRefresh == null || await mRefresh.ValidateAsync(refreshToken, cancellationToken).ConfigureAwait(false) is not { } refresh) return null;
            var record = await FindEligibleAsync(refresh.Subject, cancellationToken).ConfigureAwait(false);
            if (record == null) return null;

            // Cap the new access lifetime at the original deadline, even if the lookup or signing took time.
            var now = mClock.GetUtcNow();
            if (refresh.ExpiresAt <= now) return null;
            var issuedAt = DateTimeOffset.FromUnixTimeSeconds(now.ToUnixTimeSeconds());
            var expiresAt = issuedAt + mLifetime;
            if (expiresAt > refresh.ExpiresAt) expiresAt = refresh.ExpiresAt;
            var access = IssueAccess(record, issuedAt, expiresAt, cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            return access.ExpiresAt > mClock.GetUtcNow() ? new TokenResult(access, new Token(refreshToken, refresh.ExpiresAt)) : null;
        }

        // methods private
        private async ValueTask<IdentityRecord?> FindEligibleAsync(string subject, CancellationToken cancellationToken) {
            // Require the same trusted store and an enabled record for the exact subject at lookup time.
            cancellationToken.ThrowIfCancellationRequested();
            if (mStore.Issuer != mIssuer) return null;
            var record = await mStore.FindAsync(subject, cancellationToken).ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();
            return record is { Enabled: true } && record.Subject == subject && mStore.Issuer == mIssuer ? record : null;
        }
        private Token IssueAccess(IdentityRecord record, DateTimeOffset issuedAt, DateTimeOffset expiresAt, CancellationToken cancellationToken) {
            // Use one projection for new and renewed access tokens, with claims from the current store record only.
            var claims = record.Claims.Where(claim => !ReservedClaims.Contains(claim.Type))
                .Select(claim => new Claim(claim.Type, claim.Value)).Append(new Claim("sub", record.Subject))
                .Append(new Claim("jti", Guid.NewGuid().ToString("N")));
            var value = mKey.Sign(new SecurityTokenDescriptor {
                Issuer = mIssuer, Audience = mAudience, TokenType = JwtAccessToken.Type, Subject = new ClaimsIdentity(claims),
                IssuedAt = issuedAt.UtcDateTime, NotBefore = issuedAt.UtcDateTime, Expires = expiresAt.UtcDateTime
            }, cancellationToken);
            return new Token(value, expiresAt);
        }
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
