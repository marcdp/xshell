using System.Text.Json;

using DProjects.XShell.Services.Compilation;
using DProjects.XShell.Services.XTemplate;

using Xunit;

namespace DProjects.XShell.Test {

    public sealed class ModuleFileCompilerJsTests {

        // methods
        [Theory]
        [InlineData("components/x-example.js", "", "", true)]
        [InlineData("pages/example.js", "", "", true)]
        [InlineData("components/x-example.js", """, "defaults": { "component": { "stateEngine": "custom" } }""", "", true)]
        [InlineData("pages/example.js", """, "defaults": { "component": { "renderEngine": "none" } }""", "", true)]
        [InlineData("components/x-example.js", """, "defaults": { "component": { "renderEngine": "none" } }""", "", false)]
        [InlineData("pages/example.js", """, "defaults": { "page": { "renderEngine": "x-client" } }""", "", false)]
        [InlineData("components/x-example.js", """, "defaults": { "component": { "renderEngine": "none" } }""", """meta: { renderEngine: "x" },""", true)]
        [InlineData("pages/example.js", "", """meta: { renderEngine: "none" },""", false)]
        public async Task Compile_AuthoredDefaultsAndResourceOverrides_SelectRenderEngine(string path, string defaults, string meta, bool precompiled) {
            // Compile through the descriptor reader so omissions exercise the property initializers.
            var result = await CompileAuthoredAsync(path, defaults, $"export default {{ {meta} template: `<p>content</p>` }};");

            Assert.Equal(precompiled, result.Content.Contains("templateRenderer: {", StringComparison.Ordinal));
        }
        [Theory]
        [InlineData("null", "defaults")]
        [InlineData("""{ "component": null }""", "defaults.component")]
        [InlineData("""{ "page": null }""", "defaults.page")]
        [InlineData("""{ "component": { "renderEngine": null } }""", "defaults.component.renderEngine")]
        [InlineData("""{ "page": { "renderEngine": "" } }""", "defaults.page.renderEngine")]
        public async Task Compile_NullOrEmptyAuthoredDefaults_ThrowsClearError(string defaults, string property) {
            var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                CompileAuthoredAsync("pages/example.js", $", \"defaults\": {defaults}", "export default { template: `<p>content</p>` };"));

