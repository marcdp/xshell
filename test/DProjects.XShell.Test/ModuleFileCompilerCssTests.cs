using DProjects.XShell.Services.Compilation;

using Xunit;

namespace DProjects.XShell.Test {

    // Checks CSS resource URL rewriting while preserving comments, literals, and unrelated syntax.
    public sealed class ModuleFileCompilerCssTests {

        // methods
        [Theory]
        [InlineData("url(image.png)", "url(/styles/image.png)")]
        [InlineData("url(./image.png)", "url(/styles/image.png)")]
        [InlineData("url(image.png?v=1#icon)", "url(/styles/image.png?v=1#icon)")]
        public void Compile_RelativeUrl_RewritesAgainstStylesheetDirectory(string css, string expected) {
            // Verify that relative URLs resolve against the directory containing the stylesheet.
            Assert.Equal(expected, Compile(css));
        }
        [Theory]
        [InlineData("url(../image.png)", "url(/styles/image.png)")]
        [InlineData("url(../../image.png)", "url(/image.png)")]
        [InlineData("url(../image.png?v=1#icon)", "url(/styles/image.png?v=1#icon)")]
        public void Compile_ParentSegments_ResolveWithinModuleRoot(string css, string expected) {
            // Check that a stylesheet reference can traverse parent directories without leaving its module.
            Assert.Equal(expected, Compile(css, "styles/nested/site.css"));
        }
        [Theory]
        [InlineData("url(/images/logo.png)")]
        [InlineData("filter:url(#filter);")]
        [InlineData("url(https://cdn.test/image.png)")]
        [InlineData("url(http://cdn.test/image.png)")]
        [InlineData("url(data:image/png;base64,AAAA)")]
        [InlineData("url(blob:https://example.test/id)")]
        [InlineData("url()")]
        [InlineData("url(?v=1)")]
        [InlineData("url(#fragment)")]
        public void Compile_NonRelativeUrl_PreservesReference(string css) {
            // Verify that the stylesheet compiler leaves non-relative references unchanged.
            Assert.Equal(css, Compile(css));
        }
        [Theory]
        [InlineData("url(url:./image.png)")]
        [InlineData("url('url:./image.png')")]
        [InlineData("url(\"URL:./image.png\")")]
        [InlineData("@import \"url:./theme.css\";")]
        [InlineData("@import url(url:./theme.css);")]
        [InlineData("url(app:/image.png)")]
        [InlineData("url('APP:/image.png')")]
        [InlineData("@import \"app:/theme.css\";")]
        [InlineData("@import url(APP:/theme.css);")]
        public void Compile_ConfigurationOnlyUrlScheme_RejectsCssResource(string css) {
            // Reject a stylesheet resource reference that uses a configuration-only URL scheme.
            var exception = Assert.Throws<InvalidOperationException>(() => Compile(css));

            Assert.Contains("scheme is not supported", exception.Message);
            Assert.Contains("/styles/site.css", exception.Message);
        }
        [Theory]
        [InlineData("url(\"image.png\")", "url(\"/styles/image.png\")")]
        [InlineData("url('image.png')", "url('/styles/image.png')")]
        [InlineData("url( image.png )", "url( /styles/image.png )")]
        [InlineData("url( \"image.png\" )", "url( \"/styles/image.png\" )")]
        [InlineData("url   (image.png)", "url   (/styles/image.png)")]
        [InlineData("URL(image.png)", "URL(/styles/image.png)")]
        public void Compile_UrlSyntax_PreservesQuotesWhitespaceAndFunctionSpelling(string css, string expected) {
            // Check that rewriting a stylesheet URL preserves the author's surrounding syntax.
            Assert.Equal(expected, Compile(css));
        }
        [Theory]
        [InlineData("@import \"theme.css\";", "@import \"/styles/theme.css\";")]
        [InlineData("@import 'theme.css';", "@import '/styles/theme.css';")]
        [InlineData("@import url(theme.css);", "@import url(/styles/theme.css);")]
        [InlineData("@import \"print.css\" print;", "@import \"/styles/print.css\" print;")]
        [InlineData("@IMPORT \"theme.css\";", "@IMPORT \"/styles/theme.css\";")]
        public void Compile_Import_RewritesOnlyResource(string css, string expected) {
            // Verify that the import URL changes while the rest of the CSS import stays intact.
            Assert.Equal(expected, Compile(css));
        }
        [Fact]
        public void Compile_Comments_PreservesUrlLookingTextAndResumesScanning() {
            // Verify that URL-like text in comments stays literal and subsequent URLs are still rewritten.
            const string css = "/* url(ignore.png) */\n.a { background:url(real.png); }";

            Assert.Equal("/* url(ignore.png) */\n.a { background:url(/styles/real.png); }", Compile(css));
        }
        [Fact]
        public void Compile_OrdinaryStrings_PreservesUrlLookingTextAndResumesScanning() {
            // Verify that ordinary CSS strings stay intact while later resource URLs are rewritten.
            const string css = "content:\"url(ignore.png)\"; background:url(real.png);";

            Assert.Equal("content:\"url(ignore.png)\"; background:url(/styles/real.png);", Compile(css));
        }
        [Fact]
        public void Compile_EscapedQuotesInString_PreservesStringAndResumesScanning() {
            // Verify that escaped quotes do not end the CSS string early or prevent later URL rewriting.
            const string css = "content:\"escaped \\\" url(ignore.png)\"; background:url(real.png);";

            Assert.Equal("content:\"escaped \\\" url(ignore.png)\"; background:url(/styles/real.png);", Compile(css));
        }
        [Fact]
        public void Compile_EscapedClosingParenthesis_ProcessesCompleteUnquotedUrl() {
            // Check that an escaped closing parenthesis stays part of the unquoted URL during rewriting.
            Assert.Equal(@"url(/styles/image\)part.png)", Compile(@"url(image\)part.png)"));
        }
        [Theory]
        [InlineData("url(\"image.png")]
        [InlineData("url(image.png")]
        public void Compile_UnterminatedUrl_PreservesRemainingInput(string css) {
            // Verify that an unterminated CSS URL leaves the remaining input untouched.
            Assert.Equal(css, Compile(css));
        }
        [Fact]
        public void Compile_TraversalAboveModuleRoot_IdentifiesReferenceAndStylesheet() {
            // Check that a reference outside the module identifies both the URL and the stylesheet in the error.
            var exception = Assert.Throws<InvalidOperationException>(() => Compile("url(../../outside.png)"));

            Assert.Contains("../../outside.png", exception.Message);
            Assert.Contains("/styles/site.css", exception.Message);
            Assert.Throws<InvalidOperationException>(() => Compile("url(/../outside.png)"));
        }
        [Theory]
        [InlineData("myurl(image.png)")]
        [InlineData("my-url(image.png)")]
        [InlineData("@imported \"theme.css\";")]
        public void Compile_IdentifierSubstrings_AreNotResourceConstructs(string css) {
            // Verify that URL-like substrings inside identifiers do not trigger resource rewriting.
            Assert.Equal(css, Compile(css));
        }

        // methods private
        private static string Compile(string css, string relativePath = "styles/site.css") {
            // Compile the stylesheet with URLs resolved relative to its module resource.
            var modulePath = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "module"));
            var filePath = Path.Combine(modulePath, relativePath.Replace('/', Path.DirectorySeparatorChar));
            var context = new ModuleFileCompilerContext(new ModuleFileCompiler.Config(), "test", modulePath, filePath);
            var result = new ModuleFileCompilerCss().Compile(context, css);
            Assert.Equal("text/css", result.ContentType);
            return result.Content;
        }
    }
}
