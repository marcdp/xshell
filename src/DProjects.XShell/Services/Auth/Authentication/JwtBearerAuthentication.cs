using System.Diagnostics.CodeAnalysis;
using System.Security.Claims;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.IdentityStore;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.IdentityModel.Tokens;

namespace DProjects.XShell.Services.Auth.Authentication {

    // Registers an ASP.NET Core JWT bearer scheme from the server configuration.
    public sealed class JwtBearerAuthentication : IAuthenticationRegistrar {

        // inner classes
        private sealed class Options {
            [DisallowNull]
            public string? Authority { get; init; }
            public required string Audience { get; init; }
            [DisallowNull]
            public string? Issuer { get; init; }
            [DisallowNull]
            public VerificationOptions? Verification { get; init; }
        }
        private sealed class VerificationOptions {
            public required string Algorithm { get; init; }
            public required string KeyId { get; init; }
            public required string PublicKeyPem { get; init; }
        }

        // methods
        public void Register(AuthenticationBuilder builder, string scheme, RegistrarOptions registrationOptions) {
            // Select one trust source at registration, importing only public material for explicit trust.
            var config = registrationOptions.Bind<Options>(includePropertyPath: false);
            var field = registrationOptions.Path;
            string? authorityUrl = null;
            JsonWebKey? key = null;
            if (string.IsNullOrWhiteSpace(config.Audience)) throw new ServerConfigurationException($"{field}.audience: Expected a nonempty audience.");
            if (config.Authority != null) {
                if (config.Issuer != null || config.Verification != null) {
                    throw new ServerConfigurationException($"{field}: Choose authority discovery or explicit issuer and verification settings.");
                }
                if (!Uri.TryCreate(config.Authority, UriKind.Absolute, out var authority) || authority.Scheme != "https" ||
                    authority.Host.Length == 0 || authority.UserInfo.Length != 0 || authority.Query.Length != 0 || authority.Fragment.Length != 0) {
                    throw new ServerConfigurationException($"{field}.authority: Expected an HTTPS authority.");
                }
                authorityUrl = authority.AbsoluteUri.TrimEnd('/');
            } else {
                if (!IdentityRecord.IsIssuer(config.Issuer) || config.Verification is not { } verification) {
                    throw new ServerConfigurationException($"{field}: Expected an HTTPS authority or a valid issuer and verification settings.");
                }
                JwtAccessToken.ValidateKeyOptions(verification.Algorithm, verification.KeyId, $"{field}.verification");
                using var publicKey = JwtAccessToken.ImportKey(verification.PublicKeyPem, privateKey: false, $"{field}.verification.publicKeyPem");
                var point = publicKey.ExportParameters(false).Q;
                key = new JsonWebKey { Kty = "EC", Crv = "P-256", X = Base64UrlEncoder.Encode(point.X!), Y = Base64UrlEncoder.Encode(point.Y!),
                    Kid = verification.KeyId, Alg = JwtAccessToken.Algorithm };
            }
            var audience = config.Audience;
            var issuer = config.Issuer;
            builder.AddJwtBearer(scheme, options => {
                // Native discovery is enabled only when the scheme declares an authority.
                options.Authority = authorityUrl;
                options.Audience = audience;
                options.RequireHttpsMetadata = true;
                options.MapInboundClaims = false;
                options.IncludeErrorDetails = false;
                options.TokenValidationParameters = new TokenValidationParameters {
                    NameClaimType = Credentials.NameClaim,
                    RoleClaimType = Credentials.RoleClaim,
                    RequireSignedTokens = true,
                    RequireExpirationTime = true,
                    RequireAudience = true,
                    ValidAudience = audience,
                    ValidIssuer = issuer,
                    IssuerSigningKey = key,
                    TryAllIssuerSigningKeys = key == null,
                    ValidAlgorithms = key == null ? ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512"] : [JwtAccessToken.Algorithm],
                    ValidTypes = key == null ? null : [JwtAccessToken.Type],
                    ValidateIssuerSigningKey = true,
                    ValidateIssuer = true,
                    ValidateAudience = true,
                    IgnoreTrailingSlashWhenValidatingAudience = false,
                    ValidateLifetime = true,
                    ClockSkew = key == null ? TimeSpan.FromMinutes(1) : TimeSpan.Zero
                };
                options.Events = new JwtBearerEvents {
                    OnMessageReceived = context => {
                        if (!context.Request.IsHttps && context.Request.Headers.Authorization.Any(value =>
                            value?.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) == true)) context.Fail("Invalid Bearer transport.");
                        return Task.CompletedTask;
                    },
                    OnTokenValidated = context => {
                        // Require an authoritative subject in tokens admitted by the local access-token profile.
                        if (key != null && (context.Principal?.FindAll("sub").Take(2).ToArray() is not [{ Type: "sub", ValueType: ClaimValueTypes.String } subject] ||
                            !IdentityRecord.IsIdentifier(subject.Value))) context.Fail("Invalid Bearer subject.");
                        return Task.CompletedTask;
                    }
                };
            });
            if (key != null) {
                // Match the issuer's exclusive expiration boundary while preserving native external-authority clock skew.
                builder.Services.TryAddSingleton(TimeProvider.System);
                builder.Services.AddOptions<JwtBearerOptions>(scheme).Configure<TimeProvider>((options, clock) => {
                    options.TokenValidationParameters.LifetimeValidator = (notBefore, expires, _, _) => {
                        var now = clock.GetUtcNow().UtcDateTime;
                        return expires is { } end && now < end && (notBefore == null || notBefore <= now);
                    };
                });
            }
        }
    }
}
