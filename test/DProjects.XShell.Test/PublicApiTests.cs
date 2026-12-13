using System.Reflection;
using System.Text.RegularExpressions;
using DProjects.XShell.Configuration;
using DProjects.XShell.Endpoints;
using DProjects.XShell.Services;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Services.Auth.Authorization;
using DProjects.XShell.Services.Auth.IdentityStore;
using DProjects.XShell.Services.Compilation;
using DProjects.XShell.Services.Modules;
using DProjects.XShell.Services.XTemplate;

namespace DProjects.XShell.Test {

    // Checks that the assembly exports the intended host and template API surface.
    public sealed class PublicApiTests {

        // methods
        [Fact]
        public void ExportedTypes_PreserveHostAndXTemplateApisWithoutImplementationTypes() {
            // Verify that exported types preserve host and X Template apis without implementation types.
            var exportedTypes = typeof(XShellExtensions).Assembly.GetExportedTypes();

            // keep host and documented renderer extension points available to applications
            Assert.Contains(typeof(DProjects.XShell.Middlewares.DevRepositoryMiddleware.Options), exportedTypes);
            Assert.Contains(typeof(DProjects.XShell.Middlewares.StaticFilesMiddleware.Options), exportedTypes);
            Assert.Contains(typeof(XShellExtensions), exportedTypes);
            Assert.Contains(typeof(DProjects.XShell.Middlewares.AppMiddleware.Options), exportedTypes);
            Assert.Contains(typeof(TempEndpoint.Options), exportedTypes);
            Assert.Contains(typeof(MeEndpoint.Options), exportedTypes);
            Assert.Contains(typeof(IEndpoint), exportedTypes);
            Assert.Contains(typeof(Commands.Server), exportedTypes);
            Assert.Contains(typeof(Commands.Pack), exportedTypes);
            Assert.Contains(typeof(Assembly), exportedTypes);
            Assert.Contains(typeof(XTemplateRenderer), exportedTypes);
            Assert.Contains(typeof(XTemplateRendererOptions), exportedTypes);
            Assert.Contains(typeof(IXTemplateObjectAdapter), exportedTypes);
            Assert.Contains(typeof(XTemplateReflectionObjectAdapter), exportedTypes);
            Assert.Contains(typeof(IAuthenticationRegistrar), exportedTypes);
            Assert.Contains(typeof(IIdentityStoreRegistrar), exportedTypes);
            Assert.Contains(typeof(JsonIdentityStoreRegistrar), exportedTypes);

            // Keep the host configuration declarations public and sealed.
            foreach (var type in new[] { typeof(ServerConfiguration), typeof(ServerConfiguration.ServerOptions), typeof(ServerConfiguration.Middleware),
                typeof(ServerConfiguration.Endpoint), typeof(RegistrarOptions) }) {
                Assert.Contains(type, exportedTypes);
                Assert.True(type.IsSealed);
            }

            // keep hosting and compiler implementation details out of the exported surface
            foreach (var type in new[] {
                typeof(BootstrapFilesBuilder), typeof(PhysicalPaths), typeof(RequestPaths), typeof(XShellConfigurationContributions),
                typeof(MiddlewareRegistration), typeof(EndpointRegistration), typeof(ConfiguredType), typeof(IdentityStoreRegistration), typeof(FilesIndexer), typeof(ModuleFileCompiler),
                typeof(ModuleFileCompilerContext), typeof(ModuleFileCompilerJs), typeof(ModuleFileCompilerCss),
                typeof(ModuleFileCompilerHtml), typeof(ModuleFileCompilerHtmlSfc)
            }) {
                Assert.DoesNotContain(type, exportedTypes);
            }
        }
        [Fact]
        public void GenericAuthorizationInfrastructureDoesNotReferenceConcreteEndpoints() {
            // Check both hosting sources for references to the assembly's concrete endpoint types.
            var assembly = typeof(XShellExtensions).Assembly;
            var project = assembly.GetCustomAttributes<AssemblyMetadataAttribute>().Single(item => item.Key == "ProjectDirectory").Value!;
            var registration = File.ReadAllText(Path.Combine(project, "Endpoints", nameof(EndpointRegistration) + ".cs"));
            var mountAuthorization = File.ReadAllText(Path.Combine(project, "Services", "Auth", "Authorization", nameof(MountAuthorization) + ".cs"));
            foreach (var endpoint in assembly.GetTypes().Where(type => type.IsClass && !type.IsAbstract && typeof(IEndpoint).IsAssignableFrom(type))) {
                var name = $@"\b{Regex.Escape(endpoint.Name)}\b";
                Assert.DoesNotMatch(name, registration);
                Assert.DoesNotMatch(name, mountAuthorization);
            }
            Assert.DoesNotMatch($@"\b{nameof(EndpointRegistration)}\b", mountAuthorization);
        }
    }
}
