using DProjects.XShell.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Services.Auth {

    internal sealed record StartupValidation(Action<IServiceProvider> Validate) {

        // methods
        internal static void Run(IServiceProvider services) {
            // Validate in registration order using a shared scope that can dispose asynchronous services.
            var validations = services.GetServices<StartupValidation>();
            if (validations.Any()) {
                var scope = services.CreateAsyncScope();
                try {
                    foreach (var validation in validations) validation.Validate(scope.ServiceProvider);
                } finally {
                    scope.DisposeAsync().AsTask().GetAwaiter().GetResult();
                }
            }
        }
        internal static T RequireService<T>(IServiceProvider services, string field, object? key = null) where T : class {
            // Validate custom DI registrations without surfacing private details from service factories.
            try {
                return key == null ? services.GetRequiredService<T>() : services.GetRequiredKeyedService<T>(key);
            } catch (Exception exception) when (exception is not OperationCanceledException) {
                throw new ServerConfigurationException($"{field}: A required {typeof(T).Name.Split('`')[0]} service is missing or could not be initialized.");
            }
        }
    }
}
