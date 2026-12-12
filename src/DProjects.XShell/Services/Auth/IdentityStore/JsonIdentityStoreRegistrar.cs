using System.Collections.Frozen;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Authentication;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace DProjects.XShell.Services.Auth.IdentityStore {

    public sealed class JsonIdentityStoreRegistrar : IIdentityStoreRegistrar {

        // options
        private sealed class Options {
            public required string Issuer { get; init; }
            public required Dictionary<string, IdentityDefinition> Identities { get; init; }
        }

        private sealed class IdentityDefinition {
            public required bool Enabled { get; init; }
            public CredentialClaim[] Claims { get; init; } = [];
            public CredentialDefinitions Credentials { get; init; } = new();
        }

        private sealed class CredentialDefinitions {
            public ApiKeyDefinition[] ApiKeys { get; init; } = [];
        }

        private sealed class ApiKeyDefinition {
            public required string Id { get; init; }
            public required string Scheme { get; init; }
            public required string SecretHash { get; init; }
        }

        // methods
        public void Register(IServiceCollection services, RegistrarOptions options) {
            // Validate and group private enrollments, keeping claim metadata separate from credential verifiers.
            var field = options.Path;
            var config = options.Bind<Options>();
            if (!IdentityRecord.IsIssuer(config.Issuer)) throw new ServerConfigurationException($"{field}.issuer: Expected a valid issuer.");
            var identities = new Dictionary<string, IdentityRecord>(StringComparer.Ordinal);
            var apiKeys = new Dictionary<string, Dictionary<string, ApiKeyCredential>>(StringComparer.Ordinal);
            var verifiers = new HashSet<string>(StringComparer.Ordinal);
            var apiKeysField = $"{field}.identities.credentials.apiKeys";
            foreach (var (subject, definition) in config.Identities) {
                if (definition == null) throw new ServerConfigurationException($"{field}.identities: Expected identity objects.");
                try {
                    var claims = definition.Claims.Select(claim => claim == null ? null! : new IdentityClaim(claim.Type, claim.Value)).ToArray();
                    identities.Add(subject, new IdentityRecord(subject, definition.Enabled, claims));
                } catch (ArgumentException) {
                    throw new ServerConfigurationException($"{field}.identities: Expected valid subjects and claims without reserved identity metadata.");
                }
                foreach (var key in definition.Credentials.ApiKeys) AddApiKey(key, subject, apiKeys, verifiers, apiKeysField);
            }

            // Register the same immutable data under separate identity and credential retrieval interfaces.
            var store = new JsonIdentityStore(config.Issuer, identities.ToFrozenDictionary(StringComparer.Ordinal),
                apiKeys.ToFrozenDictionary(pair => pair.Key, pair => pair.Value.ToFrozenDictionary(StringComparer.Ordinal), StringComparer.Ordinal));
            services.AddSingleton<IIdentityStore>(store);
            services.AddKeyedSingleton<ICredentialSource<ApiKeyCredential>>(ApiKeyAuthentication.IdentityStoreCredentialSource, store);
            if (apiKeys.Count != 0) {
                var schemes = apiKeys.Keys.ToArray();
                services.AddSingleton(new StartupValidation(provider => ValidateSchemes(provider, schemes, apiKeysField)));
            }
        }

        // methods (private)
        private static void AddApiKey(ApiKeyDefinition? key, string subject, Dictionary<string, Dictionary<string, ApiKeyCredential>> apiKeys,
            HashSet<string> verifiers, string field) {
            // Require unique verifiers across the store and bound the inventory independently in each scheme.
            if (key == null || !AuthRegistration.IsName(key.Id) || !AuthRegistration.IsName(key.Scheme) ||
                !ApiKeyCredential.TryDecodeVerifier(key.SecretHash, out var hash) || !verifiers.Add(key.SecretHash)) {
                throw new ServerConfigurationException($"{field}: Expected valid credential IDs and scheme names with distinct Base64 SHA-256 verifiers.");
            }
            if (!apiKeys.TryGetValue(key.Scheme, out var scheme)) apiKeys.Add(key.Scheme, scheme = new(StringComparer.Ordinal));
            if (scheme.Count >= ApiKeyAuthentication.CredentialLimit || !scheme.TryAdd(key.Id, new ApiKeyCredential(subject, hash))) {
                throw new ServerConfigurationException($"{field}: Expected distinct credential IDs and at most {ApiKeyAuthentication.CredentialLimit} credentials per scheme.");
            }
        }

        private static void ValidateSchemes(IServiceProvider services, string[] names, string field) {
            // Check the final handler and source selection before the host starts listening.
            var schemes = services.GetService<IAuthenticationSchemeProvider>();
            var options = services.GetService<IOptionsMonitor<ApiKeyOptions>>();
            foreach (var name in names) {
                if (schemes?.GetSchemeAsync(name).GetAwaiter().GetResult()?.HandlerType != typeof(ApiKeyHandler) ||
                    options?.Get(name).UseIdentityStore != true) {
                    throw new ServerConfigurationException($"{field}.scheme: Expected a registered API key scheme that selects the identity store.");
                }
            }
        }
    }
}
