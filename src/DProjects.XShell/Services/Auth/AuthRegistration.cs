using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using DProjects.XShell.Services.Auth.Authentication;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;

namespace DProjects.XShell.Services.Auth {

    internal static class AuthRegistration {

        private const string CorsPolicy = "DProjects.XShell.Cors";

        private sealed record TrustedProxySettings(ForwardedHeadersOptions Options);

        private sealed class JwtConfiguration {
            public required string Authority { get; init; }
            public required string Audience { get; init; }
        }

        internal static void Add(WebApplicationBuilder builder, ServerConfiguration configuration) {
            // Register native policies and schemes before the builder creates the host's service provider.
            var auth = configuration.Auth ?? throw new ServerConfigurationException("auth: Expected an object.");
            var settings = auth.Authentication;
            var authorization = auth.Authorization;
            if (settings?.Schemes == null) throw new ServerConfigurationException("auth.authentication: Expected an object with a schemes object.");
            if (authorization?.Policies == null) throw new ServerConfigurationException("auth.authorization: Expected an object with a policies object.");
            var services = builder.Services;
            var defaults = new[] { settings.DefaultScheme, settings.DefaultAuthenticateScheme, settings.DefaultChallengeScheme, settings.DefaultForbidScheme };
            if (defaults.Any(value => value != null && !IsName(value))) throw new ServerConfigurationException("auth.authentication: Invalid default scheme name.");
            if (settings.Schemes.Count != 0 || authorization.Policies.Count != 0 || defaults.Any(value => value != null) ||
                configuration.Middlewares.Any(middleware => middleware.Authorization != null)) {
                if (builder.Configuration.GetValue<bool>("ForwardedHeaders_Enabled")) {
                    throw new ServerConfigurationException("Configure trusted proxies explicitly before enabling authentication.");
                }
                var authentication = services.AddAuthentication(options => {
                    // Keep the embedding application's defaults unless it explicitly chooses the same setting.
                    options.DefaultScheme = MergeDefault(options.DefaultScheme, settings.DefaultScheme);
                    options.DefaultAuthenticateScheme = MergeDefault(options.DefaultAuthenticateScheme, settings.DefaultAuthenticateScheme);
                    options.DefaultChallengeScheme = MergeDefault(options.DefaultChallengeScheme, settings.DefaultChallengeScheme);
                    options.DefaultForbidScheme = MergeDefault(options.DefaultForbidScheme, settings.DefaultForbidScheme);
                });
                AddSchemes(authentication, settings.Schemes);
                var policies = BindPolicies(authorization.Policies);
                services.AddAuthorization(options => {
                    foreach (var (name, policy) in policies) {
                        if (options.GetPolicy(name) != null) throw new ServerConfigurationException($"auth.authorization.policies.{name}: Policy is already registered.");
                        options.AddPolicy(name, policy);
                    }
                });
            }
            if (configuration.Cors is { } cors) AddCors(services, cors);
            AddTrustedProxies(services, configuration.Server.TrustedProxies);
        }

