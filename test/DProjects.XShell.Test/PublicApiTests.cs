using DProjects.XShell.Configuration;
using DProjects.XShell.Services;
using DProjects.XShell.Services.Auth.Authentication;
using DProjects.XShell.Services.Auth.IdentityStore;
using DProjects.XShell.Services.Compilation;
using DProjects.XShell.Services.Modules;
using DProjects.XShell.Services.XTemplate;

namespace DProjects.XShell.Test {

    public sealed class PublicApiTests {

        // methods
        [Fact]
        public void ExportedTypes_PreserveHostAndXTemplateApisWithoutImplementationTypes() {
            var exportedTypes = typeof(XShellExtensions).Assembly.GetExportedTypes();

            // keep host and documented renderer extension points available to applications
            Assert.Contains(typeof(DProjects.XShell.Middlewares.DevelopmentMiddleware.Options), exportedTypes);
            Assert.Contains(typeof(DProjects.XShell.Middlewares.StaticFilesMiddleware.Options), exportedTypes);
            Assert.Contains(typeof(XShellExtensions), exportedTypes);
            Assert.Contains(typeof(DProjects.XShell.Middlewares.XShellWebMiddleware.Options), exportedTypes);
            Assert.Contains(typeof(DProjects.XShell.Middlewares.TempMiddleware.Options), exportedTypes);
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

            // Keep the configuration model and both nested types public and sealed.
            foreach (var type in new[] { typeof(ServerConfiguration), typeof(ServerConfiguration.ServerOptions), typeof(ServerConfiguration.Middleware),
                typeof(RegistrarOptions) }) {
                Assert.Contains(type, exportedTypes);
                Assert.True(type.IsSealed);
            }

            // keep hosting and compiler implementation details out of the exported surface
            foreach (var type in new[] {
                typeof(BootstrapFilesBuilder), typeof(PhysicalPaths), typeof(RequestPaths), typeof(ClientConfiguration),
                typeof(MiddlewareRegistration), typeof(ConfiguredType), typeof(IdentityStoreRegistration), typeof(FilesIndexer), typeof(ModuleFileCompiler),
                typeof(ModuleFileCompilerContext), typeof(ModuleFileCompilerJs), typeof(ModuleFileCompilerCss),
                typeof(ModuleFileCompilerHtml), typeof(ModuleFileCompilerHtmlSfc)
            }) {
                Assert.DoesNotContain(type, exportedTypes);
            }
        }
    }
}
