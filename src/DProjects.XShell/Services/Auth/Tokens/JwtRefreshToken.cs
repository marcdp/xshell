using System.Security.Claims;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.IdentityStore;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace DProjects.XShell.Services.Auth.Tokens {

    // Issues and verifies XShell's stateless refresh profile independently of JWT Bearer.
    internal sealed class JwtRefreshToken {

        // fields
        internal const string Type = "xshell-refresh+jwt";
        private const int MaximumSize = 4096;
        private readonly JwtTokenIssuer.SigningKey mKey;
        private readonly JsonWebTokenHandler mHandler = new() { MaximumTokenSizeInBytes = MaximumSize };
        private readonly TokenValidationParameters mValidation;
        private readonly TimeSpan mLifetime;

        // ctor
        internal JwtRefreshToken(JwtTokenIssuer.SigningKey key, JwtTokenIssuer.SigningKey accessKey, TimeProvider clock,
            string issuer, string audience, TimeSpan lifetime, string field) {
            // Compare canonical public points so distinct IDs and PEM envelopes cannot conceal key reuse.
            mKey = key;
            mLifetime = lifetime;
            var verificationKey = key.ExportPublicKey();
            var accessPublicKey = accessKey.ExportPublicKey();
            if (verificationKey.X == accessPublicKey.X && verificationKey.Y == accessPublicKey.Y) {
                throw new ServerConfigurationException($"{field}: Expected a different P-256 key from access signing.");
            }

            // Pin verification to this profile's public key and use the issuer's clock without skew.
            mValidation = new TokenValidationParameters {
                IssuerSigningKey = verificationKey, ValidateIssuerSigningKey = true, TryAllIssuerSigningKeys = false, RequireSignedTokens = true,
                ValidAlgorithms = [JwtAccessToken.Algorithm], ValidTypes = [Type],
                ValidIssuer = issuer, ValidateIssuer = true, ValidAudience = audience, RequireAudience = true, ValidateAudience = true,
                IgnoreTrailingSlashWhenValidatingAudience = false, ValidateLifetime = true, RequireExpirationTime = true, ClockSkew = TimeSpan.Zero,
                LifetimeValidator = (notBefore, expires, _, _) => {
                    var now = clock.GetUtcNow().UtcDateTime;
                    return notBefore is { } start && expires is { } end && start <= now && end > now;
                }
            };
        }

        // methods
        internal Token Issue(string subject, DateTimeOffset issuedAt, CancellationToken cancellationToken) {
            // Sign only the identity and validity metadata needed to renew a credential.
            var expiresAt = issuedAt + mLifetime;
            var value = mKey.Sign(new SecurityTokenDescriptor {
                Issuer = mValidation.ValidIssuer, Audience = mValidation.ValidAudience, TokenType = Type,
                Claims = new Dictionary<string, object> { ["sub"] = subject, ["jti"] = Guid.NewGuid().ToString("N") },
                IssuedAt = issuedAt.UtcDateTime, NotBefore = issuedAt.UtcDateTime, Expires = expiresAt.UtcDateTime
            }, cancellationToken);
            if (value.Length > MaximumSize) throw new InvalidOperationException("The refresh credential exceeds the size limit.");
            return new Token(value, expiresAt);
        }
        internal async ValueTask<(string Subject, DateTimeOffset ExpiresAt)?> ValidateAsync(string value, CancellationToken cancellationToken) {
            // Bound input before parsing and accept only a readable compact signed JWT, with no encryption or nesting.
            cancellationToken.ThrowIfCancellationRequested();
            if (string.IsNullOrEmpty(value) || value.Length > MaximumSize || value.Count(character => character == '.') != 2 ||
                !mHandler.CanReadToken(value)) return null;
            var result = await mHandler.ValidateTokenAsync(value, mValidation).ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();
            if (!result.IsValid) {
                if (result.Exception is SecurityTokenException or ArgumentException) return null;
                throw new InvalidOperationException("Refresh credential validation could not be completed.");
            }

            // Require one exact audience and the local subject from the validated claims.
            if (result.SecurityToken is not JsonWebToken token || token.Kid != mValidation.IssuerSigningKey.KeyId ||
                token.Audiences.Take(2).ToArray() is not [var audience] || audience != mValidation.ValidAudience ||
                result.ClaimsIdentity?.FindAll("sub").Take(2).ToArray() is not [{ Type: "sub", ValueType: ClaimValueTypes.String } subject] ||
                !IdentityRecord.IsIdentifier(subject.Value)) return null;
            return (subject.Value, new DateTimeOffset(token.ValidTo, TimeSpan.Zero));
        }
    }
}
