namespace DProjects.XShell.Services.Auth.IdentityStore {

    // Reads local identities in the trust scope of one issuer.
    public interface IIdentityStore {
        string Issuer { get; }

        ValueTask<IdentityRecord?> FindAsync(string subject, CancellationToken cancellationToken = default);
    }
}