            Assert.Contains($"'modules.test.{property}'", error.Message);
        }
        [Theory]
        [InlineData("[]", "defaults")]
        [InlineData("""{ "page": false }""", "defaults.page")]
        [InlineData("""{ "component": { "renderEngine": 42 } }""", "defaults.component.renderEngine")]
        public async Task Compile_IncorrectlyTypedAuthoredDefaults_ReportsJsonPath(string defaults, string property) {
            var error = await Assert.ThrowsAsync<JsonException>(() =>
                CompileAuthoredAsync("pages/example.js", $", \"defaults\": {defaults}", "export default { template: `<p>content</p>` };"));

            Assert.Equal($"$.modules.test.{property}", error.Path);
        }
        [Fact]
        public void Compile_MetaRenderEngineX_OverridesModuleDefault() {
            var result = Compile("export default { meta: { renderEngine: \"x\" }, template: `<p>content</p>` };", "other");

            Assert.Contains("templateRenderer: {", result.Content);
        }
        [Fact]
        public void Compile_RootJavaScript_DoesNotUsePageDefault() {
            const string source = "export default { value: 1 };";

            var result = Compile(source, "module.js", "x", "x");

            Assert.Equal(source, result.Content);
        }
        [Fact]
        public void Compile_UtilityJavaScript_DoesNotUsePageDefault() {
            const string source = "export default { value: 1 };";

            var result = Compile(source, "utils/helpers.js", "x", "x");

            Assert.Equal(source, result.Content);
        }
        [Fact]
        public void Compile_PageJavaScript_UsesPageDefault() {
            var result = Compile("export default { template: `<p>content</p>` };", "pages/settings.js", "x", "other");

            Assert.Contains("templateRenderer: {", result.Content);
        }
        [Fact]
        public void Compile_ComponentJavaScript_UsesComponentDefault() {
            var result = Compile("export default { template: `<p>content</p>` };", "components/x-button.js", "other", "x");

            Assert.Contains("templateRenderer: {", result.Content);
        }
        [Fact]
        public void Compile_PageJavaScriptWithoutTemplate_StillFailsXTemplateValidation() {
            var exception = Assert.Throws<InvalidOperationException>(() =>
                Compile("export default { value: 1 };", "pages/settings.js", "x", "other"));

            Assert.Equal("The exported X component definition does not declare a static 'template' property.", exception.Message);
        }
        [Fact]
        public void Compile_ComponentJavaScriptWithoutTemplate_StillFailsXTemplateValidation() {
            var exception = Assert.Throws<InvalidOperationException>(() =>
                Compile("export default { value: 1 };", "components/x-button.js", "other", "x"));

            Assert.Equal("The exported X component definition does not declare a static 'template' property.", exception.Message);
        }
        [Fact]
        public void Compile_RootJavaScriptWithExplicitXRenderEngine_CompilesXTemplate() {
            var result = Compile("export default { meta: { renderEngine: \"x\" }, template: `<p>content</p>` };", "module.js", "other", "other");

            Assert.Contains("templateRenderer: {", result.Content);
        }
        [Fact]
        public void Compile_WithoutMeta_UsesModuleDefault() {
            var result = Compile("export default { template: `<p>content</p>` };", "pages/page.js", "x", "");

            Assert.Contains("templateRenderer: {", result.Content);
        }
        [Fact]
        public void Compile_WithoutMetaRenderEngine_UsesModuleDefault() {
            var result = Compile("export default { meta: { stateEngine: \"proxy\" }, template: `<p>content</p>` };", "pages/page.js", "x", "");

            Assert.Contains("templateRenderer: {", result.Content);
        }
        [Fact]
        public void Compile_QuotedPropertyNames_ReadsRenderEngine() {
            var result = Compile("export default { \"meta\": { \"renderEngine\": \"x\" }, template: `<p>content</p>` };", "other");

            Assert.Contains("templateRenderer: {", result.Content);
        }
        [Fact]
        public void Compile_NestedUnrelatedMeta_IgnoresNestedProperty() {
            var result = Compile("export default { something: { meta: { renderEngine: \"wrong\" } }, meta: { renderEngine: \"x\" }, template: `<p>content</p>` };", "other");

            Assert.Contains("templateRenderer: {", result.Content);
        }
        [Fact]
        public void Compile_ExportDefaultInsideString_IgnoresFalseMatch() {
            var source = "const text = \"export default { meta: { renderEngine: 'x' } }\"; export default { meta: { renderEngine: \"other\" } };";

            var result = Compile(source, "other");

            Assert.Equal(source, result.Content);
        }
        [Fact]
        public void Compile_ExportDefaultInsideLineComment_IgnoresFalseMatch() {
            var source = "// export default { meta: { renderEngine: \"x\" } }\nexport default { meta: { renderEngine: \"other\" } };";

            var result = Compile(source, "other");

            Assert.Equal(source, result.Content);
        }
        [Fact]
        public void Compile_ExportDefaultInsideBlockComment_IgnoresFalseMatch() {
            var source = "/* export default { meta: { renderEngine: \"x\" } } */ export default { meta: { renderEngine: \"other\" } };";

            var result = Compile(source, "other");

            Assert.Equal(source, result.Content);
        }
        [Fact]
        public void Compile_ExportDefaultInsideTemplateLiteral_IgnoresFalseMatch() {
            var source = "const text = `export default { meta: { renderEngine: \"x\" } }`; export default { meta: { renderEngine: \"other\" } };";

            var result = Compile(source, "other");

            Assert.Equal(source, result.Content);
        }
        [Fact]
        public void Compile_SingleQuotedRenderEngine_ReadsStaticString() {
            var result = Compile("export default { meta: { renderEngine: 'x' }, template: `<p>content</p>` };", "other");

            Assert.Contains("templateRenderer: {", result.Content);
        }
        [Fact]
        public void Compile_DoubleQuotedRenderEngine_ReadsStaticString() {
            var result = Compile("export default { meta: { renderEngine: \"x\" }, template: `<p>content</p>` };", "other");

            Assert.Contains("templateRenderer: {", result.Content);
        }
        [Theory]
        [InlineData("\".x { background: url('./image.png'); }\"")]
        [InlineData("'.x { background: url(\"./image.png\"); }'")]
        [InlineData("`.x { background: url('./image.png'); }`")]
        public void Compile_StaticCssForms_ReinsertAsStaticTemplateLiteral(string style) {
            var result = Compile($"export default {{ style: {style} }};", "html");

            Assert.Contains("/image.png", ReadProperty(result.Content, "style"));
            Assert.StartsWith("export default", result.Content);
        }
        [Fact]
        public void Compile_StyleResource_RejectsConfigurationOnlyUrlScheme() {
            var exception = Assert.Throws<InvalidOperationException>(() =>
                Compile("export default { style: `a{background:url(url:./image.png)}` };", "html"));

            Assert.Contains("'url:' scheme is not supported", exception.Message);
            var appException = Assert.Throws<InvalidOperationException>(() =>
                Compile("export default { style: `a{background:url(APP:/image.png)}` };", "html"));
            Assert.Contains("'app:' scheme is not supported", appException.Message);
        }
        [Fact]
        public void Compile_TemplateResource_RejectsConfigurationOnlyUrlScheme() {
            var exception = Assert.Throws<InvalidOperationException>(() =>
                Compile("export default { template: `<img src=\"url:./image.png\">` };", "html"));

            Assert.Contains("'url:' scheme is not supported", exception.Message);
            var appException = Assert.Throws<InvalidOperationException>(() =>
                Compile("export default { template: `<img src=\"APP:/image.png\">` };", "html"));
            Assert.Contains("'app:' scheme is not supported", appException.Message);
        }
        [Theory]
        [InlineData("\"<img src='./image.png'>\"")]
        [InlineData("'<img src=\"./image.png\">'")]
        [InlineData("`<img src='./image.png'>`")]
        public void Compile_StaticHtmlForms_ReinsertAsStaticTemplateLiteral(string template) {
            var result = Compile($"export default {{ template: {template} }};", "html");

            Assert.Contains("/image.png", ReadProperty(result.Content, "template"));
        }
        [Fact]
        public void Compile_ProcessedCss_EscapesTemplateLiteralSyntaxAndRoundTrips() {
            const string source = "export default { style: \".x::before { content: \\\"C:\\\\assets\\\\image.png ${value} `\\\"; }\\n.y { background: url('./image.png'); }\" };";
            var result = Compile(source, "html");
            var style = ReadProperty(result.Content, "style");

            Assert.Contains("content: \"C:\\assets\\image.png ${value} `\";", style);
            Assert.Contains('\n', style);
            Assert.Contains("/image.png", style);
            Assert.Contains("\\`", result.Content);
            Assert.Contains("\\${value}", result.Content);
            Assert.Contains("C:\\\\assets", result.Content);
        }
        [Fact]
        public void Compile_ProcessedHtml_EscapesTemplateLiteralSyntaxAndRoundTrips() {
            const string source = "export default { template: \"<p title=\\\"` ${value} C:\\\\assets\\\\image.png\\\">Hello</p>\" };";
            var result = Compile(source, "html");

            Assert.Equal("<p title=\"` ${value} C:\\assets\\image.png\">Hello</p>", ReadProperty(result.Content, "template"));
            Assert.Contains("\\`", result.Content);
            Assert.Contains("\\${value}", result.Content);
        }
        [Fact]
        public void Compile_MultilineCss_PreservesPhysicalFormatting() {
            const string source = "export default { style: `.card {\\n    background: url(\"./image.png\");\\n}` };";
            var result = Compile(source, "html");

            Assert.Contains("`.card {\n", result.Content);
            Assert.Contains("\n    background: url(\"/image.png\");", result.Content);
            Assert.Equal(".card {\n    background: url(\"/image.png\");\n}", ReadProperty(result.Content, "style"));
        }
        [Fact]
        public void Compile_RejectsNonStaticStyleAndTemplateValues() {
            var styleException = Assert.Throws<InvalidOperationException>(() => Compile("export default { style: `color:${value}` };", "html"));
            var templateException = Assert.Throws<InvalidOperationException>(() => Compile("export default { template: `<p>${value}</p>` };", "html"));

            Assert.Equal("'style' must be a static string.", styleException.Message);
            Assert.Equal("'template' must be a static string.", templateException.Message);
        }
        [Fact]
        public void HtmlSfc_UsesSafeStaticTemplateLiteralEncoding() {
            const string html = "<template><p title=\"` ${value} C:\\assets\\image.png\">Hello</p></template>";
            var result = new ModuleFileCompilerHtmlSfc().Compile(CreateContext("components/example.html", "html"), html);

            Assert.Equal("<p title=\"` ${value} C:\\assets\\image.png\">Hello</p>", ReadProperty(result.Content, "template"));
            Assert.Contains("\\`", result.Content);
            Assert.Contains("\\${value}", result.Content);
        }
        [Theory]
        [InlineData("getRenderEngine()")]
        [InlineData("null")]
        [InlineData("\"\"")]
        [InlineData("42")]
        [InlineData("false")]
        public void Compile_InvalidResourceRenderEngine_ThrowsClearError(string renderEngine) {
            var source = $"export default {{ meta: {{ renderEngine: {renderEngine} }}, template: `<p>content</p>` }};";
            var exception = Assert.Throws<InvalidOperationException>(() => Compile(source, "pages/example.js", "x", "x"));

            Assert.Equal("'meta.renderEngine' must be a non-empty static string.", exception.Message);
        }
        [Fact]
        public void Compile_XTemplate_InsertsRendererAndPreservesSurroundingSource() {
            var result = Compile("import value from \"./value.js\";\nexport default { template: `<p>content</p>`, state: { value } };\nconst tail = true;", "pages/page.js", "x", "");

            Assert.StartsWith("import value from \"./value.js\";", result.Content);
            Assert.Contains("templateRenderer: {", result.Content);
            Assert.EndsWith("const tail = true;", result.Content);
        }
        [Fact]
        public void Compile_XTemplate_ReplacesExistingRenderer() {
            var result = Compile("export default { template: `<p>content</p>`, templateRenderer: oldRenderer, state: {} };", "pages/page.js", "x", "");

            Assert.DoesNotContain("oldRenderer", result.Content);
            Assert.Equal(1, result.Content.Split("templateRenderer:", StringSplitOptions.None).Length - 1);
        }
        [Theory]
        [InlineData("pages/90-advanced/07-tasks.js")]
        [InlineData("pages/90-advanced/08-commands.js")]
        [InlineData("pages/90-advanced/09-temp.js")]
        [InlineData("pages/90-advanced/10-queries.js")]
        public void Compile_CookbookServiceDemoPages(string relativePath) {
            var repositoryPath = FindRepositoryPath();
            var modulePath = Path.Combine(repositoryPath, "src", "DProjects.XShell", "Resources", "DProjects.XShell", "x-demo");
            var filePath = Path.Combine(modulePath, relativePath.Replace('/', Path.DirectorySeparatorChar));
            var config = new ModuleFileCompiler.Config {
                Modules = new Dictionary<string, ModuleFileCompiler.ModuleConfig> {
                    ["x-demo"] = new ModuleFileCompiler.ModuleConfig {
                        Defaults = new ModuleFileCompiler.Defaults {
                            Page = new ModuleFileCompiler.PageDefaults { RenderEngine = "x" }
                        }
                    }
                }
            };
            var context = new ModuleFileCompilerContext(config, "x-demo", modulePath, filePath);

            var result = new ModuleFileCompilerJs().Compile(context, File.ReadAllText(filePath));

            Assert.Contains("templateRenderer: {", result.Content);
        }