        internal static AuthorizationPolicy?[] Use(WebApplication app, MiddlewareRegistration[] registrations, string[] policyNames, bool hasCors) {
            // Resolve names against the final ASP.NET Core DI registrations, including schemes supplied by the embedding host.
            var services = app.Services;
            var schemes = services.GetService<IAuthenticationSchemeProvider>();
            var provider = services.GetService<IAuthorizationPolicyProvider>();
            var result = new AuthorizationPolicy?[registrations.Length];
            var references = registrations.Select(middleware => middleware.Authorization)
                .Concat(policyNames).OfType<string>().Distinct(StringComparer.OrdinalIgnoreCase);
            var resolved = new Dictionary<string, AuthorizationPolicy>(StringComparer.OrdinalIgnoreCase);
            if (schemes != null) {
                var options = services.GetRequiredService<IOptions<AuthenticationOptions>>().Value;
                foreach (var (name, field) in new[] {
                    (options.DefaultScheme, "defaultScheme"), (options.DefaultAuthenticateScheme, "defaultAuthenticateScheme"),
                    (options.DefaultChallengeScheme, "defaultChallengeScheme"), (options.DefaultForbidScheme, "defaultForbidScheme")
                }) {
                    if (name != null) ValidateScheme(schemes, name, $"auth.authentication.{field}");
                }
            }
            foreach (var name in references) {
                var policy = provider?.GetPolicyAsync(name).GetAwaiter().GetResult();
                if (policy == null || schemes == null) throw new ServerConfigurationException($"Authorization policy '{name}' is not registered.");
                ValidatePolicySchemes(schemes, policy, $"auth.authorization.policies.{name}");
                resolved.Add(name, policy);
            }
            // Hosted filesystems can also reference a native policy evaluated by that handler against the current principal.
            foreach (var registration in registrations) {
                if (registration.FilesystemPolicy is not { } name) continue;
                var policy = provider?.GetPolicyAsync(name).GetAwaiter().GetResult();
                if (policy == null) {
                    throw new ServerConfigurationException("A hosted filesystem references an unregistered authorization policy.");
                }
                if (policy.AuthenticationSchemes.Count != 0 && !name.Equals(registration.Authorization, StringComparison.OrdinalIgnoreCase)) {
                    throw new ServerConfigurationException("Declare a filesystem policy with explicit schemes in the middleware's authorization field.");
                }
            }
            for (var index = 0; index < result.Length; index++) {
                if (registrations[index].Authorization is { } name) result[index] = resolved[name];
            }

            // Trust the forwarding peer before CORS and authentication interpret the public request.
            var properties = ((IApplicationBuilder)app).Properties;
            if (services.GetService<TrustedProxySettings>() is { } forwarding) app.UseForwardedHeaders(forwarding.Options);
            if (hasCors) app.UseCors(CorsPolicy);
            if (schemes != null && !properties.ContainsKey("__AuthenticationMiddlewareSet")) app.UseAuthentication();
            return result;
        }

        internal static bool IsName(string? value) => value is { Length: > 0 and <= 128 } &&
            value.All(character => char.IsAsciiLetterOrDigit(character) || character is '-' or '_' or '.');

        // methods (private)
        private static string? MergeDefault(string? existing, string? configured) {
            if (existing != null && configured != null && existing != configured) {
                throw new ServerConfigurationException("auth.authentication: A default conflicts with the embedding application's configuration.");
            }
            return configured ?? existing;
        }

        private static void ValidateScheme(IAuthenticationSchemeProvider provider, string name, string field) {
            if (provider.GetSchemeAsync(name).GetAwaiter().GetResult() == null) {
                throw new ServerConfigurationException($"{field}: References an unregistered scheme.");
            }
        }

        private static void ValidatePolicySchemes(IAuthenticationSchemeProvider provider, AuthorizationPolicy policy, string field) {
            // With explicit schemes native authorization handlers issue the challenges. Otherwise native defaults must resolve.
            foreach (var name in policy.AuthenticationSchemes) ValidateScheme(provider, name, $"{field}.schemes");
            if (policy.AuthenticationSchemes.Count == 0 &&
                (provider.GetDefaultAuthenticateSchemeAsync().GetAwaiter().GetResult() == null ||
                 provider.GetDefaultChallengeSchemeAsync().GetAwaiter().GetResult() == null ||
                 provider.GetDefaultForbidSchemeAsync().GetAwaiter().GetResult() == null)) {
                throw new ServerConfigurationException($"{field}: A policy without explicit schemes requires unambiguous authentication, challenge and forbid defaults.");
            }
        }

