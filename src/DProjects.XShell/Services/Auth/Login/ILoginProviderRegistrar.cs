using DProjects.XShell.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Services.Auth.Login {

    // Registers an ILoginProvider as a keyed service under its configured ID.
    public interface ILoginProviderRegistrar {
        void Register(IServiceCollection services, string id, RegistrarOptions options);
    }
}
