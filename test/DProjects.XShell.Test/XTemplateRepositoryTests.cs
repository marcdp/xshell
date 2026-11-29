using System.Reflection;
using System.Text.RegularExpressions;
using DProjects.XShell.Services;
using DProjects.XShell.Services.XTemplate;

namespace DProjects.XShell.Test {

    public sealed class XTemplateRepositoryTests {

        // methods 
        [Fact]
        public async Task StaticResourceTemplatesCompile() {
            var resourceDirectory = GetResourceDirectory();
            var errors = new List<string>();

            foreach (var path in Directory.EnumerateFiles(resourceDirectory, "*.html", SearchOption.AllDirectories)) {
                // compile authored HTML modules through the same SFC path used by pack and development hosting
                var moduleDirectory = Path.Combine(resourceDirectory, Path.GetRelativePath(resourceDirectory, path).Split(Path.DirectorySeparatorChar)[0]);
                var descriptor = File.Exists(Path.Combine(moduleDirectory, "manifest.json")) ? Path.Combine(moduleDirectory, "manifest.json") :
                    Path.Combine(moduleDirectory, "manifest.jsonc");
                if (!File.Exists(descriptor)) continue;
                try {
                    _ = await new ModuleFileCompiler().CompileAsync(descriptor, path, TestContext.Current.CancellationToken);
                } catch (Exception exception) {
                    errors.Add($"{Path.GetRelativePath(resourceDirectory, path)}: {exception.Message}");
                }
            }

            Assert.True(errors.Count == 0, "Static XTemplate resource compilation failed:" + Environment.NewLine + string.Join(Environment.NewLine, errors));
        }

        [Fact]
        public void XObjectTemplateCompiles() {
            var source = File.ReadAllText(Path.Combine(GetResourceDirectory(), "x", "components", "x-object.js"));
            var compilerType = typeof(XTemplateCompiler).Assembly.GetType("DProjects.XShell.Services.XTemplate.XTemplateJavaScriptCompiler", throwOnError: true)!;
            var compiler = Activator.CreateInstance(compilerType, new XTemplateCompiler())!;
            var transform = compilerType.GetMethod("Transform", BindingFlags.Instance | BindingFlags.Public)!;

            var transformed = (string)transform.Invoke(compiler, [source, null])!;

            Assert.Contains("templateRenderer:", transformed, StringComparison.Ordinal);
            Assert.Contains("aria-expanded", transformed, StringComparison.Ordinal);
            Assert.Contains("_inspection", transformed, StringComparison.Ordinal);
        }

        [Theory]
        [InlineData("x-home", "components/x-home.js")]
        [InlineData("x-home", "pages/index.js")]
        [InlineData("x-demo", "pages/03-navigation/07-home.js")]
        public Task HomeLauncherTemplatesCompile(string module, string relativePath) {
            return RequireCompiledTemplate(module, relativePath);
        }

        [Theory]
        [InlineData("x", "pages/workspace.js")]
        [InlineData("x", "layouts/x-layout-embed.js")]
        [InlineData("x-filesystem", "pages/global/filesystems.js")]
        public Task WorkspaceTemplatesCompile(string module, string relativePath) {
            return RequireCompiledTemplate(module, relativePath);
        }

        [Fact]
        public async Task SecretsPageTemplatesCompile() {
            // Compile each Preferences Secrets Page through the module file pipeline.
            var directory = Path.Combine(GetResourceDirectory(), "x");
            var compiler = new ModuleFileCompiler();
            foreach (var file in new[] { "secrets.js", "secrets-secret.js", "secrets-passkey.js" }) {
                var result = await compiler.CompileAsync(Path.Combine(directory, "manifest.jsonc"),
                    Path.Combine(directory, "pages", "preferences", file), TestContext.Current.CancellationToken);
                Assert.Contains("templateRenderer:", result.Content, StringComparison.Ordinal);
            }
        }

        [Theory]
        [InlineData("xshell-diagnostics", "pages/apis/queries.js")]
        [InlineData("x", "pages/invoke.js")]
        public async Task QueryInvocationPagesCompile(string module, string relativePath) {
            // Compile the diagnostics and invocation Pages through the hosting pipeline.
            var directory = Path.Combine(GetResourceDirectory(), module);
            var result = await new ModuleFileCompiler().CompileAsync(Path.Combine(directory, "manifest.jsonc"),
                Path.Combine(directory, relativePath), TestContext.Current.CancellationToken);
            Assert.Contains("templateRenderer:", result.Content, StringComparison.Ordinal);
        }

        [Theory]
        [InlineData("xshell-diagnostics", "pages/index.js")]
        [InlineData("x", "components/x-tabs.js")]
        public Task DiagnosticsNavigationTemplatesCompile(string module, string relativePath) {
            return RequireCompiledTemplate(module, relativePath);
        }

        [Theory]
        [InlineData("x-logs", "pages/logs.js")]
        [InlineData("x-logs", "pages/live-logs.js")]
        [InlineData("x-logs", "pages/log-record.js")]
        [InlineData("x", "components/x-pager.js")]
        public Task LogsTemplatesCompile(string module, string relativePath) {
            return RequireCompiledTemplate(module, relativePath);
        }

