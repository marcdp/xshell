using System.Globalization;
using System.Reflection;
using DProjects.XShell.Configuration;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.OpenApi;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.OpenApi;

namespace DProjects.XShell.Endpoints {

    // Registers and serves an OpenAPI document scoped to one configured endpoint declaration.
    internal sealed class EndpointOpenApi(int index, string mount, Type handler) {

        // inner classes
        private sealed record DocumentRoute(int Index);

        // fields
        private const OpenApiSpecVersion Version = OpenApiSpecVersion.OpenApi3_0;
        private const string DocumentPath = "/openapi.json";
        private readonly string mName = $"xshell-service-{index.ToString(CultureInfo.InvariantCulture)}";
        private readonly OpenApiMetadataAttribute mMetadata = handler.GetCustomAttribute<OpenApiMetadataAttribute>() ?? new(handler.Name, "1.0.0");

        // methods
        internal void Add(IServiceCollection services) {
            // Select operations by declaration identity before generating schemas or security definitions.
            services.AddOpenApi(mName, options => {
                options.OpenApiVersion = Version;
                options.ShouldInclude = description => description.ActionDescriptor.EndpointMetadata.Contains(this);
                options.AddOperationTransformer<OpenApiAuthorization>();
                options.AddDocumentTransformer((document, _, _) => {
                    // Describe the API independently of its deployment and rebase its operation paths to the service mount.
                    document.Info.Title = mMetadata.Title;
                    document.Info.Description = mMetadata.Description;
                    document.Info.Version = mMetadata.ApiVersion;
                    var paths = new OpenApiPaths();
                    foreach (var (path, operations) in document.Paths) {
                        var relative = path[mount.Length..];
                        paths.Add(relative.Length == 0 ? "/" : relative, operations);
                    }
                    document.Paths = paths;
                    return Task.CompletedTask;
                });
            });
        }
        internal void Map(RouteGroupBuilder group) {
            // Reserve the literal document route ahead of parameter routes and keep it out of API Explorer.
            group.Map(DocumentPath, (Delegate)WriteAsync).WithOrder(int.MinValue).WithMetadata(new DocumentRoute(index)).ExcludeFromDescription();
        }
        internal static bool IsDocument(HttpContext context) {
            // Recognize requests routed to this service's OpenAPI document.
            return context.GetEndpoint()?.Metadata.GetMetadata<DocumentRoute>() != null;
        }
        internal static void ValidateRoutes(IEndpointRouteBuilder builder) {
            // Check the completed route table, including routes mapped by the embedding host.
            var routes = builder.DataSources.SelectMany(source => source.Endpoints).OfType<RouteEndpoint>()
                .Where(route => route.RoutePattern.Parameters.Count == 0)
                .ToLookup(route => route.RoutePattern.RawText?.Trim('/'), StringComparer.OrdinalIgnoreCase);
            foreach (var matches in routes) {
                if (matches.Count() < 2) continue;
                var document = matches.Select(route => route.Metadata.GetMetadata<DocumentRoute>()).OfType<DocumentRoute>().FirstOrDefault();
                if (document == null) continue;
                throw new ServerConfigurationException($"endpoints[{document.Index}].openApi: The reserved document route '/{matches.Key}' conflicts with another route.");
            }
        }

        // methods private
        private async Task<IResult> WriteAsync(HttpContext context) {
            // Reserve the document path for every method while serving the document through GET only.
            if (!HttpMethods.IsGet(context.Request.Method)) {
                context.Response.Headers.Allow = HttpMethods.Get;
                return TypedResults.StatusCode(StatusCodes.Status405MethodNotAllowed);
            }

            // Resolve the fixed document for this route and publish an origin-relative URL with the current path base.
            var provider = context.RequestServices.GetRequiredKeyedService<IOpenApiDocumentProvider>(mName);
            var document = await provider.GetOpenApiDocumentAsync(context.RequestAborted);
            var baseUrl = context.Request.PathBase.Add(new PathString(mount)).ToUriComponent();
            document.Servers = [new OpenApiServer { Url = baseUrl.Length == 0 ? "/" : baseUrl }];
            using var output = new StringWriter(CultureInfo.InvariantCulture);
            await document.SerializeAsync(new OpenApiJsonWriter(output), Version, context.RequestAborted);
            return TypedResults.Text(output.ToString(), "application/json");
        }
    }
}
