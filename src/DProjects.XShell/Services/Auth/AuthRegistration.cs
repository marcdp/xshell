using System.Net;
using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Endpoints;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Services.Auth.IdentityStore;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace DProjects.XShell.Services.Auth {

    // Registers configured authentication, authorization, proxy, and CORS services and wires them into the host pipeline.
    internal static class AuthRegistration {

        // inner classes
        private sealed record TrustedProxySettings(ForwardedHeadersOptions Options);

        // fields
        private const string CorsPolicy = "DProjects.XShell.Cors";

        // methods
        internal static void Add(WebApplicationBuilder builder, ServerConfiguration configuration) {
            // Register native policies and schemes before the builder creates the host's service provider.
            var auth = configuration.Auth ?? throw new ServerConfigurationException("auth: Expected an object.");
            var settings = auth.Authentication;
            var authorization = auth.Authorization;
            if (settings?.Schemes == null) throw new ServerConfigurationException("auth.authentication: Expected an object with a schemes object.");
            if (authorization?.Policies == null) throw new ServerConfigurationException("auth.authorization: Expected an object with a policies object.");
            var services = builder.Services;
            if (auth.IdentityStore is { } store) IdentityStoreRegistration.Add(services, store);
            var defaults = new[] { settings.DefaultScheme, settings.DefaultAuthenticateScheme, settings.DefaultChallengeScheme, settings.DefaultForbidScheme };
            if (defaults.Any(value => value != null && !IsName(value))) throw new ServerConfigurationException("auth.authentication: Invalid default scheme name.");
            if (settings.Schemes.Count != 0 || authorization.Policies.Count != 0 || defaults.Any(value => value != null) ||
                configuration.Middlewares.Any(middleware => middleware.Authorization != null) ||
                configuration.Endpoints.Any(endpoint => endpoint.Authorization != null)) {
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
        internal static (AuthorizationPolicy?[] Middleware, IReadOnlyDictionary<string, AuthorizationPolicy> Named) Use(
            WebApplication app, MiddlewareRegistration[] registrations, EndpointRegistration[] endpoints,
            string[] schemeNames, string[] policyNames, bool hasCors) {
            // Resolve names against the final ASP.NET Core DI registrations, including schemes supplied by the embedding host.
            var services = app.Services;
            StartupValidation.Run(services);
            var schemes = services.GetService<IAuthenticationSchemeProvider>();
            var provider = services.GetService<IAuthorizationPolicyProvider>();
            var result = new AuthorizationPolicy?[registrations.Length];
            var references = registrations.Select(middleware => middleware.Authorization)
                .Concat(endpoints.Select(endpoint => endpoint.Authorization))
                .Concat(policyNames).OfType<string>().Distinct(StringComparer.OrdinalIgnoreCase);
            var resolved = new Dictionary<string, AuthorizationPolicy>(StringComparer.OrdinalIgnoreCase);
            foreach (var name in schemeNames) {
                if (schemes?.GetSchemeAsync(name).GetAwaiter().GetResult() == null) {
                    throw new ServerConfigurationException($"auth.authentication.schemes.{name}.handler: Registrar did not register the configured scheme name.");
                }
            }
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
            return (result, resolved);
        }
        internal static bool IsName(string? value) {
            // Limit configured names to the supported ASCII characters and length.
            return value is { Length: > 0 and <= 128 } &&
                value.All(character => char.IsAsciiLetterOrDigit(character) || character is '-' or '_' or '.');
        }
        internal static bool ValidList(string[]? values, bool nonempty, Func<string, bool> predicate) {
            // Require unique entries that pass the caller's validation and enforce nonempty lists when requested.
            return values != null && (!nonempty || values.Length != 0) && values.All(predicate) && values.Distinct(StringComparer.Ordinal).Count() == values.Length;
        }
        internal static Uri? ParseOrigin(string? value, bool httpsOnly) {
            // Validate and normalize an origin before using it in a policy.
            return Uri.TryCreate(value, UriKind.Absolute, out var origin) && origin.Host.Length != 0 && !origin.Host.Contains('*') &&
            origin.UserInfo.Length == 0 && (origin.Scheme == "https" || (!httpsOnly && origin.Scheme == "http")) &&
            value == origin.GetLeftPart(UriPartial.Authority) ? origin : null;
        }

        // methods private
        private static string? MergeDefault(string? existing, string? configured) {
            // Combine configured policy defaults with the existing defaults.
            if (existing != null && configured != null && existing != configured) {
                throw new ServerConfigurationException("auth.authentication: A default conflicts with the embedding application's configuration.");
            }
            return configured ?? existing;
        }
        private static void ValidateScheme(IAuthenticationSchemeProvider provider, string name, string field) {
            // Check that a referenced authentication scheme is declared.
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
            // Register the authentication handlers selected by the server configuration.
            foreach (var (name, scheme) in schemes) {
                if (!IsName(name)) throw new ServerConfigurationException("auth.authentication.schemes: Expected a valid scheme name.");
                var field = $"auth.authentication.schemes.{name}";
                if (scheme == null) throw new ServerConfigurationException($"{field}: Expected a scheme object.");
                if (string.IsNullOrWhiteSpace(scheme.Handler)) throw new ServerConfigurationException($"{field}.handler: Expected a class reference.");
                if (scheme.Options.ValueKind != JsonValueKind.Object) throw new ServerConfigurationException($"{field}.options: Expected an object.");

                // Preserve validated configuration diagnostics and redact other registrar errors.
                var registrar = ConfiguredType.CreateRegistrar<IAuthenticationRegistrar>(scheme.Handler, field, "authentication");
                try {
                    registrar.Register(builder, name, new RegistrarOptions(scheme.Options, $"{field}.options", includePropertyPath: true));
                } catch (Exception exception) when (exception is not (ServerConfigurationException or OperationCanceledException)) {
                    throw new ServerConfigurationException($"{field}.options: Could not register the authentication scheme. Check the handler and its options.");
                }
            }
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
            // Turn configured access requirements into authorization policies.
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
        private static bool IsHttpToken(string? value) {
            // Restrict scheme tokens to the HTTP token character set.
            return value is { Length: > 0 and <= 128 } && value != "*" &&
                value.All(character => char.IsAsciiLetterOrDigit(character) || "!#$%&'*+-.^_`|~".Contains(character));
        }
    }
}
