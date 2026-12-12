namespace DProjects.XShell.Services.Auth.IdentityStore {

    /// <summary>Reads local identities in the trust scope of one issuer.</summary>
    public interface IIdentityStore {
        string Issuer { get; }

        ValueTask<IdentityRecord?> FindAsync(string subject, CancellationToken cancellationToken = default);
    }
}
