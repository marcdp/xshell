using System.Text.Json;
using DProjects.XShell.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Services.Auth.Login {

    // Registers configured Login Providers and validates their dependencies before listening.
    internal static class LoginProviderRegistration {

        // methods
        internal static void Add(IServiceCollection services, Dictionary<string, ServerConfiguration.LoginProvider> declarations) {
            // Validate declarations and prepare a metadata snapshot independent of the runtime instances.
            const string section = "auth.loginProviders";
            if (declarations == null) throw new ServerConfigurationException($"{section}: Expected an object.");
            var providers = new List<LoginProviderMetadata>(declarations.Count);
            foreach (var (id, declaration) in declarations) {
                if (!AuthRegistration.IsName(id)) throw new ServerConfigurationException($"{section}: Expected a valid Login Provider ID.");
                var field = $"{section}.{id}";
                if (declaration == null) throw new ServerConfigurationException($"{field}: Expected a Login Provider object.");
                if (string.IsNullOrWhiteSpace(declaration.Label)) throw new ServerConfigurationException($"{field}.label: Expected a nonempty string.");
                if (string.IsNullOrWhiteSpace(declaration.Description)) throw new ServerConfigurationException($"{field}.description: Expected a nonempty string.");
                if (string.IsNullOrWhiteSpace(declaration.Handler)) throw new ServerConfigurationException($"{field}.handler: Expected a class reference.");
                if (declaration.Options.ValueKind != JsonValueKind.Object) throw new ServerConfigurationException($"{field}.options: Expected an object.");

                // Use the shared registrar binder and keep private option keys and values out of diagnostics.
                var registrar = ConfiguredType.CreateRegistrar<ILoginProviderRegistrar>(declaration.Handler, field, "Login Provider");
                try {
                    registrar.Register(services, id, new RegistrarOptions(declaration.Options, $"{field}.options", includePropertyPath: false));
                } catch (Exception exception) when (exception is not (ServerConfigurationException or OperationCanceledException)) {
                    throw new ServerConfigurationException($"{field}.options: Could not register the Login Provider. Check the handler and its options.");
                }
                if (!services.Any(service => service.ServiceType == typeof(ILoginProvider) && Equals(service.ServiceKey, id))) {
                    throw new ServerConfigurationException($"{field}.handler: Registrar did not register a keyed ILoginProvider under the configured ID.");
                }

                // Check activation with the final DI registrations in the existing startup validation scope.
                services.AddSingleton(new StartupValidation(provider => StartupValidation.RequireService<ILoginProvider>(provider, $"{field}.handler", id)));
                providers.Add(new LoginProviderMetadata(id, declaration.Label, declaration.Description));
            }
            var metadata = providers.AsReadOnly();
            services.AddScoped(provider => new LoginProviders(provider, metadata));
        }
    }
}
