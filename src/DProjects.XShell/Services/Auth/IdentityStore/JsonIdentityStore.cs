using System.Collections.Frozen;
using DProjects.XShell.Services.Auth.Authentication;

namespace DProjects.XShell.Services.Auth.IdentityStore {

    public sealed class JsonIdentityStore : IIdentityStore, ICredentialSource<ApiKeyCredential> {

        private readonly FrozenDictionary<string, IdentityRecord> mIdentities;
        private readonly FrozenDictionary<string, FrozenDictionary<string, ApiKeyCredential>> mApiKeys;

        internal JsonIdentityStore(string issuer, FrozenDictionary<string, IdentityRecord> identities,
            FrozenDictionary<string, FrozenDictionary<string, ApiKeyCredential>> apiKeys) {
            Issuer = issuer;
            mIdentities = identities;
            mApiKeys = apiKeys;
        }

        public string Issuer { get; }

        public ValueTask<IdentityRecord?> FindAsync(string subject, CancellationToken cancellationToken = default) {
            cancellationToken.ThrowIfCancellationRequested();
            return ValueTask.FromResult(mIdentities.GetValueOrDefault(subject));
        }

        ValueTask<IReadOnlyDictionary<string, ApiKeyCredential>> ICredentialSource<ApiKeyCredential>.GetAsync(string scheme, CancellationToken cancellationToken) {
            cancellationToken.ThrowIfCancellationRequested();
            return ValueTask.FromResult<IReadOnlyDictionary<string, ApiKeyCredential>>(mApiKeys.GetValueOrDefault(scheme) ?? FrozenDictionary<string, ApiKeyCredential>.Empty);
        }
    }
}
