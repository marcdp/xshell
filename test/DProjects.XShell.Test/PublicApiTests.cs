using DProjects.XShell.Configuration;
using DProjects.XShell.Services.XTemplate;

namespace DProjects.XShell.Test {

    public sealed class PublicApiTests {

        // methods
        [Fact]
        public void ExportedTypes_PreserveHostAndXTemplateApisWithoutImplementationTypes() {
            var assembly = typeof(XShellExtensions).Assembly;
            var exportedNames = assembly.GetExportedTypes().Select(GetRequiredFullName).ToHashSet(StringComparer.Ordinal);

            Assert.Null(assembly.GetType("DProjects.XShell.Services.BoostrapFilesBuilder"));

            // keep host and documented renderer extension points available to applications
            Assert.Contains(GetRequiredFullName(typeof(DProjects.XShell.Middlewares.DevelopmentMiddleware.Options)), exportedNames);
            Assert.Contains(GetRequiredFullName(typeof(DProjects.XShell.Middlewares.StaticFilesMiddleware.Options)), exportedNames);
            Assert.Contains(GetRequiredFullName(typeof(XShellExtensions)), exportedNames);
            Assert.Contains(GetRequiredFullName(typeof(DProjects.XShell.Middlewares.XShellWebMiddleware.Options)), exportedNames);
            Assert.Contains(GetRequiredFullName(typeof(DProjects.XShell.Middlewares.TempMiddleware.Options)), exportedNames);
            Assert.Contains(GetRequiredFullName(typeof(Commands.Server)), exportedNames);
            Assert.Contains(GetRequiredFullName(typeof(Commands.Pack)), exportedNames);
            Assert.Contains(GetRequiredFullName(typeof(Assembly)), exportedNames);
            Assert.Contains(GetRequiredFullName(typeof(XTemplateRenderer)), exportedNames);
            Assert.Contains(GetRequiredFullName(typeof(XTemplateRendererOptions)), exportedNames);
            Assert.Contains(GetRequiredFullName(typeof(IXTemplateObjectAdapter)), exportedNames);
            Assert.Contains(GetRequiredFullName(typeof(XTemplateReflectionObjectAdapter)), exportedNames);

            // Keep the configuration model and both nested types public and sealed.
            foreach (var type in new[] { typeof(ServerConfiguration), typeof(ServerConfiguration.ServerOptions), typeof(ServerConfiguration.Middleware) }) {
                Assert.Contains(GetRequiredFullName(type), exportedNames);
                Assert.True(type.IsSealed);
            }

            // keep hosting and compiler implementation details out of the exported surface
            foreach (var name in new[] {
                "DProjects.XShell.Services.BoostrapFilesBuilder",
                "DProjects.XShell.Services.BoostrapFilesBuilder",
                "DProjects.XShell.Services.Modules.FilesIndexer",
                "DProjects.XShell.Services.Compilation.ModuleFileCompiler",
                "DProjects.XShell.Services.Compilation.ModuleFileCompilerContext",
                "DProjects.XShell.Services.Compilation.ModuleFileCompilerJs",
                "DProjects.XShell.Services.Compilation.ModuleFileCompilerCss",
                "DProjects.XShell.Services.Compilation.ModuleFileCompilerHtml",
                "DProjects.XShell.Services.Compilation.ModuleFileCompilerHtmlSfc"
            }) {
                Assert.DoesNotContain(name, exportedNames);
            }
        }

        // methods (private)
        private static string GetRequiredFullName(Type type) {
            return type.FullName ?? throw new InvalidOperationException($"Type '{type}' does not have a full name.");
        }
    }
}
