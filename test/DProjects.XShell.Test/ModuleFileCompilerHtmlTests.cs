using DProjects.XShell.Services.Compilation;

using Xunit;

namespace DProjects.XShell.Test {

    // Checks that single-file templates compile their markup, styles, and module script into the expected definition.
    public sealed class ModuleFileCompilerHtmlSfcTests {

        // methods
        [Fact]
        public void Compile_StyleTemplateAndModuleScript_ProducesCanonicalCompiledJavaScript() {
            // Verify that a style, template, and module script compile into the expected JavaScript definition.
            var html = """
                <style>
                    .user-card { padding: 1rem; }
                </style>
                <template>
                    <div class="user-card">{{ state.name }}</div>
                </template>
                <script type="module">
                    import helper from "./helper.js";
                    export const contract = { description: "User card" };
                    const value = helper();
                    export default {
                        meta: { renderEngine: "x", stateEngine: "proxy" },
                        state: { value }
                    };
                </script>
                """;

            // compile through both HTML and JavaScript stages
            var result = Compile(html);

            Assert.Equal("application/javascript", result.ContentType);
            Assert.Contains("import helper from \"./helper.js\";", result.Content);
            Assert.Contains("export const contract = { description: \"User card\" };", result.Content);
            Assert.Contains("const value = helper();", result.Content);
            Assert.Contains("style: `", result.Content);
            Assert.Contains(".user-card { padding: 1rem; }", result.Content);
            Assert.Contains("template: `", result.Content);
            Assert.Contains("<div class=\"user-card\">{{ state.name }}</div>", result.Content);
            Assert.Contains("templateRenderer: {", result.Content);
        }
        [Fact]
        public void Compile_WithoutStyle_InjectsOnlyTemplate() {
            // Verify that a single-file definition without a style block receives only the template property.
            var result = Compile("""
                <template><p>content</p></template>
                <script type="module">export default { meta: { renderEngine: "x" } };</script>
                """);

            Assert.Contains("template: `<p>content</p>`", result.Content);
            Assert.DoesNotContain("style: `", result.Content);
            Assert.Contains("templateRenderer: {", result.Content);
        }
        [Fact]
        public void Compile_WithoutModuleScript_UsesDefaultModuleDefinition() {
            // Verify that a missing module script falls back to the default definition.
            var result = Compile("""
                <template><div>Hello</div></template>
                """);

            Assert.Contains("export default {", result.Content);
            Assert.Contains("template: `<div>Hello</div>`", result.Content);
            Assert.DoesNotContain("style: `", result.Content);
            Assert.Contains("templateRenderer: {", result.Content);
        }
        [Fact]
        public void Compile_StyleAndTemplateWithoutModuleScript_InjectsBothProperties() {
            // Verify that styles and markup are both included when the module script is omitted.
            var result = Compile("""
                <style>
                .title { font-weight: bold; }
                </style>
                <template><div class="title">Hello</div></template>
                """);

            Assert.Contains("style: `", result.Content);
            Assert.Contains(".title { font-weight: bold; }", result.Content);
            Assert.Contains("template: `<div class=\"title\">Hello</div>`", result.Content);
            Assert.Contains("templateRenderer: {", result.Content);
        }
        [Fact]
        public void Compile_StyleResource_RejectsConfigurationOnlyUrlScheme() {
            // Reject configuration-only URL schemes in embedded stylesheets.
            var exception = Assert.Throws<InvalidOperationException>(() =>
                Compile("<style>.x{background:url(url:./image.png)}</style><template><p>content</p></template>"));

            Assert.Contains("'url:' scheme is not supported", exception.Message);
            var appException = Assert.Throws<InvalidOperationException>(() =>
                Compile("<style>.x{background:url(app:/image.png)}</style><template><p>content</p></template>"));
            Assert.Contains("'app:' scheme is not supported", appException.Message);
        }
        [Fact]
        public void Compile_TemplateResource_RejectsConfigurationOnlyUrlScheme() {
            // Reject configuration-only URL schemes in embedded template markup.
            var exception = Assert.Throws<InvalidOperationException>(() =>
                Compile("<template><img src=\"url:./image.png\"></template>"));

            Assert.Contains("'url:' scheme is not supported", exception.Message);
            var appException = Assert.Throws<InvalidOperationException>(() =>
                Compile("<template><img src=\"APP:/image.png\"></template>"));
            Assert.Contains("'app:' scheme is not supported", appException.Message);
        }
        [Fact]
        public void Compile_BackticksSubstitutionsAndBackslashes_ProducesStaticTemplateLiterals() {
            // Verify that generated template literals preserve backticks, substitution markers, and backslashes as text.
            var result = Compile("""
                <style>.sample::before { content: "` ${style}"; background: url(C:\assets\image.png); }</style>
                <template><pre>` ${template} C:\templates\sample</pre></template>
                <script type="module">export default {};</script>
                """);

            Assert.Contains(@"content: ""\` \${style}""; background: url(C:\\assets\\image.png);", result.Content);
            Assert.Contains(@"<pre>\` \${template} C:\\templates\\sample</pre>", result.Content);
            Assert.Contains("templateRenderer: {", result.Content);
        }
        [Fact]
        public void Compile_NonModuleScriptAndFalseExports_UsesOnlyRealModuleDefaultExport() {
            // Verify that only the actual default export of the module script supplies the definition.
            var result = Compile("""
                <script>const ignored = "export default { template: `ignored` }";</script>
                <template><p>real</p></template>
                <script type="module">
                    // export default { template: `comment` };
                    const text = "export default { template: `string` }";
                    export default { meta: { renderEngine: "x" } };
                </script>
                """);

            Assert.Contains("const text = \"export default { template: `string` }\";", result.Content);
            Assert.Contains("template: `<p>real</p>`", result.Content);
            Assert.DoesNotContain("ignored", result.Content);
        }
        [Theory]
        [InlineData("<template>a</template><template>b</template><script type=\"module\">export default {};</script>", "multiple <template>")]
        [InlineData("<style>a</style><style>b</style><template>x</template><script type=\"module\">export default {};</script>", "multiple <style>")]
        [InlineData("<template>x</template><script type=\"module\">export default {};</script><script type=\"module\">export default {};</script>", "multiple <script type=\"module\">")]
        [InlineData("<script type=\"module\">export default {};</script>", "exactly one <template>")]
        public void Compile_InvalidSectionCounts_Throws(string html, string message) {
            // Verify that the single-file compiler rejects missing required sections or duplicate sections.
            var exception = Assert.Throws<InvalidOperationException>(() => Compile(html));

            Assert.Contains(message, exception.Message, StringComparison.OrdinalIgnoreCase);
        }
        [Theory]
        [InlineData("", "must contain a default export")]
        [InlineData("const value = 1;", "must contain a default export")]
        [InlineData("export default createDefinition();", "must be an object literal")]
        public void Compile_InvalidDefaultExport_Throws(string moduleScript, string message) {
            // Verify that the single-file module script must export an object definition.
            var html = $"<template><p>content</p></template><script type=\"module\">{moduleScript}</script>";

            var exception = Assert.Throws<InvalidOperationException>(() => Compile(html));

            Assert.Contains(message, exception.Message, StringComparison.OrdinalIgnoreCase);
        }
        [Theory]
        [InlineData("style: `existing`")]
        [InlineData("template: `existing`")]
        [InlineData("\"style\": `existing`")]
        [InlineData("[\"template\"]: `existing`")]
        [InlineData("style")]
        public void Compile_ExistingHtmlOwnedProperty_Throws(string property) {
            // Reject a module definition that declares a property owned by its HTML sections.
            var html = $"<template><p>content</p></template><script type=\"module\">const style = 'x'; export default {{ {property} }};</script>";

            var exception = Assert.Throws<InvalidOperationException>(() => Compile(html));

            Assert.Contains("already declares", exception.Message);
        }

        // methods private
        private static ModuleFileCompiler.FileContent Compile(string html) {
            // Compile the HTML resource using the selected module and render configuration.
            var config = new ModuleFileCompiler.Config {
                Modules = new Dictionary<string, ModuleFileCompiler.ModuleConfig> {
                    ["test"] = new ModuleFileCompiler.ModuleConfig {
                        Defaults = new ModuleFileCompiler.Defaults {
                            Page = new ModuleFileCompiler.PageDefaults { RenderEngine = "x" }
                        }
                    }
                }
            };
            var modulePath = Path.GetFullPath(AppContext.BaseDirectory);
            var context = new ModuleFileCompilerContext(config, "test", modulePath, Path.Combine(modulePath, "pages", "page.html"));
            return new ModuleFileCompilerHtmlSfc().Compile(context, html);
        }
    }
}
