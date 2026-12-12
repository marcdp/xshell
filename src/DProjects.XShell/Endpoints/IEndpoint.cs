using Microsoft.AspNetCore.Routing;

namespace DProjects.XShell.Endpoints {

    public interface IEndpoint {
        void Map(IEndpointRouteBuilder endpoints);
    }
}
