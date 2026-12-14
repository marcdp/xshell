using System.Text.Json;
using DProjects.XShell.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Services.Auth.Tokens {

    // Activates the configured Token Issuer registrar and verifies its native DI registration.
    internal static class TokenIssuerRegistration {

        // fields
        private const string Field = "auth.login.tokenIssuer";
        private const string HandlerField = Field + ".handler";

        // methods
        internal static void Add(IServiceCollection services, ServerConfiguration.TokenIssuerOptions issuer) {
            // Validate and activate the registrar with an options path that hides private keys and values.
            if (string.IsNullOrWhiteSpace(issuer.Handler)) throw new ServerConfigurationException($"{HandlerField}: Expected a class reference.");
            if (issuer.Options.ValueKind != JsonValueKind.Object) throw new ServerConfigurationException($"{Field}.options: Expected an object.");
            if (services.Any(service => service.ServiceType == typeof(ITokenIssuer))) {
                throw new ServerConfigurationException($"{HandlerField}: An ITokenIssuer is already registered.");
            }
            var registrar = ConfiguredType.CreateRegistrar<ITokenIssuerRegistrar>(issuer.Handler, Field, "Token Issuer");
            try {
                registrar.Register(services, new RegistrarOptions(issuer.Options, $"{Field}.options", includePropertyPath: false));
            } catch (Exception exception) when (exception is not (ServerConfigurationException or OperationCanceledException)) {
                throw new ServerConfigurationException($"{Field}.options: Could not register the Token Issuer. Check the handler and its options.");
            }

            // Check the final descriptor set before activating the configured issuer in the startup scope.
            var configured = GetRegistration(services);
            services.AddSingleton(new StartupValidation(provider => {
                if (!ReferenceEquals(GetRegistration(services), configured)) {
                    throw new ServerConfigurationException($"{HandlerField}: The configured ITokenIssuer registration was replaced.");
                }
                StartupValidation.RequireService<ITokenIssuer>(provider, HandlerField);
            }));
        }

        // methods private
        private static ServiceDescriptor GetRegistration(IServiceCollection services) {
            // Reject missing, keyed, or competing registrations before any issuer can be activated.
            var registrations = services.Where(service => service.ServiceType == typeof(ITokenIssuer)).Take(2).ToArray();
            if (registrations.Length > 1) throw new ServerConfigurationException($"{HandlerField}: Multiple ITokenIssuer registrations are present.");
            if (registrations.Length == 0 || registrations[0].IsKeyedService) {
                throw new ServerConfigurationException($"{HandlerField}: Registrar must register a single unkeyed ITokenIssuer.");
            }
            return registrations[0];
        }
    }
}
