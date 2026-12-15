using System.Collections.Frozen;
using System.Diagnostics.CodeAnalysis;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Services.Auth.Passwords;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace DProjects.XShell.Services.Auth.IdentityStore {

    // Binds configured identities and exposes their supported credential sources to the host.
    public sealed class JsonIdentityStoreRegistrar : IIdentityStoreRegistrar {

        // inner classes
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
            public HttpSignatureDefinition[] HttpSignatures { get; init; } = [];
            [DisallowNull]
            public PasswordDefinition? Password { get; init; }
        }

        private sealed class PasswordDefinition {
            public required string Hash { get; init; }
        }

        private sealed class ApiKeyDefinition {
            public required string Id { get; init; }
            public required string Scheme { get; init; }
            public required string Hash { get; init; }
        }

        private sealed class HttpSignatureDefinition {
            public required string KeyId { get; init; }
            public required string Scheme { get; init; }
            public required string Algorithm { get; init; }
            [DisallowNull]
            public string? PublicKeyPem { get; init; }
            [DisallowNull]
            public string? SecretKey { get; init; }
        }

        // methods
        public void Register(IServiceCollection services, RegistrarOptions options) {
            // Validate and group private enrollments, keeping claim metadata separate from credential verifiers.
            var field = options.Path;
            var config = options.Bind<Options>();
            if (!IdentityRecord.IsIssuer(config.Issuer)) throw new ServerConfigurationException($"{field}.issuer: Expected a valid issuer.");
            var identities = new Dictionary<string, IdentityRecord>(StringComparer.Ordinal);
            var apiKeys = new Dictionary<string, Dictionary<string, ApiKeyCredential>>(StringComparer.Ordinal);
            var signatures = new Dictionary<string, Dictionary<string, HttpSignatureCredential>>(StringComparer.Ordinal);
            var passwords = new Dictionary<string, PasswordCredential>(StringComparer.Ordinal);
            var verifiers = new HashSet<string>(StringComparer.Ordinal);
            var signatureVerifiers = new HashSet<string>(StringComparer.Ordinal);
            var apiKeysField = $"{field}.identities.credentials.apiKeys";
            var signaturesField = $"{field}.identities.credentials.httpSignatures";
            foreach (var (subject, definition) in config.Identities) {
                if (definition == null) throw new ServerConfigurationException($"{field}.identities: Expected identity objects.");
                try {
                    var claims = definition.Claims.Select(claim => claim == null ? null! : new IdentityClaim(claim.Type, claim.Value)).ToArray();
                    identities.Add(subject, new IdentityRecord(subject, definition.Enabled, claims));
                } catch (ArgumentException) {
                    throw new ServerConfigurationException($"{field}.identities: Expected valid subjects and claims without reserved identity metadata.");
                }
                foreach (var key in definition.Credentials.ApiKeys) AddApiKey(key, subject, apiKeys, verifiers, apiKeysField);
                foreach (var key in definition.Credentials.HttpSignatures) AddSignatureKey(key, subject, signatures, signatureVerifiers, signaturesField);
                if (definition.Credentials.Password is { } password) {
                    // Reject subjects that cannot be represented as password usernames and validate the verifier before publishing it.
                    var passwordField = $"{field}.identities.credentials.password";
                    if (!PasswordValidator.IsValidSubject(subject)) {
                        throw new ServerConfigurationException($"{passwordField}: Expected a subject of at most 256 characters without a colon.");
                    }
                    try {
                        passwords.Add(subject, new PasswordCredential(password.Hash));
                    } catch (ArgumentException) {
                        throw new ServerConfigurationException($"{passwordField}.hash: Expected a supported ASP.NET Core Identity V3 password hash.");
                    }
                }
            }

            // Register the same immutable data under separate identity and credential retrieval interfaces.
            var store = new JsonIdentityStore(config.Issuer, identities.ToFrozenDictionary(StringComparer.Ordinal),
                apiKeys.ToFrozenDictionary(pair => pair.Key, pair => pair.Value.ToFrozenDictionary(StringComparer.Ordinal), StringComparer.Ordinal),
                signatures.ToFrozenDictionary(pair => pair.Key, pair => pair.Value.ToFrozenDictionary(StringComparer.Ordinal), StringComparer.Ordinal),
                passwords.ToFrozenDictionary(StringComparer.Ordinal));
            services.AddSingleton<IIdentityStore>(store);
            services.AddKeyedSingleton<ICredentialSource<ApiKeyCredential>>(ApiKeyAuthentication.IdentityStoreCredentialSource, store);
            services.AddKeyedSingleton<ICredentialSource<HttpSignatureCredential>>(HttpSignatureAuthentication.IdentityStoreCredentialSource, store);
            services.AddSingleton<IPasswordCredentialSource>(store);
            ValidateSchemes<ApiKeyOptions>(services, apiKeys.Keys, apiKeysField, typeof(ApiKeyHandler), "API key", options => options.UseIdentityStore);
            ValidateSchemes<HttpSignatureOptions>(services, signatures.Keys, signaturesField, typeof(HttpSignatureHandler), "HTTP Message Signature",
                options => options.UseIdentityStore);
        }

        // methods private
        private static void AddApiKey(ApiKeyDefinition? key, string subject, Dictionary<string, Dictionary<string, ApiKeyCredential>> apiKeys,
            HashSet<string> verifiers, string field) {
            // Require unique verifiers across the store and bound the inventory independently in each scheme.
            if (key == null || !AuthRegistration.IsName(key.Id) || !AuthRegistration.IsName(key.Scheme) ||
                !ApiKeyCredential.TryDecodeVerifier(key.Hash, out var hash) || !verifiers.Add(key.Hash)) {
                throw new ServerConfigurationException($"{field}: Expected valid credential IDs and scheme names with distinct lowercase hexadecimal SHA-256 verifiers.");
            }
            if (!apiKeys.TryGetValue(key.Scheme, out var scheme)) apiKeys.Add(key.Scheme, scheme = new(StringComparer.Ordinal));
            if (scheme.Count >= ApiKeyAuthentication.CredentialLimit || !scheme.TryAdd(key.Id, new ApiKeyCredential(subject, hash))) {
                throw new ServerConfigurationException($"{field}: Expected distinct credential IDs and at most {ApiKeyAuthentication.CredentialLimit} credentials per scheme.");
            }
        }
        private static void AddSignatureKey(HttpSignatureDefinition? key, string subject, Dictionary<string, Dictionary<string, HttpSignatureCredential>> signatures,
            HashSet<string> verifiers, string field) {
            // Scope key IDs to one scheme and reject equivalent keys assigned to multiple enrollments.
            if (key == null || !HttpSignatureProfile.IsKeyId(key.KeyId) || !AuthRegistration.IsName(key.Scheme)) {
                throw new ServerConfigurationException($"{field}: Expected valid signing key IDs and scheme names.");
            }
            var credential = HttpSignatureCredential.Bind(key.Algorithm, key.PublicKeyPem, key.SecretKey, field, subject);
            if (!signatures.TryGetValue(key.Scheme, out var scheme)) signatures.Add(key.Scheme, scheme = new(StringComparer.Ordinal));
            if (!verifiers.Add(credential.Fingerprint) || !scheme.TryAdd(key.KeyId, credential)) {
                throw new ServerConfigurationException($"{field}: Expected distinct verification keys and distinct key IDs per scheme.");
            }
        }
        private static void ValidateSchemes<TOptions>(IServiceCollection services, ICollection<string> enrolled, string field, Type handler, string kind,
            Func<TOptions, bool> usesStore) where TOptions : AuthenticationSchemeOptions {
            // Check the final handler and source selection before the host starts listening.
            if (enrolled.Count == 0) return;
            var names = enrolled.ToArray();
            services.AddSingleton(new StartupValidation(provider => {
                var schemes = provider.GetService<IAuthenticationSchemeProvider>();
                var options = provider.GetService<IOptionsMonitor<TOptions>>();
                foreach (var name in names) {
                    if (schemes?.GetSchemeAsync(name).GetAwaiter().GetResult()?.HandlerType != handler || options == null || !usesStore(options.Get(name))) {
                        throw new ServerConfigurationException($"{field}.scheme: Expected a registered {kind} scheme that selects the identity store.");
                    }
                }
            }));
        }
    }
}
