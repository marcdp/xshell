using System.Text.Json;
using DProjects.XShell.Configuration;
using DProjects.XShell.Services.Auth.Passwords;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Services.Auth.IdentityStore {

    // Activates the configured local identity store and validates its registration at startup.
    internal static class IdentityStoreRegistration {

        // methods
        internal static void Add(IServiceCollection services, ServerConfiguration.IdentityStoreOptions store) {
            // Activate the configured registrar before registering schemes that depend on the store.
            const string field = "auth.identityStore";
            if (string.IsNullOrWhiteSpace(store.Handler)) throw new ServerConfigurationException($"{field}.handler: Expected a class reference.");
            if (store.Options.ValueKind != JsonValueKind.Object) throw new ServerConfigurationException($"{field}.options: Expected an object.");
            var registrar = ConfiguredType.CreateRegistrar<IIdentityStoreRegistrar>(store.Handler, field, "identity store");
            try {
                registrar.Register(services, new RegistrarOptions(store.Options, $"{field}.options", includePropertyPath: false));
            } catch (Exception exception) when (exception is not (ServerConfigurationException or OperationCanceledException)) {
                throw new ServerConfigurationException($"{field}.options: Could not register the identity store. Check the handler and its options.");
            }
            // Make the shared validator available to password consumers independently of HTTP Basic.
            PasswordValidator.Add(services);
            services.AddSingleton(new StartupValidation(provider => Validate(provider, field)));
        }
        internal static void Validate(IServiceProvider services, string field) {
            // Check the issuer on the registered runtime service, including custom implementations.
            var store = StartupValidation.RequireService<IIdentityStore>(services, field);
            try {
                if (IdentityRecord.IsIssuer(store.Issuer)) return;
            } catch (Exception exception) when (exception is not OperationCanceledException) {
                throw new ServerConfigurationException($"{field}: Could not read the identity store issuer.");
            }
            throw new ServerConfigurationException($"{field}: Expected a valid identity store issuer.");
        }
    }
}
