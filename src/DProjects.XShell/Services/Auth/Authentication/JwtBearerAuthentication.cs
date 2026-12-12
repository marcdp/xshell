using DProjects.XShell.Configuration;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.Tokens;

namespace DProjects.XShell.Services.Auth.Authentication {

    // Registers an ASP.NET Core JWT bearer scheme from the server configuration.
    public sealed class JwtBearerAuthentication : IAuthenticationRegistrar {

        // inner classes
        private sealed class Options {
            public required string Authority { get; init; }
            public required string Audience { get; init; }
        }

        // methods
        public void Register(AuthenticationBuilder builder, string scheme, RegistrarOptions registrationOptions) {
            // Resolve issuer metadata and signing keys through the native HTTPS discovery handler.
            var config = registrationOptions.Bind<Options>();
            if (!Uri.TryCreate(config.Authority, UriKind.Absolute, out var authority) || authority.Scheme != "https" ||
                authority.Host.Length == 0 || authority.UserInfo.Length != 0 || authority.Query.Length != 0 || authority.Fragment.Length != 0 ||
                string.IsNullOrWhiteSpace(config.Audience)) {
                throw new ServerConfigurationException($"{registrationOptions.Path}: Expected an HTTPS authority and a nonempty audience.");
            }
            builder.AddJwtBearer(scheme, options => {
                options.Authority = authority.AbsoluteUri.TrimEnd('/');
                options.Audience = config.Audience;
                options.RequireHttpsMetadata = true;
                options.MapInboundClaims = false;
                options.IncludeErrorDetails = false;
                options.TokenValidationParameters = new TokenValidationParameters {
                    NameClaimType = Credentials.NameClaim,
                    RoleClaimType = Credentials.RoleClaim,
                    RequireSignedTokens = true,
                    RequireExpirationTime = true,
                    RequireAudience = true,
                    ValidAudience = config.Audience,
                    ValidAlgorithms = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512"],
                    ValidateIssuerSigningKey = true,
                    ValidateIssuer = true,
                    ValidateAudience = true,
                    IgnoreTrailingSlashWhenValidatingAudience = false,
                    ValidateLifetime = true,
                    ClockSkew = TimeSpan.FromMinutes(1)
                };
                options.Events = new JwtBearerEvents {
                    OnMessageReceived = context => {
                        if (!context.Request.IsHttps && context.Request.Headers.Authorization.Any(value =>
                            value?.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) == true)) context.Fail("Invalid Bearer transport.");
                        return Task.CompletedTask;
                    }
                };
            });
        }
    }
}
