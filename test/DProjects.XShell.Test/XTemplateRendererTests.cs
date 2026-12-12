using DProjects.XShell.Services.XTemplate;

namespace DProjects.XShell.Test {

    // Verifies rendered HTML, escaping, conditional and collection output, and server-side binding behavior.
    public sealed class XTemplateRendererTests {

        // methods
        [Fact]
        public void RendersStaticHtmlCommentsCustomAndVoidElements() {
            // Verify that the renderer renders static HTML comments custom and void elements.
            var html = Render("<!-- note --><x-button title=\"A &amp; B\"></x-button><br><img src=\"a.png\">");

            Assert.Equal("<!-- note --><x-button title=\"A &amp; B\"></x-button><br><img src=\"a.png\">", html);
        }
        [Theory]
        [InlineData("   <div>A</div>   ", "<div>A</div>")]
        [InlineData("\n\t<div>A</div>\r\n", "<div>A</div>")]
        [InlineData("<div>  A  </div>", "<div>  A  </div>")]
        [InlineData("\n<div>A</div>\n    <div>B</div>\n", "<div>A</div>\n    <div>B</div>")]
        public void TrimsOnlyOuterTemplateWhitespace(string template, string expected) {
            // Verify that the renderer trims only outer template whitespace.
            Assert.Equal(expected, Render(template));
        }
        [Fact]
        public void RendersInterpolationsAsEscapedText() {
            // Verify that the renderer renders interpolations as escaped text.
            var html = Render("<div>{{ state.name }}: {{ state.value + 1 }} / {{ state.missing ?? 'none' }}</div>", new { name = "<Marc>&", value = 2 });

            Assert.Equal("<div>&lt;Marc&gt;&amp;: 3 / none</div>", html);
        }
        [Fact]
        public void DistinguishesTextAndRawHtmlContent() {
            // Verify that the renderer distinguishes text and raw HTML content.
            var state = new { html = "<strong>Trusted</strong>" };

            Assert.Equal("<div>&lt;strong&gt;Trusted&lt;/strong&gt;</div>", Render("<div>{{ state.html }}</div>", state));
            Assert.Equal("<div><strong>Trusted</strong></div>", Render("<div x-html=\"state.html\"></div>", state));
            Assert.Equal("<div>&lt;strong&gt;Trusted&lt;/strong&gt;</div>", Render("<div x-text=\"state.html\"></div>", state));
        }
        [Fact]
        public void RendersDynamicAttributesAndEscapesValues() {
            // Verify that the renderer renders dynamic attributes and escapes values.
            var state = new { url = "?a=1&b=\"'<>", count = 3, enabled = true, hidden = false, missing = (string?)null };
            var html = Render("<a x-attr:href=\"state.url\" x-attr:data-count=\"state.count\" x-attr:enabled=\"state.enabled\" x-attr:hidden=\"state.hidden\" x-attr:missing=\"state.missing\"></a>", state);

            Assert.Equal("<a href=\"?a=1&amp;b=&quot;&#39;&lt;&gt;\" data-count=\"3\" enabled></a>", html);
        }
        [Fact]
        public void UsesTheSameTruthinessForDirectivesAndExpressions() {
            // Verify that the renderer uses the same truthiness for directives and expressions.
            var values = new object?[] { null, false, true, 0, -0d, 2, string.Empty, "value", Array.Empty<object>(), new object() };

            foreach (var value in values) {
                var html = Render("<a x-if=\"state.value\">truthy</a><b x-if=\"!state.value\">falsy</b>", new { value });
                var expected = XTemplateTruthiness(value) ? "<a>truthy</a>" : "<b>falsy</b>";
                Assert.Equal(expected, html);
            }
        }
        [Fact]
        public void UsesTheSameScalarConversionForInterpolationAndStringConcatenation() {
            // Verify that the renderer uses the same scalar conversion for interpolation and string concatenation.
            var values = new object?[] { null, false, true, 12, 1.25d, -0d, "value" };

            foreach (var value in values) {
                var html = Render("<span>{{ state.value }}</span><b>{{ '' + state.value }}</b>", new { value });
                var expected = Scalar(value);
                Assert.Equal($"<span>{expected}</span><b>{expected}</b>", html);
            }
        }
        [Fact]
        public void NormalizesClrNumbersConsistently() {
            // Verify that the renderer normalizes clr numbers consistently.
            foreach (var value in new object[] { 12, 12L, 12.5f, 12.5d, 12.5m }) {
                var normalized = Convert.ToDouble(value).ToString("R", System.Globalization.CultureInfo.InvariantCulture);
                var html = Render("<span>{{ state.value + 0 }}</span><b x-attr:data-value=\"state.value\"></b>", new { value });

                Assert.Equal($"<span>{normalized}</span><b data-value=\"{normalized}\"></b>", html);
            }
        }
        [Fact]
        public void RejectsNonFiniteNumbersInBothExpressionAndRendererPaths() {
            // Verify that the renderer rejects non finite numbers in both expression and renderer paths.
            Assert.Throws<XTemplateExpressionEvaluationException>(() => XTemplateExpressions.Evaluate("state.value + 0", new XTemplateExpressionContext(new Dictionary<string, object?> { ["state"] = new { value = double.NaN } }, new[] { new XTemplateReflectionObjectAdapter() })));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => Render("<span>{{ state.value }}</span>", new { value = double.PositiveInfinity }));
            Assert.Throws<XTemplateException>(() => Render("<div x-attr=\"state.attributes\"></div>", new { attributes = new Dictionary<string, object?> { ["value"] = double.NegativeInfinity } }));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => Render("<i x-for=\"item in state.items\"></i>", new { items = double.NaN }));
            Assert.Throws<XTemplateExpressionEvaluationException>(() => Render("<i x-for=\"item in state.items\"></i>", new { items = double.PositiveInfinity }));
        }
        [Fact]
        public void SupportsAttributeSpreadAndDynamicNames() {
            // Verify that the renderer supports attribute spread and dynamic names.
            var attributes = new Dictionary<string, object?> { ["title"] = "Hello", ["hidden"] = false, ["checked"] = true, ["count"] = 2, ["empty"] = null };
            var state = new { attributes, attributeName = "data-id", value = "42" };

            var html = Render("<input x-attr=\"state.attributes\" x-attr:[state.attributeName]=\"state.value\">", state);

            Assert.Equal("<input title=\"Hello\" checked count=\"2\" data-id=\"42\">", html);
        }
        [Fact]
        public void PreservesMemberCaseForDynamicAttributeNames() {
            // Verify that the renderer preserves member case for dynamic attribute names.
            var html = Render("<p x-attr:[state.attributeName]=\"state.attributeValue\"></p>", new { attributeName = "data-demo", attributeValue = "ok" });

            Assert.Equal("<p data-demo=\"ok\"></p>", html);
        }
        [Fact]
        public void PreservesNestedMemberCaseForDynamicAttributeNames() {
            // Verify that the renderer preserves nested member case for dynamic attribute names.
            var html = Render("<p x-attr:[state.form.attributeName]=\"state.value\"></p>", new { form = new { attributeName = "data-demo" }, value = "ok" });

            Assert.Equal("<p data-demo=\"ok\"></p>", html);
        }
        [Theory]
        [InlineData("data-id")]
        [InlineData("aria-label")]
        [InlineData("x-custom")]
        [InlineData("xml:lang")]
        [InlineData("xmlns")]
        [InlineData("étiquette")]
        public void RendersValidDynamicAttributeNamesAsOrdinaryAttributes(string name) {
            // Verify that the renderer renders valid dynamic attribute names as ordinary attributes.
            var html = Render("<div x-attr:[state.name]=\"state.value\"></div>", new { name, value = "value" });

            Assert.Equal($"<div {name}=\"value\"></div>", html);
        }
        [Theory]
        [InlineData("")]
        [InlineData("a b")]
        [InlineData("a=b")]
        [InlineData("a/b")]
        [InlineData("a>b")]
        [InlineData("\u0001")]
        [InlineData("\u007F")]
        [InlineData("\uFDD0")]
        public void RejectsInvalidDynamicAttributeNames(string name) {
            // Verify that the renderer rejects invalid dynamic attribute names.
            Assert.Throws<XTemplateException>(() => Render("<div x-attr:[state.name]=\"state.value\"></div>", new { name, value = "value" }));
        }
        [Theory]
        [InlineData(0x1FFFE)]
        [InlineData(0x1FFFF)]
        [InlineData(0x10FFFE)]
        [InlineData(0x10FFFF)]
        public void RejectsSupplementaryUnicodeNoncharactersInDynamicAttributeNames(int codePoint) {
            // Verify that the renderer rejects supplementary Unicode noncharacters in dynamic attribute names.
            var name = char.ConvertFromUtf32(codePoint);

            Assert.Throws<XTemplateException>(() => Render("<div x-attr:[state.name]=\"state.value\"></div>", new { name, value = "value" }));
        }
        [Fact]
        public void AcceptsOrdinarySupplementaryUnicodeDynamicAttributeNames() {
            // Verify that the renderer accepts ordinary supplementary Unicode dynamic attribute names.
            var name = char.ConvertFromUtf32(0x1F600);

            var html = Render("<div x-attr:[state.name]=\"state.value\"></div>", new { name, value = "value" });

            Assert.Equal($"<div {name}=\"value\"></div>", html);
        }
        [Theory]
        [InlineData(0x1FFFE)]
        [InlineData(0x1FFFF)]
        [InlineData(0x10FFFE)]
        [InlineData(0x10FFFF)]
        public void RejectsSupplementaryUnicodeNoncharactersInBoundAttributeNames(int codePoint) {
            // Verify that the renderer rejects supplementary Unicode noncharacters in bound attribute names.
            var name = char.ConvertFromUtf32(codePoint);

            Assert.Throws<XTemplateException>(() => Render($"<div x-attr:{name}=\"state.value\"></div>", new { value = "value" }));
        }
        [Fact]
        public void RendersTruthyShowWithoutHiddenAttribute() {
            // Verify that the renderer renders truthy show without hidden attribute.
            var html = Render("<div x-show=\"true\"></div>");

            Assert.Equal("<div></div>", html);
        }
        [Fact]
        public void RejectsLiteralInlineStylesInsteadOfSerializingThem() {
            // Verify that the renderer rejects literal inline styles instead of serializing them.
            var exception = Assert.Throws<XTemplateException>(() => Render("<div style=\"color:red\"></div>"));

            Assert.Contains("Inline style attributes are not allowed by this XTemplate renderer.", exception.Message, StringComparison.Ordinal);
        }
        [Fact]
        public void RejectsInlineStylesFromEveryResolvedGenericAttributePath() {
            // Verify that the renderer rejects inline styles from every resolved generic attribute path.
            var bound = Assert.Throws<XTemplateException>(() => Render("<div x-attr:style=\"state.value\"></div>", new { value = "color:red" }));
            var spread = Assert.Throws<XTemplateException>(() => Render("<div x-attr=\"state.attributes\"></div>", new { attributes = new Dictionary<string, object?> { ["STYLE"] = "color:red" } }));
            var dynamic = Assert.Throws<XTemplateException>(() => Render("<div x-attr:[state.name]=\"state.value\"></div>", new { name = "Style", value = "color:red" }));
            var raw = Assert.Throws<XTemplateException>(() => Render("<div x-pre><span style=\"color:red\"></span></div>"));

            Assert.Contains("Inline style attributes are not allowed by this XTemplate renderer.", bound.Message, StringComparison.Ordinal);
            Assert.Contains("Inline style attributes are not allowed by this XTemplate renderer.", spread.Message, StringComparison.Ordinal);
            Assert.Contains("Inline style attributes are not allowed by this XTemplate renderer.", dynamic.Message, StringComparison.Ordinal);
            Assert.Contains("Inline style attributes are not allowed by this XTemplate renderer.", raw.Message, StringComparison.Ordinal);
        }
        [Fact]
        public void RendersInlineStylesFromEverySupportedPathWhenEnabled() {
            // Verify that the renderer renders inline styles from every supported path when enabled.
            Assert.Equal("<div style=\"color:red\"></div>", RenderAllowingStyles("<div style=\"color:red\"></div>"));
            Assert.Equal("<div style=\"color:red\"></div>",
                RenderAllowingStyles("<div x-attr:style=\"state.style\"></div>", new { style = "color:red" }));
            Assert.Equal("<div STYLE=\"color:red\"></div>",
                RenderAllowingStyles("<div x-attr=\"state.attributes\"></div>", new { attributes = new Dictionary<string, object?> { ["STYLE"] = "color:red" } }));
            Assert.Equal("<div Style=\"color:red\"></div>",
                RenderAllowingStyles("<div x-attr:[state.name]=\"state.value\"></div>", new { name = "Style", value = "color:red" }));
            Assert.Equal("<div><span style=\"color:red\"></span></div>", RenderAllowingStyles("<div x-pre><span style=\"color:red\"></span></div>"));
        }
        [Fact]
        public void RendersNamedStylesOnlyWhenStyleSerializationIsEnabled() {
            // Verify that the renderer renders named styles only when style serialization is enabled.
            Assert.Throws<XTemplateException>(() => Render("<div x-style:border=\"'1px solid red'\"></div>"));
            Assert.Equal("<div style=\"border:1px solid red\"></div>", RenderAllowingStyles("<div x-style:border=\"'1px solid red'\"></div>"));
            Assert.Equal("<div style=\"margin-top:8px;--accent-color:red\"></div>", RenderAllowingStyles("<div x-style:margin-top=\"state.margin\" x-style:--accent-color=\"state.accent\"></div>", new { margin = "8px", accent = "red" }));
        }
        [Fact]
        public void NamedStylesSupportScalarNullAndSourceOrderSemantics() {
            // Verify that named style bindings accept scalars, omit nulls, and apply declarations in source order.
            Assert.Equal("<div></div>", RenderAllowingStyles("<div x-style:border=\"state.border\"></div>", new { border = (string?)null }));
            Assert.Equal("<div style=\"border:blue;display:block\"></div>", RenderAllowingStyles("<div style=\"border:red;display:block\" x-style:border=\"state.border\"></div>", new { border = "blue" }));
            Assert.Equal("<div style=\"border:red;display:block\"></div>", RenderAllowingStyles("<div x-style:border=\"state.border\" style=\"border:red;display:block\"></div>", new { border = "blue" }));
            Assert.Equal("<div style=\"border:1\"></div>", RenderAllowingStyles("<div x-style:border=\"state.border\"></div>", new { border = 1 }));
            Assert.Equal("<div style=\"border:true\"></div>", RenderAllowingStyles("<div x-style:border=\"state.border\"></div>", new { border = true }));
        }
        [Fact]
        public void NamedStylesRejectObjectsAndRemainOpaqueInsideXPre() {
            // Verify that named styles reject objects and remain opaque inside xpre.
            Assert.Throws<XTemplateException>(() => RenderAllowingStyles("<div x-style:border=\"state.border\"></div>", new { border = new { value = "red" } }));
            Assert.Equal("<div><span x-style:border=\"'red'\"></span></div>", Render("<div x-pre><span x-style:border=\"'red'\"></span></div>"));
        }
        [Fact]
        public void NamedStylesRejectArraysAndKeepRuntimeImportantAsValueText() {
            // Verify that named styles reject arrays and keep runtime important as value text.
            Assert.Throws<XTemplateException>(() => RenderAllowingStyles("<div x-style:border=\"state.border\"></div>", new { border = new[] { "red" } }));
            Assert.Equal("<div style=\"display:none !important\"></div>", RenderAllowingStyles("<div x-style:display=\"state.display\"></div>", new { display = "none !important" }));
        }
        [Fact]
        public void WholeObjectStylesExpandIntoTheOrderedStructuredStyleMap() {
            // Verify that whole object styles expand into the ordered structured style map.
            var styles = new Dictionary<string, object?> {
                ["border"] = "1px solid red",
                ["margin-top"] = 8,
                ["--accent-color"] = "blue",
                ["display"] = true,
                ["visibility"] = null
            };

            Assert.Equal("<div style=\"border:1px solid red;margin-top:8;--accent-color:blue;display:true\"></div>", RenderAllowingStyles("<div x-style=\"state.styles\"></div>", new { styles }));
        }
        [Fact]
        public void WholeObjectStylesValidateSourcesMembersNamesAndNullSemantics() {
            // Verify that whole object styles validate sources members names and null semantics.
            Assert.Equal("<div></div>", Render("<div x-style=\"state.styles\"></div>", new { styles = new Dictionary<string, object?> { ["border"] = null } }));
            Assert.Throws<XTemplateException>(() => Render("<div x-style=\"state.styles\"></div>", new { styles = (object?)null }));
            Assert.Throws<XTemplateException>(() => Render("<div x-style=\"state.styles\"></div>", new { styles = new[] { "red" } }));
            Assert.Throws<XTemplateException>(() => Render("<div x-style=\"state.styles\"></div>", new { styles = "red" }));
            Assert.Throws<XTemplateException>(() => Render("<div x-style=\"state.styles\"></div>", new { styles = new Dictionary<string, object?> { ["border"] = new { value = "red" } } }));
            Assert.Throws<XTemplateException>(() => Render("<div x-style=\"state.styles\"></div>", new { styles = new Dictionary<string, object?> { ["border"] = new[] { "red" } } }));
            Assert.Throws<XTemplateException>(() => Render("<div x-style=\"state.styles\"></div>", new { styles = new Dictionary<string, object?> { ["margin.top"] = "red" } }));
        }
        [Fact]
        public void WholeObjectStylesFollowSourceOrderAndStylePolicy() {
            // Verify that whole object styles follow source order and style policy.
            var styles = new Dictionary<string, object?> { ["border"] = "blue" };

            Assert.Equal("<div style=\"border:blue\"></div>", RenderAllowingStyles("<div style=\"border:red\" x-style=\"state.styles\"></div>", new { styles }));
            Assert.Equal("<div style=\"border:red\"></div>", RenderAllowingStyles("<div x-style=\"state.styles\" style=\"border:red\"></div>", new { styles }));
            Assert.Equal("<div style=\"border:blue\"></div>", RenderAllowingStyles("<div x-style=\"state.styles\" x-style:border=\"state.border\"></div>", new { styles, border = "blue" }));
            Assert.Equal("<div style=\"border:red\"></div>", RenderAllowingStyles("<div x-style:border=\"state.border\" x-style=\"state.styles\"></div>", new { styles = new Dictionary<string, object?> { ["border"] = "red" }, border = "blue" }));
            Assert.Throws<XTemplateException>(() => Render("<div x-style=\"state.styles\"></div>", new { styles }));
            Assert.Equal("<div></div>", Render("<div x-style=\"state.styles\"></div>", new { styles = new Dictionary<string, object?> { ["border"] = null } }));
            Assert.Equal("<div><span x-style=\"state.styles\"></span></div>", Render("<div x-pre><span x-style=\"state.styles\"></span></div>", new { styles }));
        }
        [Fact]
        public void EnforcesStylePolicyRecursivelyForRawContent() {
            // Verify that the renderer enforces style policy recursively for raw content.
            const string template = "<div x-pre><section><article><span STYLE=\"color:red\"></span></article></section></div>";

            Assert.Throws<XTemplateException>(() => Render(template));
            Assert.Equal("<div><section><article><span STYLE=\"color:red\"></span></article></section></div>", RenderAllowingStyles(template));
        }
        [Fact]
        public void RejectsForbiddenElementsEvenInsideRawContent() {
            // Verify that the renderer rejects forbidden elements even inside raw content.
            foreach (var template in new[] { "<style></style>", "<script></script>", "<div><style></style></div>", "<div x-pre><style></style></div>", "<div x-pre><script></script></div>" }) {
                var exception = Assert.Throws<XTemplateException>(() => Render(template));
                Assert.Contains("not allowed in an XTemplate", exception.Message);
                Assert.True(exception.Offset >= 0);
            }
        }
        [Fact]
        public void AllowsStyleAndScriptElementsOnlyWhenTheirIndependentOptionsAreEnabled() {
            // Verify that the renderer allows style and script elements only when their independent options are enabled.
            var styles = new XTemplateRendererOptions { AllowStyleElements = true };
            var scripts = new XTemplateRendererOptions { AllowScriptElements = true };
            var both = new XTemplateRendererOptions { AllowStyleElements = true, AllowScriptElements = true };

            Assert.Equal("<style>.x{}</style>", Render("<style>.x{}</style>", options: styles));
            Assert.Equal("<style></style>", Render("<style></style>", options: styles));
            Assert.Throws<XTemplateException>(() => Render("<script>alert(1)</script>", options: styles));
            Assert.Equal("<script>alert(1)</script>", Render("<script>alert(1)</script>", options: scripts));
            Assert.Equal("<script></script>", Render("<script></script>", options: scripts));
            Assert.Throws<XTemplateException>(() => Render("<style>.x{}</style>", options: scripts));
            Assert.Equal("<style>.x{}</style><script>alert(1)</script>", Render("<style>.x{}</style><script>alert(1)</script>", options: both));
        }
        [Fact]
        public void RejectsSelfClosingEnabledRawTextElements() {
            // Verify that the renderer rejects self closing enabled raw text elements.
            var styles = new XTemplateRendererOptions { AllowStyleElements = true };
            var scripts = new XTemplateRendererOptions { AllowScriptElements = true };

            foreach (var (template, name, options) in new[] {
                ("<script />", "script", scripts),
                ("<style />", "style", styles),
                ("<script x-html=\"state.code\" />", "script", scripts),
                ("<style x-html=\"state.css\" />", "style", styles)
            }) {
                var exception = Assert.Throws<XTemplateException>(() => Render(template, new { code = "alert(1)", css = ".x{}" }, options: options));

                Assert.Contains($"Element <{name}> cannot be self-closing", exception.Message);
                Assert.Equal(0, exception.Offset);
            }
        }
        [Fact]
        public void KeepsStyleElementAndStyleAttributePoliciesIndependent() {
            // Verify that the renderer keeps style element and style attribute policies independent.
            var elements = new XTemplateRendererOptions { AllowStyleElements = true };
            var attributes = new XTemplateRendererOptions { AllowStyleAttributes = true };

            Assert.Equal("<style>.x{}</style>", Render("<style>.x{}</style>", options: elements));
            Assert.Throws<XTemplateException>(() => Render("<div style=\"color:red\"></div>", options: elements));
            Assert.Equal("<div style=\"color:red\"></div>", Render("<div style=\"color:red\"></div>", options: attributes));
            Assert.Throws<XTemplateException>(() => Render("<style>.x{}</style>", options: attributes));
            Assert.Throws<XTemplateException>(() => Render("<style style=\"display:none\"></style>", options: elements));
        }
        [Fact]
        public void RendersEnabledStyleAndScriptBodiesAsLiteralRawText() {
            // Verify that the renderer renders enabled style and script bodies as literal raw text.
            var options = new XTemplateRendererOptions { AllowStyleElements = true, AllowScriptElements = true };
            var script = "<script>\nif (a < b) {\n    const value = \"{{ state.value }}\";\n}\n</script>";
            var style = "<style>\n.x::before { content:\"{{ state.value }} <div>\"; }\n</style>";

            Assert.Equal(script, Render(script, new { value = "changed" }, options: options));
            Assert.Equal(style, Render(style, new { value = "changed" }, options: options));
        }
        [Fact]
        public void AppliesStructuralDirectivesToEnabledRawTextElements() {
            // Verify that the renderer applies structural directives to enabled raw text elements.
            var options = new XTemplateRendererOptions { AllowStyleElements = true, AllowScriptElements = true };

            Assert.Equal("<style>.x{}</style>", Render("<style x-if=\"state.enabled\">.x{}</style>", new { enabled = true }, options: options));
            Assert.Equal(string.Empty, Render("<style x-if=\"state.enabled\">.x{}</style>", new { enabled = false }, options: options));
            Assert.Equal("<script>const value = '{{ state.value }}';</script>", Render("<script x-if=\"state.enabled\">const value = '{{ state.value }}';</script>", new { enabled = true, value = "changed" }, options: options));
            Assert.Equal(string.Empty, Render("<script x-if=\"state.enabled\">alert(1)</script>", new { enabled = false }, options: options));
        }
        [Fact]
        public void AppliesElementPolicyInsideXPreAndMatchesTagsCaseInsensitively() {
            // Verify that the renderer applies element policy inside xpre and matches tags case-insensitively.
            var styles = new XTemplateRendererOptions { AllowStyleElements = true };
            var scripts = new XTemplateRendererOptions { AllowScriptElements = true };

            Assert.Throws<XTemplateException>(() => Render("<div x-pre><style>.x{}</style></div>"));
            Assert.Throws<XTemplateException>(() => Render("<div x-pre><script>alert(1)</script></div>"));
            Assert.Equal("<div><style>.x{}</style></div>", Render("<div x-pre><style>.x{}</style></div>", options: styles));
            Assert.Equal("<div><script>alert(1)</script></div>", Render("<div x-pre><script>alert(1)</script></div>", options: scripts));
            Assert.Equal("<style>.x{}</style>", Render("<STYLE>.x{}</STYLE>", options: styles));
            Assert.Equal("<script>alert(1)</script>", Render("<SCRIPT>alert(1)</SCRIPT>", options: scripts));
        }
        [Theory]
        [InlineData("<style></style>", 0)]
        [InlineData("<script></script>", 0)]
        [InlineData("<div><style></style></div>", 5)]
        public void RejectsDisabledElementsAtTheirSourceOffset(string template, int offset) {
            // Verify that the renderer rejects disabled elements at their source offset.
            var exception = Assert.Throws<XTemplateException>(() => Render(template));

            Assert.Equal(offset, exception.Offset);
        }
        [Fact]
        public void RendersOnlyTheSelectedConditionalBranch() {
            // Verify that the renderer renders only the selected conditional branch.
            var template = "<div x-if=\"state.value == 1\">One</div><div x-elseif=\"state.value == 2\">Two</div><div x-else>Other</div>";

            Assert.Equal("<div>Two</div>", Render(template, new { value = 2 }));
            Assert.Equal("<div>Other</div>", Render(template, new { value = 3 }));
        }
        [Fact]
        public void RejectsInvalidConditionalChainsAndConflictingStructuralDirectives() {
            // Verify that the renderer rejects invalid conditional chains and conflicting structural directives.
            Assert.Throws<XTemplateException>(() => Render("<div x-else>Other</div>"));
            Assert.Throws<XTemplateException>(() => Render("<div x-if=\"true\"></div><span></span><div x-elseif=\"true\"></div>"));
            Assert.Throws<XTemplateException>(() => Render("<div x-if=\"true\" x-for=\"item in state.items\"></div>", new { items = Array.Empty<object>() }));
        }
        [Fact]
        public void RendersLoopsWithScopeAndNestedVariables() {
            // Verify that the renderer renders loops with scope and nested variables.
            var state = new { groups = new[] { new { items = new[] { new { name = "A" }, new { name = "B" } } }, new { items = new[] { new { name = "C" } } } } };
            var html = Render("<div x-for=\"group in state.groups\"><span x-for=\"(item,index) in group.items\">{{ index }}:{{ item.name }}</span></div>", state);

            Assert.Equal("<div><span>0:A</span><span>1:B</span></div><div><span>0:C</span></div>", html);
        }
        [Fact]
        public void NormalizesNumbersStringsAndObjectsForLoops() {
            // Verify that the renderer normalizes numbers strings and objects for loops.
            var dictionary = new Dictionary<string, object?> { ["one"] = 1, ["two"] = 2 };
            var html = Render("<i x-for=\"n in state.number\">{{ n }}</i><b x-for=\"c in state.text\">{{ c }}</b><em x-for=\"key in state.values\">{{ key }}</em>", new { number = 3, text = "A😀", values = dictionary });

            Assert.Equal("<i>1</i><i>2</i><i>3</i><b>A</b><b>😀</b><em>one</em><em>two</em>", html);
        }
        [Fact]
        public void TreatsNullLoopSourcesAsEmptyCollections() {
            // Verify that the renderer treats null loop sources as empty collections.
            var html = Render("<ul><li x-for=\"item in state.items\">{{ item }}</li></ul>", new { items = (object?)null });

            Assert.Equal("<ul></ul>", html);
        }
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        [InlineData(-1)]
        [InlineData(1.5)]
        public void RejectsInvalidLoopCollectionSources(object items) {
            // Verify that the renderer rejects invalid loop collection sources.
            var exception = Assert.Throws<XTemplateException>(() => Render("<i x-for=\"item in state.items\">{{ item }}</i>", new { items }));

            Assert.Contains("XTemplate collection source", exception.Message, StringComparison.Ordinal);
        }
        [Fact]
        public void SuppressesBrowserOnlyDirectivesAndKey() {
            // Verify that the renderer suppresses browser only directives and key.
            var html = Render("<button x-on:click=\"save\" x-prop:value=\"state.value\" x-once x-for=\"item in state.items\" x-key=\"id\">{{ item.id }}</button>", new { value = "x", items = new[] { new { id = 1 }, new { id = 2 } } });

            Assert.Equal("<button>1</button><button>2</button>", html);
        }
        [Theory]
        [InlineData("id")]
        [InlineData("id,href")]
        [InlineData(" \t id , href, _path2 \uFEFF")]
        public void RendersFlatAndRecursiveKeyedLoopsWithoutKeyAttributes(string fields) {
            // Verify that the renderer renders flat and recursive keyed loops without key attributes.
            var state = new { items = new[] { new { label = "Root", children = new[] { new { label = "Child" } } } } };

            var flat = Render($"<li x-for=\"item in state.items\" x-key=\"{fields}\">{{{{ item.label }}}}</li>", state);
            var recursive = Render($"<li x-recursive=\"item in state.items\" x-key=\"{fields}\" x-recursive-wrapper=\"ul\">{{{{ item.label }}}}</li>", state);

            Assert.Equal("<li>Root</li>", flat);
            Assert.Equal("<li>Root<ul><li>Child</li></ul></li>", recursive);
        }
        [Theory]
        [InlineData(null)]
        [InlineData("")]
        [InlineData("id,")]
        [InlineData(",href")]
        [InlineData("id,,href")]
        [InlineData("id, ,href")]
        [InlineData("item.id")]
        [InlineData("id || href")]
        [InlineData("id,getKey()")]
        [InlineData("id,[href]")]
        [InlineData("id,\u0085href")]
        public void RejectsMalformedKeyListsAtTheDirectiveOffset(string? fields) {
            // Verify that the renderer rejects malformed key lists at the directive offset.
            var key = fields == null ? "x-key" : $"x-key=\"{fields}\"";
            foreach (var directive in new[] { "x-for", "x-recursive" }) {
                var template = $"<li {directive}=\"item in state.items\" {key}></li>";
                var exception = Assert.Throws<XTemplateException>(() => Render(template));

                Assert.Contains("XTemplate member names", exception.Message, StringComparison.Ordinal);
                Assert.Equal(template.IndexOf("x-key", StringComparison.Ordinal), exception.Offset);
            }
        }
        [Fact]
        public void RejectsKeyFieldsWithoutALoop() {
            // Verify that the renderer rejects key fields without aloop.
            var exception = Assert.Throws<XTemplateException>(() => Render("<li x-if=\"true\" x-key=\"id,href\"></li>"));

            Assert.Contains("'x-key' requires x-for or x-recursive", exception.Message, StringComparison.Ordinal);
        }
        [Fact]
        public void AcceptsAndSuppressesWholeObjectPropertyBinding() {
            // Verify that the renderer accepts and suppresses whole object property binding.
            var html = Render("<x-grid x-prop=\"state.props\"></x-grid>", new { props = new { title = "Grid", count = 2 } });

            Assert.Equal("<x-grid></x-grid>", html);
        }
        [Fact]
        public void PreservesSerializableAttributesWhenSuppressingWholeObjectPropertyBinding() {
            // Verify that the renderer preserves serializable attributes when suppressing whole object property binding.
            var html = Render("<x-grid id=\"main\" x-prop=\"state.props\"></x-grid>", new { props = new { title = "Grid" } });

            Assert.Equal("<x-grid id=\"main\"></x-grid>", html);
        }
        [Fact]
        public void SuppressesWholeObjectNamedAndDynamicPropertyBindings() {
            // Verify that the renderer suppresses whole object named and dynamic property bindings.
            var named = Render("<x-grid x-prop=\"state.props\" x-prop:value=\"state.value\"></x-grid>", new { props = new { title = "Grid" }, value = "value" });
            var dynamic = Render("<x-grid x-prop=\"state.props\" x-prop:[state.name]=\"state.value\"></x-grid>", new { props = new { title = "Grid" }, name = "value", value = "value" });

            Assert.Equal("<x-grid></x-grid>", named);
            Assert.Equal("<x-grid></x-grid>", dynamic);
        }
        [Fact]
        public void RejectsMalformedWholeObjectPropertyBindingExpression() {
            // Verify that the renderer rejects malformed whole object property binding expression.
            Assert.Throws<XTemplateException>(() => Render("<x-grid x-prop=\"state.\"></x-grid>"));
        }
        [Theory]
        [InlineData("<x-grid x-prop></x-grid>")]
        [InlineData("<x-grid x-prop=\"\"></x-grid>")]
        public void RejectsMissingWholeObjectPropertyBindingExpression(string template) {
            // Verify that the renderer rejects missing whole object property binding expression.
            Assert.Throws<XTemplateException>(() => Render(template));
        }
        [Theory]
        [InlineData("<div>{{ state.value }}</div>", "<div>value</div>")]
        [InlineData("<div x-text=\"state.value\">child</div>", null)]
        [InlineData("<div x-html=\"state.value\">child</div>", null)]
        [InlineData("<div>{{ state.value }}</span>", null)]
        public void ReportsMalformedTemplates(string template, string? expected) {
            // Verify that the renderer reports malformed templates.
            if (expected != null) Assert.Equal(expected, Render(template, new { value = "value" }));
            else Assert.Throws<XTemplateException>(() => Render(template, new { value = "value" }));
        }
        [Fact]
        public void RendersTransformerPipelinesUsingTheConfiguredLocale() {
            // Verify that the renderer renders transformer pipelines using the configured locale.
            var state = new { price = 1234.5 };

            Assert.Equal("<p>1.234,50</p>", Render("<p>{{ state.price | number(2) }}</p>", state, "es-ES"));
            Assert.Equal("<div data-price=\"1.234,50\"></div>", Render("<div x-attr:data-price=\"state.price | number(2)\"></div>", state, "es-ES"));
            Assert.Equal("<p>1,234.50</p>", Render("<p>{{ state.price | number(2) }}</p>", state));
        }
        [Fact]
        public void RendersSlugThroughInterpolationAndAttributeBinding() {
            // Verify that the renderer renders slug through interpolation and attribute binding.
            var state = new { title = "Crème brûlée" };

            Assert.Equal("<p>creme-brulee</p>", Render("<p>{{ state.title | slug }}</p>", state));
            Assert.Equal("<a href=\"/articles/creme-brulee\">Crème brûlée</a>", Render("<a x-attr:href=\"'/articles/' + (state.title | slug)\">{{ state.title }}</a>", state));
        }
        [Fact]
        public void RendersStringifyThroughSafeTextInterpolation() {
            // Verify that the renderer renders stringify through safe text interpolation.
            var state = new { metadata = new { active = true, label = "<Admin>" }, missing = (object?)null };

            Assert.Equal("<td>{\"active\":true,\"label\":\"&lt;Admin&gt;\"}</td><td></td>",
                Render("<td>{{ state.metadata | stringify }}</td><td>{{ state.missing | stringify }}</td>", state));
        }
        [Fact]
        public void RendersPredicateTransformerResultsThroughNormalDirectiveAndScalarSemantics() {
            // Verify that the renderer renders predicate transformer results through normal directive and scalar semantics.
            Assert.Equal("<span>Languages</span>", Render("<span x-if=\"state.type | endsWith('_i18n')\">Languages</span>", new { type = "field_i18n" }));
            Assert.Equal(string.Empty, Render("<span x-if=\"state.type | endsWith('_i18n')\">Languages</span>", new { type = "field" }));
            Assert.Equal("<div></div>", Render("<div x-show=\"state.name | startsWith('A')\"></div>", new { name = "Ada" }));
            Assert.Equal("<div style=\"display:none\"></div>", RenderAllowingStyles("<div x-show=\"state.name | startsWith('A')\"></div>", new { name = "Bea" }));
            Assert.Equal("<div class=\"match\"></div>", Render("<div x-class:match=\"state.code | contains('-')\"></div>", new { code = "en-US" }));
            Assert.Equal("<p>true</p><p>false</p>", Render("<p>{{ state.match | endsWith('_i18n') }}</p><p>{{ state.noMatch | endsWith('_i18n') }}</p>", new { match = "field_i18n", noMatch = "field" }));
        }

        // methods private
        private static string Render(string template, object? state = null, string? locale = null, XTemplateRendererOptions? options = null) {
            // Render the fixture with explicit object access and any caller-supplied locale or options.
            return new XTemplateRenderer(new[] { new XTemplateReflectionObjectAdapter() }, locale, options).Render(template, state ?? new { });
        }
        private static string RenderAllowingStyles(string template, object? state = null) {
            // Render the fixture with inline style attributes enabled.
            return new XTemplateRenderer(new[] { new XTemplateReflectionObjectAdapter() },
                options: new XTemplateRendererOptions { AllowStyleAttributes = true }).Render(template, state ?? new { });
        }
        private static bool XTemplateTruthiness(object? value) {
            // Compute the expected truthiness of fixture values independently of the renderer.
            return value switch { null => false, bool boolean => boolean, double number => number != 0, int number => number != 0, string text => text.Length != 0, _ => true };
        }
        private static string Scalar(object? value) {
            // Format expected scalar output with invariant numbers and canonical boolean text.
            return value switch { null => string.Empty, bool boolean => boolean ? "true" : "false", double number => number == 0 ? "0" : number.ToString("R", System.Globalization.CultureInfo.InvariantCulture), int number => number.ToString(System.Globalization.CultureInfo.InvariantCulture), string text => text, _ => throw new InvalidOperationException() };
        }
    }
}
