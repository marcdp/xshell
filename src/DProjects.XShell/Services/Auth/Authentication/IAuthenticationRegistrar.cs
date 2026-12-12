using System.Text.Json;
using DProjects.XShell.Configuration;
using Microsoft.AspNetCore.Authentication;

namespace DProjects.XShell.Services.Auth.Authentication {

    /// <summary>Registers a named ASP.NET Core authentication scheme during server startup.</summary>
    public interface IAuthenticationRegistrar {
        void Register(AuthenticationBuilder builder, string scheme, AuthenticationRegistrarOptions options);
    }

    public sealed class AuthenticationRegistrarOptions {

        private readonly JsonElement mOptions;
        internal string Path { get; }

        internal AuthenticationRegistrarOptions(JsonElement options, string path) {
            mOptions = options;
            Path = path;
        }

        /// <summary>Binds private options using the server configuration's validation and environment reference rules.</summary>
        public T Bind<T>() where T : class {
            return (T)ServerConfigurationLoader.Deserialize(mOptions, typeof(T), Path);
        }
    }
}