        private static void AddSchemes(AuthenticationBuilder builder, Dictionary<string, ServerConfiguration.AuthenticationScheme> schemes) {
            var apiKeys = new Dictionary<string, IReadOnlyDictionary<string, ApiKeyCredential>>(StringComparer.Ordinal);
            var signatures = new Dictionary<string, IReadOnlyDictionary<string, HttpSignatureCredential>>(StringComparer.Ordinal);
            foreach (var (name, scheme) in schemes) {
                if (!IsName(name) || scheme == null || scheme.Options.ValueKind != JsonValueKind.Object) {
                    throw new ServerConfigurationException("auth.authentication.schemes: Each scheme requires a valid name, an implementation and an options object.");
                }

                // Bind each supported implementation to its own configuration type.
                var field = $"auth.authentication.schemes.{name}.options";
                switch (scheme.Implementation) {
                    case "api-key":
                        var api = (ApiKeyConfiguration)ServerConfigurationLoader.Deserialize(scheme.Options, typeof(ApiKeyConfiguration), field);
                        apiKeys.Add(name, BindApiKeys(api, field));
                        builder.AddScheme<ApiKeyOptions, ApiKeyHandler>(name, options => options.HeaderName = api.HeaderName);
                        break;
                    case "http-signature":
                        var signature = (HttpSignatureConfiguration)ServerConfigurationLoader.Deserialize(scheme.Options, typeof(HttpSignatureConfiguration), field);
                        var origin = ParseOrigin(signature.Origin, httpsOnly: true);
                        if (origin == null || signature.MaxBodyBytes is < 0 or > HttpSignatureProfile.MaximumBodyBytes ||
                            !ValidList(signature.RequiredHeaders, false, HttpSignatureProfile.IsCoveredHeader)) {
                            throw new ServerConfigurationException($"{field}: Expected an HTTPS origin, valid body limit and coverable request headers.");
                        }
                        signatures.Add(name, BindSignatureKeys(signature, field));
                        builder.AddScheme<HttpSignatureOptions, HttpSignatureHandler>(name, options => {
                            options.Origin = origin;
                            options.MaxBodyBytes = signature.MaxBodyBytes;
                            options.RequiredHeaders = signature.RequiredHeaders;
                        });
                        break;
                    case "jwt-bearer":
                        AddJwt(builder, name, (JwtConfiguration)ServerConfigurationLoader.Deserialize(scheme.Options, typeof(JwtConfiguration), field), field);
                        break;
                    default:
                        throw new ServerConfigurationException($"auth.authentication.schemes.{name}.implementation: Unsupported authentication implementation.");
                }
            }
            if (apiKeys.Count != 0) builder.Services.TryAddSingleton<ICredentialSource<ApiKeyCredential>>(new ConfiguredCredentials<ApiKeyCredential>(apiKeys));
            if (signatures.Count != 0) {
                builder.Services.TryAddSingleton<ICredentialSource<HttpSignatureCredential>>(new ConfiguredCredentials<HttpSignatureCredential>(signatures));
                builder.Services.TryAddSingleton<HttpSignatureReplayCache>();
            }
        }

        private static IReadOnlyDictionary<string, ApiKeyCredential> BindApiKeys(ApiKeyConfiguration config, string field) {
            // Compile canonical verifiers and reject ambiguous credential sets at startup.
            if (!ApiKeyHandler.IsHeaderName(config.HeaderName) || config.Credentials is not { Count: > 0 and <= 1024 }) {
                throw new ServerConfigurationException($"{field}: Expected a custom API key header and 1 to 1024 credentials.");
            }
            var result = new Dictionary<string, ApiKeyCredential>(StringComparer.Ordinal);
            var verifiers = new HashSet<string>(StringComparer.Ordinal);
            foreach (var (id, definition) in config.Credentials) {
                if (!IsName(id) || definition == null || !Credentials.TryDecode(definition.SecretHash, 32, 32, out var hash) ||
                    !verifiers.Add(definition.SecretHash)) {
                    throw new ServerConfigurationException($"{field}.credentials: Expected named credentials with distinct Base64 SHA-256 verifiers.");
                }
                result.Add(id, new ApiKeyCredential(hash, Credentials.BindClaims(definition.Claims, $"{field}.credentials.claims")));
            }
            return result;
        }

