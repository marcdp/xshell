using System.Collections.Frozen;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Services.Auth.Passwords;

namespace DProjects.XShell.Services.Auth.IdentityStore {

    // Provides local identity and credential lookups backed by validated JSON configuration.
    public sealed class JsonIdentityStore : IIdentityStore, ICredentialSource<ApiKeyCredential>, ICredentialSource<HttpSignatureCredential>, IPasswordCredentialSource {

        // fields
        private readonly FrozenDictionary<string, IdentityRecord> mIdentities;
        private readonly FrozenDictionary<string, FrozenDictionary<string, ApiKeyCredential>> mApiKeys;
        private readonly FrozenDictionary<string, FrozenDictionary<string, HttpSignatureCredential>> mSignatures;
        private readonly FrozenDictionary<string, PasswordCredential> mPasswords;

        // ctor
        internal JsonIdentityStore(string issuer, FrozenDictionary<string, IdentityRecord> identities,
            FrozenDictionary<string, FrozenDictionary<string, ApiKeyCredential>> apiKeys,
            FrozenDictionary<string, FrozenDictionary<string, HttpSignatureCredential>> signatures, FrozenDictionary<string, PasswordCredential> passwords) {
            Issuer = issuer;
            mIdentities = identities;
            mApiKeys = apiKeys;
            mSignatures = signatures;
            mPasswords = passwords;
        }

        // props
        public string Issuer { get; }

        // methods
        public ValueTask<IdentityRecord?> FindAsync(string subject, CancellationToken cancellationToken = default) {
            // Resolve the subject from the store while honoring request cancellation.
            cancellationToken.ThrowIfCancellationRequested();
            return ValueTask.FromResult(mIdentities.GetValueOrDefault(subject));
        }
        ValueTask<PasswordCredential?> IPasswordCredentialSource.FindAsync(string subject, CancellationToken cancellationToken) {
            // Resolve the subject from the store while honoring request cancellation.
            cancellationToken.ThrowIfCancellationRequested();
            return ValueTask.FromResult(mPasswords.GetValueOrDefault(subject));
        }
        ValueTask<IReadOnlyDictionary<string, ApiKeyCredential>> ICredentialSource<ApiKeyCredential>.GetAsync(string scheme, CancellationToken cancellationToken) {
            // Provide the credentials available for the requested authentication scheme.
            cancellationToken.ThrowIfCancellationRequested();
            return ValueTask.FromResult<IReadOnlyDictionary<string, ApiKeyCredential>>(mApiKeys.GetValueOrDefault(scheme) ?? FrozenDictionary<string, ApiKeyCredential>.Empty);
        }
        ValueTask<IReadOnlyDictionary<string, HttpSignatureCredential>> ICredentialSource<HttpSignatureCredential>.GetAsync(string scheme, CancellationToken cancellationToken) {
            // Provide the credentials available for the requested authentication scheme.
            cancellationToken.ThrowIfCancellationRequested();
            return ValueTask.FromResult<IReadOnlyDictionary<string, HttpSignatureCredential>>(mSignatures.GetValueOrDefault(scheme) ?? FrozenDictionary<string, HttpSignatureCredential>.Empty);
        }
    }
}
