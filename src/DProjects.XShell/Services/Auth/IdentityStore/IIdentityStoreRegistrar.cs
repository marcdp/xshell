using System.Text.Json;
using DProjects.XShell.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace DProjects.XShell.Services.Auth.IdentityStore {

    /// <summary>Registers a local identity store and its supported credential sources during startup.</summary>
    public interface IIdentityStoreRegistrar {
        void Register(IServiceCollection services, IdentityStoreRegistrarOptions options);
    }

    public sealed class IdentityStoreRegistrarOptions {

        private readonly JsonElement mOptions;
        internal const string Path = "auth.identityStore.options";

        internal IdentityStoreRegistrarOptions(JsonElement options) {
            mOptions = options;
        }

        /// <summary>Binds private options using the server configuration's validation and environment reference rules.</summary>
        public T Bind<T>() where T : class => (T)ServerConfigurationLoader.Deserialize(mOptions, typeof(T), Path, includePropertyPath: false);
    }
}