        // methods (private)
        private static async Task<ModuleFileCompiler.FileContent> CompileAuthoredAsync(string relativePath, string defaults, string source) {
            // Create a descriptor and resource as they are read by Development and Pack.
            var workspace = Directory.CreateTempSubdirectory("xshell-render-engine-");
            try {
                var descriptor = Path.Combine(workspace.FullName, "manifest.jsonc");
                var file = Path.Combine(workspace.FullName, relativePath);
                Directory.CreateDirectory(Path.GetDirectoryName(file)!);
                var token = TestContext.Current.CancellationToken;
                await File.WriteAllTextAsync(descriptor, $$"""{ "modules": { "test": { "version": "1.0.0"{{defaults}} } } }""", token);
                await File.WriteAllTextAsync(file, source, token);
                return await new ModuleFileCompiler().CompileAsync(descriptor, file, token);
            } finally {
                workspace.Delete(recursive: true);
            }
        }
        private static ModuleFileCompiler.FileContent Compile(string source, string moduleRenderEngine) {
            return Compile(source, "page.js", moduleRenderEngine, "");
        }
        private static ModuleFileCompiler.FileContent Compile(string source, string relativePath, string pageRenderEngine, string componentRenderEngine) {
            var config = new ModuleFileCompiler.Config {
                Modules = new Dictionary<string, ModuleFileCompiler.ModuleConfig> {
                    ["test"] = new ModuleFileCompiler.ModuleConfig {
                        Defaults = new ModuleFileCompiler.Defaults {
                            Page = new ModuleFileCompiler.PageDefaults { RenderEngine = pageRenderEngine },
                            Component = new ModuleFileCompiler.ComponentDefaults { RenderEngine = componentRenderEngine }
                        }
                    }
                }
            };
            var modulePath = Path.GetFullPath(AppContext.BaseDirectory);
            var context = new ModuleFileCompilerContext(config, "test", modulePath, Path.Combine(modulePath, relativePath));
            return new ModuleFileCompilerJs().Compile(context, source);
        }
        private static ModuleFileCompilerContext CreateContext(string relativePath, string renderEngine) {
            var config = new ModuleFileCompiler.Config {
                Modules = new Dictionary<string, ModuleFileCompiler.ModuleConfig> {
                    ["test"] = new ModuleFileCompiler.ModuleConfig {
                        Defaults = new ModuleFileCompiler.Defaults {
                            Page = new ModuleFileCompiler.PageDefaults { RenderEngine = renderEngine }
                        }
                    }
                }
            };
            var modulePath = Path.GetFullPath(AppContext.BaseDirectory);
            return new ModuleFileCompilerContext(config, "test", modulePath, Path.Combine(modulePath, relativePath));
        }
        private static string FindRepositoryPath() {
            var directory = new DirectoryInfo(AppContext.BaseDirectory);
            while (directory != null && !File.Exists(Path.Combine(directory.FullName, "XShell.slnx"))) {
                directory = directory.Parent;
            }
            return directory?.FullName ?? throw new DirectoryNotFoundException("Unable to find the XShell repository root.");
        }
        private static string ReadProperty(string source, string property) {
            var value = JavaScriptSource.Parse(source).FindDefaultExportObject()?.FindProperty(property)?.Value.GetStaticString();
            Assert.NotNull(value);
            return value;
        }
    }
}
