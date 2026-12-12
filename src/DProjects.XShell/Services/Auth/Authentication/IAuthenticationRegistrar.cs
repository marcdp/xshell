using DProjects.XShell.Configuration;
using Microsoft.AspNetCore.Authentication;

namespace DProjects.XShell.Services.Auth.Authentication {

    /// <summary>Registers a named ASP.NET Core authentication scheme during server startup.</summary>
    public interface IAuthenticationRegistrar {
        void Register(AuthenticationBuilder builder, string scheme, RegistrarOptions options);
    }
}