        [Fact]
        public void StaticModuleTemplatesCompileWhenTemplatePropertyUsesWhitespaceBeforeTheColon() {
            var compilerType = typeof(XTemplateCompiler).Assembly.GetType("DProjects.XShell.Services.XTemplate.XTemplateJavaScriptCompiler", throwOnError: true)!;
            var compiler = Activator.CreateInstance(compilerType, new XTemplateCompiler())!;
            var transform = compilerType.GetMethod("Transform", BindingFlags.Instance | BindingFlags.Public)!;
            const string source = "export default { template : `<div>{{ state.value }}</div>` };";

            var transformed = (string)transform.Invoke(compiler, [source, null])!;

            Assert.Contains("templateRenderer:", transformed, StringComparison.Ordinal);
            Assert.Contains("render:", transformed, StringComparison.Ordinal);
            Assert.Contains("dependencies:[", transformed, StringComparison.Ordinal);
            Assert.Contains("slots:[", transformed, StringComparison.Ordinal);
        }


        [Fact]
        public void ClientRuntimeUsesOnlyPrecompiledRenderers() {
            var runtime = File.ReadAllText(Path.Combine(GetResourceDirectory(), "xshell", "render-engines", "x.js"));

            Assert.Contains("server-precompiled templateRenderer", runtime, StringComparison.Ordinal);
            Assert.DoesNotContain("_compileTemplateToJsRecursive", runtime, StringComparison.Ordinal);
            Assert.DoesNotContain("new Function", runtime, StringComparison.Ordinal);
            Assert.DoesNotContain("eval", runtime, StringComparison.Ordinal);
            Assert.DoesNotContain("innerHTML = template", runtime, StringComparison.Ordinal);
            Assert.DoesNotContain("querySelectorAll(\"*\")", runtime, StringComparison.Ordinal);
            Assert.DoesNotContain("rewriteDocumentUrls(template", runtime, StringComparison.Ordinal);
        }

        [Fact]
        public void RenderEnginesKeepTheCommonThreeArgumentFactoryContract() {
            var renderEngineDirectory = Path.Combine(GetResourceDirectory(), "xshell", "render-engines");
            var loaderDirectory = Path.Combine(GetResourceDirectory(), "xshell", "loaders");

            Assert.Contains("(template, context, templateRenderer)", File.ReadAllText(Path.Combine(renderEngineDirectory, "x.js")), StringComparison.Ordinal);
            Assert.Contains("(template, context, templateRenderer)", File.ReadAllText(Path.Combine(renderEngineDirectory, "html.js")), StringComparison.Ordinal);
            Assert.Contains("new renderEngineFactoryCreator(implementation.template, context, implementation.templateRenderer)", File.ReadAllText(Path.Combine(loaderDirectory, "component-js.js")), StringComparison.Ordinal);
            Assert.Contains("new renderEngineFactoryCreator(implementation.template, context, implementation.templateRenderer)", File.ReadAllText(Path.Combine(loaderDirectory, "page-js.js")), StringComparison.Ordinal);
        }

        [Fact]
        public void ComponentAndPageSlotValidationDoNotParseRawTemplateSource() {
            var loaderDirectory = Path.Combine(GetResourceDirectory(), "xshell", "loaders");
            var component = File.ReadAllText(Path.Combine(loaderDirectory, "component-js.js"));
            var page = File.ReadAllText(Path.Combine(loaderDirectory, "page-js.js"));

            Assert.DoesNotContain("slotRegex", component, StringComparison.Ordinal);
            Assert.DoesNotContain("nameRegex", component, StringComparison.Ordinal);
            Assert.DoesNotContain("definition.template.matchAll", component, StringComparison.Ordinal);
            Assert.DoesNotContain("slotRegex", page, StringComparison.Ordinal);
            Assert.DoesNotContain("definition.template.matchAll", page, StringComparison.Ordinal);
            Assert.Contains("renderEngineFactory.slots", component, StringComparison.Ordinal);
            Assert.Contains("renderEngineFactory.slots", page, StringComparison.Ordinal);
        }

        [Fact]
        public void TransformerPredicatesAreAcceptedWithoutAllowingHostMethods() {
            var javascript = new XTemplateCompiler().Compile("<span x-if=\"state.type | endsWith('_i18n')\"></span>");

            Assert.Contains("utils.expr.transform(utils.expr.member(state, \"type\"), \"endsWith\", () => [\"_i18n\"], i18n)", javascript, StringComparison.Ordinal);
            Assert.Throws<InvalidOperationException>(() => new XTemplateCompiler().Compile("<span x-if=\"state.type.endsWith('_i18n')\"></span>"));
            Assert.Throws<InvalidOperationException>(() => new XTemplateCompiler().Compile("<span x-if=\"endsWith(state.type, '_i18n')\"></span>"));
        }

        // methods (private)
        private static async Task RequireCompiledTemplate(string module, string relativePath) {
            // Compile module templates through the development hosting pipeline.
            var directory = Path.Combine(GetResourceDirectory(), module);
            var result = await new ModuleFileCompiler().CompileAsync(Path.Combine(directory, "manifest.jsonc"),
                Path.Combine(directory, relativePath), TestContext.Current.CancellationToken);
            Assert.Contains("templateRenderer:", result.Content, StringComparison.Ordinal);
        }

        private static string GetResourceDirectory() {
            var projectDirectory = typeof(Extensions).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>().Single(attribute => attribute.Key == "ProjectDirectory").Value;
            return Path.Combine(projectDirectory!, "Resources", "DProjects.XShell");
        }

        private static bool IsVendorPath(string path) => path.Contains("\\vendor\\", StringComparison.OrdinalIgnoreCase) || path.Contains("/vendor/", StringComparison.OrdinalIgnoreCase);
    }
}
