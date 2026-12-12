using DProjects.XShell.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Services.Auth.IdentityStore {

    /// <summary>Registers a local identity store and its supported credential sources during startup.</summary>
    public interface IIdentityStoreRegistrar {
        void Register(IServiceCollection services, RegistrarOptions options);
    }
}
