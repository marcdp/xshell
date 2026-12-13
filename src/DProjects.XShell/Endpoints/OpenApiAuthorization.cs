using DProjects.XShell.Services.Auth.Authentication;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.OpenApi;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Microsoft.OpenApi;

namespace DProjects.XShell.Endpoints {

    // Describes the endpoint's authorization requirements and supported authentication schemes in OpenAPI.
    internal sealed class OpenApiAuthorization : IOpenApiOperationTransformer {

        // methods
        public async Task TransformAsync(OpenApiOperation operation, OpenApiOperationTransformerContext context, CancellationToken cancellationToken) {
            // Read the same endpoint metadata and policy provider as native authorization.
            var metadata = context.Description.ActionDescriptor.EndpointMetadata;
            if (metadata.OfType<IAllowAnonymous>().Any()) return;
            var services = context.ApplicationServices;
            var policies = services.GetService<IAuthorizationPolicyProvider>();
            if (policies == null) return;
            var authorize = metadata.OfType<IAuthorizeData>().ToArray();
            var policy = await AuthorizationPolicy.CombineAsync(policies, authorize, metadata.OfType<AuthorizationPolicy>());
            if (policy == null) return;

            // Document access failures and expose policy names even for custom authentication handlers.
            operation.Responses ??= new();
            const string challenge = "Authentication challenge";
            if (!operation.Responses.TryGetValue("401", out var unauthorized)) {
                operation.Responses.Add("401", new OpenApiResponse { Description = challenge });
            } else if (unauthorized is OpenApiResponse response) {
                response.Description = string.IsNullOrWhiteSpace(response.Description) ? challenge : $"{response.Description}\n\n{challenge}";
            } else {
                // OpenAPI 3.0 response references have no local description field.
                operation.Description = $"{operation.Description}\n\n401 {challenge}".TrimStart();
            }
            operation.Responses.TryAdd("403", new OpenApiResponse { Description = "Access forbidden by the authorization policy" });
            var names = authorize.Select(data => data.Policy).OfType<string>().Distinct().ToArray();
            if (names.Length != 0) operation.Description = $"{operation.Description}\n\nAuthorization policies: {string.Join(", ", names)}.".TrimStart();

            // ASP.NET Core accepts any successful scheme in the policy. Without a list it uses the host default.
            var authentication = services.GetService<IAuthenticationSchemeProvider>();
            if (authentication == null || context.Document == null) return;
            var schemes = policy.AuthenticationSchemes.Count != 0
                ? await Task.WhenAll(policy.AuthenticationSchemes.Select(authentication.GetSchemeAsync))
                : [await authentication.GetDefaultAuthenticateSchemeAsync()];
            foreach (var scheme in schemes.OfType<AuthenticationScheme>()) {
                var definitions = DescribeScheme(services, scheme);
                if (definitions.Length == 0) {
                    operation.Description = $"{operation.Description}\n\nAuthentication scheme: {scheme.Name}.".TrimStart();
                    continue;
                }
                var document = context.Document;
                document.Components ??= new();
                document.Components.SecuritySchemes ??= new Dictionary<string, IOpenApiSecurityScheme>(StringComparer.Ordinal);
                var requirement = new OpenApiSecurityRequirement();
                foreach (var (name, definition) in definitions) {
                    document.Components.SecuritySchemes.TryAdd(name, definition);
                    requirement.Add(new OpenApiSecuritySchemeReference(name, document), []);
                }
                (operation.Security ??= []).Add(requirement);
            }
        }

        // methods private
        private static (string Name, OpenApiSecurityScheme Definition)[] DescribeScheme(IServiceProvider services, AuthenticationScheme scheme) {
            // Use the effective header and cookie names. HTTP message signatures require all three headers together.
            var type = scheme.HandlerType;
            var name = scheme.Name;
            if (type == typeof(ApiKeyHandler)) {
                var options = services.GetRequiredService<IOptionsMonitor<ApiKeyOptions>>().Get(name);
                return [(name, Header(options.HeaderName))];
            }
            if (type == typeof(HttpBasicHandler)) return [(name, new OpenApiSecurityScheme { Type = SecuritySchemeType.Http, Scheme = "basic" })];
            if (typeof(JwtBearerHandler).IsAssignableFrom(type)) {
                return [(name, new OpenApiSecurityScheme { Type = SecuritySchemeType.Http, Scheme = "bearer", BearerFormat = "JWT" })];
            }
            if (typeof(CookieAuthenticationHandler).IsAssignableFrom(type)) {
                var options = services.GetRequiredService<IOptionsMonitor<CookieAuthenticationOptions>>().Get(name);
                return [(name, new OpenApiSecurityScheme { Type = SecuritySchemeType.ApiKey, In = ParameterLocation.Cookie, Name = options.Cookie.Name })];
            }
            if (type == typeof(HttpSignatureHandler)) {
                return new[] { "Signature-Input", "Signature", "Content-Digest" }.Select(header => ($"{name}.{header}", Header(header))).ToArray();
            }
            return [];
        }
        private static OpenApiSecurityScheme Header(string name) {
            // Describe an API-key security scheme that reads its credential from the specified header.
            return new() { Type = SecuritySchemeType.ApiKey, In = ParameterLocation.Header, Name = name };
        }
    }
}