        private static IReadOnlyDictionary<string, HttpSignatureCredential> BindSignatureKeys(HttpSignatureConfiguration config, string field) {
            // Enroll only validated public keys or sufficiently long shared secrets for the selected algorithm.
            if (config.Credentials is not { Count: > 0 }) throw new ServerConfigurationException($"{field}.credentials: Enroll at least one signing key.");
            var result = new Dictionary<string, HttpSignatureCredential>(StringComparer.Ordinal);
            foreach (var (id, definition) in config.Credentials) {
                if (!HttpSignatureProfile.IsKeyId(id) || definition == null) {
                    throw new ServerConfigurationException($"{field}.credentials: Invalid signing key identifier or definition.");
                }
                var bytes = Array.Empty<byte>();
                var valid = definition.Algorithm switch {
                    HttpSignatureProfile.Ecdsa => Credentials.TryDecode(definition.Key, 1, 256, out bytes) && IsP256(bytes),
                    HttpSignatureProfile.Hmac => Credentials.TryDecode(definition.Key, 32, 3072, out bytes),
                    _ => throw new ServerConfigurationException($"{field}.credentials: Unsupported HTTP Message Signature algorithm.")
                };
                if (!valid) throw new ServerConfigurationException($"{field}.credentials: Invalid verification key for the selected algorithm.");
                // Normalize equivalent encodings of the public point and equivalent HMAC block keys for replay tracking.
                var fingerprint = SignatureFingerprint(definition.Algorithm, bytes);
                result.Add(id, new HttpSignatureCredential(definition.Algorithm, bytes, fingerprint,
                    Credentials.BindClaims(definition.Claims, $"{field}.credentials.claims")));
            }
            return result;
        }

        private static bool IsP256(byte[] bytes) {
            try {
                using var ecdsa = ECDsa.Create();
                ecdsa.ImportSubjectPublicKeyInfo(bytes, out var consumed);
                return consumed == bytes.Length && ecdsa.ExportParameters(false).Curve.Oid.Value == "1.2.840.10045.3.1.7";
            } catch (CryptographicException) {
                return false;
            }
        }

        private static string SignatureFingerprint(string algorithm, byte[] key) {
            if (algorithm == HttpSignatureProfile.Ecdsa) {
                using var ecdsa = ECDsa.Create();
                ecdsa.ImportSubjectPublicKeyInfo(key, out _);
                return algorithm + Convert.ToHexString(SHA256.HashData(ecdsa.ExportSubjectPublicKeyInfo()));
            }
            Span<byte> block = stackalloc byte[64];
            block.Clear();
            if (key.Length > block.Length) SHA256.HashData(key, block); else key.CopyTo(block);
            var result = algorithm + Convert.ToHexString(SHA256.HashData(block));
            CryptographicOperations.ZeroMemory(block);
            return result;
        }

