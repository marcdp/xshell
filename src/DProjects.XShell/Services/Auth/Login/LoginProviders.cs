using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Services.Auth.Login {

    // Exposes the configured providers' display metadata and resolves instances from the current DI scope.
    public sealed class LoginProviders {

        // fields
        private readonly IServiceProvider mServices;

        // ctor
        internal LoginProviders(IServiceProvider services, IReadOnlyList<LoginProviderMetadata> providers) {
            mServices = services;
            Providers = providers;
        }

        // props
        public IReadOnlyList<LoginProviderMetadata> Providers { get; }

        // methods
        public ILoginProvider? Get(string id) {
            // Resolve configured IDs only, including when the host registers other keyed services.
            return Providers.Any(provider => provider.Id == id) ? mServices.GetRequiredKeyedService<ILoginProvider>(id) : null;
        }
    }

    // Describes a configured Login Provider for discovery.
    public sealed record LoginProviderMetadata(string Id, string Label, string Description);
}
