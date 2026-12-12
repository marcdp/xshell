using System.Collections.Frozen;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Services.Auth.Passwords;

namespace DProjects.XShell.Services.Auth.IdentityStore {

    public sealed class JsonIdentityStore : IIdentityStore, ICredentialSource<ApiKeyCredential>, IPasswordCredentialSource {

        private readonly FrozenDictionary<string, IdentityRecord> mIdentities;
        private readonly FrozenDictionary<string, FrozenDictionary<string, ApiKeyCredential>> mApiKeys;
        private readonly FrozenDictionary<string, PasswordCredential> mPasswords;

        internal JsonIdentityStore(string issuer, FrozenDictionary<string, IdentityRecord> identities,
            FrozenDictionary<string, FrozenDictionary<string, ApiKeyCredential>> apiKeys, FrozenDictionary<string, PasswordCredential> passwords) {
            Issuer = issuer;
            mIdentities = identities;
            mApiKeys = apiKeys;
            mPasswords = passwords;
        }

        public string Issuer { get; }

        public ValueTask<IdentityRecord?> FindAsync(string subject, CancellationToken cancellationToken = default) {
            cancellationToken.ThrowIfCancellationRequested();
            return ValueTask.FromResult(mIdentities.GetValueOrDefault(subject));
        }

        ValueTask<PasswordCredential?> IPasswordCredentialSource.FindAsync(string subject, CancellationToken cancellationToken) {
            cancellationToken.ThrowIfCancellationRequested();
            return ValueTask.FromResult(mPasswords.GetValueOrDefault(subject));
        }

        ValueTask<IReadOnlyDictionary<string, ApiKeyCredential>> ICredentialSource<ApiKeyCredential>.GetAsync(string scheme, CancellationToken cancellationToken) {
            cancellationToken.ThrowIfCancellationRequested();
            return ValueTask.FromResult<IReadOnlyDictionary<string, ApiKeyCredential>>(mApiKeys.GetValueOrDefault(scheme) ?? FrozenDictionary<string, ApiKeyCredential>.Empty);
        }
    }
}