        private static void AddJwt(AuthenticationBuilder builder, string name, JwtConfiguration config, string field) {
            // Resolve issuer metadata and signing keys through the native HTTPS discovery handler.
            if (!Uri.TryCreate(config.Authority, UriKind.Absolute, out var authority) || authority.Scheme != "https" ||
                authority.Host.Length == 0 || authority.UserInfo.Length != 0 || authority.Query.Length != 0 || authority.Fragment.Length != 0 ||
                string.IsNullOrWhiteSpace(config.Audience)) {
                throw new ServerConfigurationException($"{field}: Expected an HTTPS authority and a nonempty audience.");
            }
            builder.AddJwtBearer(name, options => {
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

        private static void AddTrustedProxies(IServiceCollection services, string[] addresses) {
            // Accept scheme forwarding from exact peers, while requiring the original Host and encoded target from the proxy.
            if (!ValidList(addresses, false, value => IPAddress.TryParse(value, out var address) &&
                !address.Equals(IPAddress.Any) && !address.Equals(IPAddress.IPv6Any))) {
                throw new ServerConfigurationException("server.trustedProxies: Expected exact proxy IP addresses.");
            }
            if (addresses.Length == 0) return;
            var options = new ForwardedHeadersOptions {
                ForwardLimit = 1,
                ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto,
                RequireHeaderSymmetry = true
            };
            options.KnownIPNetworks.Clear();
            options.KnownProxies.Clear();
            foreach (var address in addresses) options.KnownProxies.Add(IPAddress.Parse(address));
            services.AddSingleton(new TrustedProxySettings(options));
        }

        private static Dictionary<string, AuthorizationPolicy> BindPolicies(Dictionary<string, ServerConfiguration.AuthorizationPolicy> declarations) {
            var policies = new Dictionary<string, AuthorizationPolicy>(StringComparer.OrdinalIgnoreCase);
            foreach (var (name, declaration) in declarations) {
                if (!IsName(name) || declaration == null || policies.ContainsKey(name) ||
                    !ValidList(declaration.Schemes, false, IsName) ||
                    !ValidList(declaration.Roles, false, role => !string.IsNullOrWhiteSpace(role)) ||
                    declaration.Claims == null || declaration.Claims.Any(claim => claim == null || string.IsNullOrWhiteSpace(claim.Type) ||
                        !ValidList(claim.Values, false, value => value != null)) ||
                    (!declaration.RequireAuthenticatedUser && declaration.Roles.Length == 0 && declaration.Claims.Length == 0)) {
                    var field = IsName(name) ? $"auth.authorization.policies.{name}" : "auth.authorization.policies";
                    throw new ServerConfigurationException($"{field}: Invalid authorization policy name or requirements.");
                }

                // Native requirements are cumulative. Each role or claim value list is a set of alternatives.
                var policy = new AuthorizationPolicyBuilder(declaration.Schemes);
                if (declaration.RequireAuthenticatedUser) policy.RequireAuthenticatedUser();
                if (declaration.Roles.Length != 0) policy.RequireRole(declaration.Roles);
                foreach (var claim in declaration.Claims) {
                    if (claim.Values.Length == 0) policy.RequireClaim(claim.Type); else policy.RequireClaim(claim.Type, claim.Values);
                }
                policies.Add(name, policy.Build());
            }
            return policies;
        }

        private static void AddCors(IServiceCollection services, ServerConfiguration.CorsOptions config) {
            // Allow only configured origins, methods and headers. Native CORS handles preflight and response headers.
            if (!ValidList(config.Origins, true, value => ParseOrigin(value, httpsOnly: false) != null) ||
                !ValidList(config.Methods, true, IsHttpToken) || !ValidList(config.Headers, false, IsHttpToken)) {
                throw new ServerConfigurationException("cors: Expected explicit origins, methods and request headers.");
            }
            var (origins, methods, headers) = (config.Origins.ToArray(), config.Methods.ToArray(), config.Headers.ToArray());
            services.AddCors(options => options.AddPolicy(CorsPolicy, policy =>
                policy.WithOrigins(origins).WithMethods(methods).WithHeaders(headers)));
        }

        private static bool ValidList(string[]? values, bool nonempty, Func<string, bool> predicate) =>
            values != null && (!nonempty || values.Length != 0) && values.All(predicate) && values.Distinct(StringComparer.Ordinal).Count() == values.Length;

        private static bool IsHttpToken(string? value) => value is { Length: > 0 and <= 128 } && value != "*" &&
            value.All(character => char.IsAsciiLetterOrDigit(character) || "!#$%&'*+-.^_`|~".Contains(character));

        private static Uri? ParseOrigin(string? value, bool httpsOnly) =>
            Uri.TryCreate(value, UriKind.Absolute, out var origin) && origin.Host.Length != 0 && !origin.Host.Contains('*') &&
            origin.UserInfo.Length == 0 && (origin.Scheme == "https" || (!httpsOnly && origin.Scheme == "http")) &&
            value == origin.GetLeftPart(UriPartial.Authority) ? origin : null;
    }
}
