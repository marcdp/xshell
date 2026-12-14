using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Login;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Services.Auth.Tokens {

    // Issues and renews opaque server credentials independently of the transport.
    public interface ITokenIssuer {

        /// <summary>Issues a complete credential set from an authoritative successful authentication result.</summary>
        ValueTask<TokenResult> IssueAsync(LoginResult result, CancellationToken cancellationToken = default);

        /// <summary>Renews the complete credential set, returning null for an invalid, expired or ineligible refresh credential.</summary>
        /// <remarks>Operational failures propagate to the caller. Both operations support caller cancellation.</remarks>
        ValueTask<TokenResult?> RefreshAsync(string refreshToken, CancellationToken cancellationToken = default);
    }

    // Binds private issuer settings and registers a single unkeyed issuer with native DI.
    public interface ITokenIssuerRegistrar {
        void Register(IServiceCollection services, RegistrarOptions options);
    }
}
