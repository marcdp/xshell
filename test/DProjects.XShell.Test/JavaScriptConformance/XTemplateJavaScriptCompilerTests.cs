using DProjects.XShell.Services.XTemplate;

namespace DProjects.XShell.Test {

    // Checks generated JavaScript, dependency and slot metadata, and compile-time template diagnostics.
    public sealed class XTemplateJavaScriptCompilerTests {

        // methods
        [Theory]
        [InlineData("<style></style>", 0)]
        [InlineData("<script></script>", 0)]
        [InlineData("<div><style></style></div>", 5)]
        [InlineData("<div x-pre><style></style></div>", 11)]
        [InlineData("<div x-pre><script></script></div>", 11)]
        public void Compile_ForbiddenElements_ReportsSourceOffset(string template, int offset) {
            // Check that forbidden markup reports the offset of the offending tag.
            var exception = Assert.Throws<XTemplateException>(() => new XTemplateCompiler().Compile(template));
            Assert.Equal(offset, exception.Offset);
        }
        [Fact]
        public void CompilesExpressionsFromValidatedAstThroughSemanticHelpers() {
            // Verify that the compiler compiles expressions from validated ast through semantic helpers.
            var javascript = new XTemplateCompiler().Compile("<p>{{ state.user.name ?? 'Anonymous' }} {{ state.price + 1 | number(2) }}</p>");

            Assert.Contains("utils.expr.member(utils.expr.member(state, \"user\"), \"name\")", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.coalesce", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.add", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.transform", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.scalar", javascript, StringComparison.Ordinal);
            Assert.DoesNotContain("\"\" + (state", javascript, StringComparison.Ordinal);
        }
        [Fact]
        public void PreservesMemberCaseInDynamicAttributeNameExpressions() {
            // Verify that the compiler preserves member case in dynamic attribute name expressions.
            var javascript = new XTemplateCompiler().Compile("<div x-attr:[state.attributeName]=\"state.value\"></div>");

            Assert.Contains("utils.expr.dynamicArgument(utils.expr.member(state, \"attributeName\"), utils.expr.member(state, \"value\"))", javascript, StringComparison.Ordinal);
            Assert.DoesNotContain("utils.expr.member(state, \"attributename\")", javascript, StringComparison.Ordinal);
        }
        [Fact]
        public void PreservesMemberCaseInNestedDynamicDirectiveExpressions() {
            // Verify that the compiler preserves member case in nested dynamic directive expressions.
            var javascript = new XTemplateCompiler().Compile("<x-menu x-prop:[state.form.propertyName]=\"state.value\"></x-menu><div x-attr:[state.form.attributeName]=\"state.value\"></div>");

            Assert.Contains("utils.expr.dynamicProperty(utils.expr.member(utils.expr.member(state, \"form\"), \"propertyName\"), utils.expr.member(state, \"value\"))", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.dynamicArgument(utils.expr.member(utils.expr.member(state, \"form\"), \"attributeName\"), utils.expr.member(state, \"value\"))", javascript, StringComparison.Ordinal);
            Assert.DoesNotContain("\"propertyname\"", javascript, StringComparison.Ordinal);
            Assert.DoesNotContain("\"attributename\"", javascript, StringComparison.Ordinal);
        }
        [Fact]
        public void KeepsDirectiveMatchingCaseInsensitiveWhilePreservingDynamicExpressionCase() {
            // Verify that the compiler keeps directive matching case-insensitive while preserving dynamic expression case.
            var javascript = new XTemplateCompiler().Compile("<div X-ATTR:[state.attributeName]=\"state.value\"></div><x-menu X-PROP:[state.propertyName]=\"state.value\"></x-menu>");

            Assert.Contains("utils.expr.member(state, \"attributeName\")", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.member(state, \"propertyName\")", javascript, StringComparison.Ordinal);
        }
        [Fact]
        public void RetainsCaseInsensitiveDuplicateAttributeDetection() {
            // Verify that attributes whose names differ only by case are rejected as duplicates.
            Assert.Throws<InvalidOperationException>(() => new XTemplateCompiler().Compile("<div X-ATTR:title=\"state.first\" x-attr:title=\"state.second\"></div>"));
        }
        [Fact]
        public void CompilesLazyControlFlowAndTransformerArguments() {
            // Verify that the compiler compiles lazy control flow and transformer arguments.
            var javascript = new XTemplateCompiler().Compile("<div x-if=\"false && (1 / 0)\">{{ null | number(1 / 0) }}</div>");

            Assert.Contains("utils.expr.and(() => false, () => utils.expr.divide(1, 0))", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.transform(null, \"number\", () => [utils.expr.divide(1, 0)], i18n)", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.truthy", javascript, StringComparison.Ordinal);
        }
        [Fact]
        public void CompilesElseIfWithAPlaceholderAndPreviousMatchShortCircuit() {
            // Verify that the compiler compiles else if with aplaceholder and previous match short circuit.
            var javascript = new XTemplateCompiler().Compile("<div x-if=\"state.first\"></div><div x-elseif=\"state.second\"></div><div x-elseif=\"state.third\"></div><div x-else></div>");

            Assert.DoesNotContain("? []", javascript, StringComparison.Ordinal);
            Assert.Contains("(!_ifs.c1 && (_ifs.c1 = utils.expr.truthy(", javascript, StringComparison.Ordinal);
            Assert.Contains("{index: 1}", javascript, StringComparison.Ordinal);
            Assert.Contains("{index: 2}", javascript, StringComparison.Ordinal);
            Assert.Contains("{index: 3}", javascript, StringComparison.Ordinal);
            Assert.Contains("'x-elseif')", javascript, StringComparison.Ordinal);
            Assert.Contains("'x-else')", javascript, StringComparison.Ordinal);
        }
        [Fact]
        public void RejectsHostGlobalsAndUsesLexicalLoopScope() {
            // Verify that the compiler rejects host globals and uses lexical loop scope.
            Assert.Throws<XTemplateExpressionSyntaxException>(() => new XTemplateCompiler().Compile("<p>{{ window.location }}</p>"));

            var javascript = new XTemplateCompiler().Compile("<li x-for=\"item in state.items\">{{ item.name }}:{{ index }}</li>");
            Assert.Contains("utils.expr.collection(utils.expr.member(state, \"items\"))", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.member(item, \"name\")", javascript, StringComparison.Ordinal);
        }
        [Fact]
        public void CompilesExplicitRecursiveDepthAcrossItemAndDescendantExpressions() {
            // Verify that the compiler compiles explicit recursive depth across item and descendant expressions.
            const string template = "<article x-recursive=\"(item,index,indexAbsolute,depth) in state.items\" x-attr:data-depth=\"depth\" x-class:nested=\"depth > 0\" x-style:--depth=\"depth\"><span x-if=\"depth == item.depth\" x-text=\"depth\"></span><b>{{ depth }}</b><i x-for=\"value in item.values\">{{ depth }}:{{ value }}</i></article>";

            var javascript = new XTemplateCompiler().Compile(template);

            Assert.Contains("(_items, depth, wrapper, _counter)", javascript, StringComparison.Ordinal);
            Assert.Contains("let indexAbsolute = _counter.value++", javascript, StringComparison.Ordinal);
            Assert.Contains("func(utils.expr.member(item, \"children\"), depth + 1", javascript, StringComparison.Ordinal);
            Assert.Contains("\"data-depth\":depth", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.style(\"--depth\", depth)", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.greater(depth, 0)", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.equal(depth, utils.expr.member(item, \"depth\"))", javascript, StringComparison.Ordinal);
            Assert.Contains("(_items, indent, wrapper, _counter)", new XTemplateCompiler().Compile("<p x-recursive=\"(item,index,indexAbsolute,indent) in state.items\">{{ indent }}</p>"), StringComparison.Ordinal);
            Assert.Throws<XTemplateExpressionSyntaxException>(() => new XTemplateCompiler().Compile("<p>{{ indent }}</p>"));
            Assert.Throws<XTemplateExpressionSyntaxException>(() => new XTemplateCompiler().Compile("<p x-for=\"item in state.items\">{{ indent }}</p>"));

            var renamedCounter = new XTemplateCompiler().Compile("<p x-recursive=\"(_counter,index,absolute) in state.items\">{{ _counter.name }}:{{ indent }}</p>");
            Assert.Contains("(_items, indent, wrapper, _counter_)", renamedCounter, StringComparison.Ordinal);
            Assert.Contains("let absolute = _counter_.value++", renamedCounter, StringComparison.Ordinal);

            var indentDeclaration = Assert.Throws<InvalidOperationException>(() => new XTemplateCompiler().Compile("<p x-recursive=\"(item,index,indent) in state.items\"></p>"));
            Assert.Contains("'indent' must be declared in the fourth tuple position", indentDeclaration.Message, StringComparison.Ordinal);
            Assert.Throws<InvalidOperationException>(() => new XTemplateCompiler().Compile("<p x-recursive=\"(item,item) in state.items\"></p>"));
        }
        [Fact]
        public void CompilesDynamicElementNamesOnceInTheActiveScope() {
            // Verify that the compiler compiles dynamic element names once in the active scope.
            var javascript = new XTemplateCompiler().Compile("<div x-is=\"item.tag\" x-for=\"item in state.items\" href=\"details\">{{ item.label }}</div>");

            Assert.Contains("(_tag = utils.expr.elementTag(utils.expr.member(item, \"tag\"), \"div\"))", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.rewriteAttribute(_tag", javascript, StringComparison.Ordinal);
            Assert.Equal(1, javascript.Split("utils.expr.member(item, \"tag\")", StringSplitOptions.None).Length - 1);
            Assert.DoesNotContain("\"x-is\":", javascript, StringComparison.Ordinal);
        }
        [Fact]
        public void CompilesConditionalAndOnceDynamicTagsLazily() {
            // Verify that the compiler compiles conditional and once dynamic tags lazily.
            var conditional = new XTemplateCompiler().Compile("<div x-if=\"state.visible\" x-is=\"state.tag\"></div>");
            var once = new XTemplateCompiler().Compile("<div x-once x-is=\"state.tag\"></div>");

            Assert.Contains("? [utils.createVDOM((_tag = utils.expr.elementTag", conditional, StringComparison.Ordinal);
            Assert.Contains("(renderCount==0) ? [utils.createVDOM((_tag = utils.expr.elementTag", once, StringComparison.Ordinal);
            Assert.Contains(": [utils.createVDOM(\"div\", null, null, null, null, {once:true})]", once, StringComparison.Ordinal);
        }
        [Theory]
        [InlineData("<input x-is=\"state.tag\">")]
        [InlineData("<div x-is></div>")]
        public void RejectsUnsupportedDynamicElementDeclarations(string template) {
            // Verify that the compiler rejects unsupported dynamic element declarations.
            Assert.ThrowsAny<Exception>(() => new XTemplateCompiler().Compile(template));
        }
        [Fact]
        public void CompilesDynamicElementModelsWithGenericValueAndChangeBindings() {
            // Verify that the compiler compiles dynamic element models with generic value and change bindings.
            var javascript = new XTemplateCompiler().Compile("<div x-is=\"state.componentName\" x-model=\"state.value\"></div>");

            Assert.Contains("utils.expr.elementTag(utils.expr.member(state, \"componentName\"), \"div\")", javascript, StringComparison.Ordinal);
            Assert.Contains("{value:utils.expr.member(state, \"value\")}", javascript, StringComparison.Ordinal);
            Assert.Contains("'change.stop': (event) =>", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.getInputValue(event.target)", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.assign(state, [{kind:\"member\", name:\"value\"}], value)", javascript, StringComparison.Ordinal);
        }
        [Fact]
        public void CompilesInputModelModifierWithInputBindingOnly() {
            // Verify that the compiler compiles input model modifier with input binding only.
            var javascript = new XTemplateCompiler().Compile("<input x-model.input=\"state.value\">");

            Assert.Contains("'input.stop': (event) =>", javascript, StringComparison.Ordinal);
            Assert.DoesNotContain("'change.stop': (event) =>", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.getInputValue(event.target)", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.assign(state, [{kind:\"member\", name:\"value\"}], value)", javascript, StringComparison.Ordinal);
            Assert.Contains("invalidate();", javascript, StringComparison.Ordinal);
        }
        [Theory]
        [InlineData("<input x-model.input=\"state.value + 1\">")]
        [InlineData("<input x-model.foo=\"state.value\">")]
        [InlineData("<input x-model=\"state.value\" x-model.input=\"state.value\">")]
        public void RejectsInvalidInputModelDeclarations(string template) {
            // Verify that the compiler rejects invalid input model declarations.
            Assert.ThrowsAny<Exception>(() => new XTemplateCompiler().Compile(template));
        }
        [Fact]
        public void DynamicElementsDoNotBypassUnsupportedSelectMultipleModels() {
            // Verify that dynamic elements do not bypass unsupported select multiple models.
            Assert.Throws<InvalidOperationException>(() => new XTemplateCompiler().Compile("<select multiple x-is=\"state.tag\" x-model=\"state.value\"></select>"));
        }
        [Fact]
        public void CompilesModelWritesAndHiddenAttributeWithoutRawAssignments() {
            // Verify that the compiler compiles model writes and hidden attribute without raw assignments.
            var javascript = new XTemplateCompiler().Compile("<input type=\"radio\" value=\"a\" x-model=\"state.choice\"><div x-show=\"state.visible\"></div>");

            Assert.Contains("utils.expr.assign(state, [{kind:\"member\", name:\"choice\"}], value)", javascript, StringComparison.Ordinal);
            Assert.Contains("const modelValue = utils.expr.member(state, \"choice\"); return modelValue !== null && utils.expr.scalar(modelValue) === utils.expr.scalar(utils.expr.member(this.attrs, \"value\"))", javascript, StringComparison.Ordinal);
            Assert.DoesNotContain("state.choice = value", javascript, StringComparison.Ordinal);
        }
        [Theory]
        [InlineData("state.choice")]
        [InlineData("state.form.choice")]
        [InlineData("state.groups[state.index].choice")]
        public void CompilesRadioModelComparisonAndWriteBackForTheActualAssignableTarget(string model) {
            // Verify that the compiler compiles radio model comparison and write back for the actual assignable target.
            var javascript = new XTemplateCompiler().Compile($"<input type=\"radio\" value=\"a\" x-model=\"{model}\">");

            Assert.Contains("utils.expr.scalar", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.member(this.attrs, \"value\")", javascript, StringComparison.Ordinal);
            Assert.DoesNotContain("state.value", javascript, StringComparison.Ordinal);
        }
        [Fact]
        public void CompilesLiteralStylesAsStructuredStylesInsteadOfAttributes() {
            // Verify that the compiler compiles literal styles as structured styles instead of attributes.
            var javascript = new XTemplateCompiler().Compile("<div id=\"x\" title=\"y\" style=\" display : none ; width : 100% ; margin-top:8px; --my-value:123; background-image:url('/image?a=b:c;d=e') \" ></div>");

            Assert.Contains("[\"display\"]:{value:utils.rewriteStyleValue(\"none\"),priority:\"\"}", javascript, StringComparison.Ordinal);
            Assert.Contains("[\"width\"]:{value:utils.rewriteStyleValue(\"100%\"),priority:\"\"}", javascript, StringComparison.Ordinal);
            Assert.Contains("[\"margin-top\"]:{value:utils.rewriteStyleValue(\"8px\"),priority:\"\"}", javascript, StringComparison.Ordinal);
            Assert.Contains("[\"--my-value\"]:{value:utils.rewriteStyleValue(\"123\"),priority:\"\"}", javascript, StringComparison.Ordinal);
            Assert.Contains("[\"background-image\"]:{value:utils.rewriteStyleValue(", javascript, StringComparison.Ordinal);
            Assert.Contains("a=b:c;d=e", javascript, StringComparison.Ordinal);
            Assert.Contains("\"id\":utils.rewriteAttribute", javascript, StringComparison.Ordinal);
            Assert.Contains("\"title\":utils.rewriteAttribute", javascript, StringComparison.Ordinal);
            Assert.DoesNotContain("\"style\":utils.rewriteAttribute", javascript, StringComparison.Ordinal);
        }
        [Fact]
        public void CompilesNamedStylesIntoTheStructuredStylesArgument() {
            // Verify that the compiler compiles named styles into the structured styles argument.
            var javascript = new XTemplateCompiler().Compile("<div x-style:border=\"state.border\" x-style:margin-top=\"state.margin\" x-style:--accent-color=\"state.accent\"></div>");

            Assert.Contains("utils.expr.style(\"border\", utils.expr.member(state, \"border\"))", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.style(\"margin-top\", utils.expr.member(state, \"margin\"))", javascript, StringComparison.Ordinal);
            Assert.Contains("utils.expr.style(\"--accent-color\", utils.expr.member(state, \"accent\"))", javascript, StringComparison.Ordinal);
            Assert.DoesNotContain("\"border\":utils.expr", javascript, StringComparison.Ordinal);
            Assert.DoesNotContain("border:utils.expr", javascript, StringComparison.Ordinal);
            Assert.DoesNotContain("marginTop", javascript, StringComparison.Ordinal);
        }
        [Fact]
        public void CompilesWholeObjectStylesIntoTheStructuredStylesArgument() {
            // Verify that the compiler compiles whole object styles into the structured styles argument.
            var javascript = new XTemplateCompiler().Compile("<div x-style=\"state.styles\"></div>");

            Assert.Contains("...utils.expr.styles(utils.expr.member(state, \"styles\"))", javascript, StringComparison.Ordinal);
            Assert.DoesNotContain("utils.expr.attributes(utils.expr.member(state, \"styles\"))", javascript, StringComparison.Ordinal);
            Assert.DoesNotContain("utils.expr.properties(utils.expr.member(state, \"styles\"))", javascript, StringComparison.Ordinal);
        }
        [Fact]
        public void CompilesWholeObjectStylesInAttributeSourceOrder() {
            // Verify that the compiler compiles whole object styles in attribute source order.
            var javascript = new XTemplateCompiler().Compile("<div style=\"border:red\" x-style=\"state.styles\" x-style:border=\"state.border\"></div>");

            var literal = javascript.IndexOf("[\"border\"]:{value:utils.rewriteStyleValue(\"red\"),priority:\"\"}", StringComparison.Ordinal);
            var spread = javascript.IndexOf("utils.expr.styles(utils.expr.member(state, \"styles\"))", StringComparison.Ordinal);
            var named = javascript.IndexOf("utils.expr.style(\"border\", utils.expr.member(state, \"border\"))", StringComparison.Ordinal);

            Assert.True(literal >= 0 && literal < spread && spread < named);
        }
        [Theory]
        [InlineData("<div x-style></div>")]
        [InlineData("<div x-style:\"state.name\"=\"state.value\"></div>")]
        [InlineData("<div x-style:[state.name]=\"state.value\"></div>")]
        [InlineData("<div x-style:margin.top=\"state.value\"></div>")]
        public void RejectsInvalidNamedStyleBindings(string template) {
            // Verify that the compiler rejects invalid named style bindings.
            Assert.ThrowsAny<Exception>(() => new XTemplateCompiler().Compile(template));
        }
        [Fact]
        public void CompilesWholeObjectPropertiesIntoTheVNodePropertiesArgument() {
            // Verify that the compiler compiles whole object properties into the VNode properties argument.
            var javascript = new XTemplateCompiler().Compile("<x-grid x-prop=\"state.props\"></x-grid>");

            Assert.Contains("utils.createVDOM(\"x-grid\"", javascript, StringComparison.Ordinal);
            Assert.Contains("...utils.expr.properties(utils.expr.member(state, \"props\"))", javascript, StringComparison.Ordinal);
            Assert.DoesNotContain("utils.expr.attributes(utils.expr.member(state, \"props\"))", javascript, StringComparison.Ordinal);
        }
        [Fact]
        public void CompilesKebabCaseItemDefaultBindingToTheComponentProperty() {
            // Verify that the compiler compiles kebab case item default binding to the component property.
            var javascript = new XTemplateCompiler().Compile("<x-datafield x-prop:item-default=\"state.addressDefault\"></x-datafield>");

            Assert.Contains("itemDefault:utils.expr.member(state, \"addressDefault\")", javascript, StringComparison.Ordinal);
            Assert.DoesNotContain("item-default", javascript, StringComparison.Ordinal);
        }
        [Fact]
        public void CompilesImportantAndEmptyLiteralStyles() {
            // Verify that the compiler compiles important and empty literal styles.
            var important = new XTemplateCompiler().Compile("<div style=\"display:none !important\"></div>");
            var empty = new XTemplateCompiler().Compile("<div style=\"\"></div>");

            Assert.Contains("[\"display\"]:{value:utils.rewriteStyleValue(\"none\"),priority:\"important\"}", important, StringComparison.Ordinal);
            Assert.Contains("utils.createVDOM(\"div\", null, null, {}, null, {index:0})", empty, StringComparison.Ordinal);
        }
        [Theory]
        [InlineData("<div style=\"display\"></div>")]
        [InlineData("<div style=\"display:\"></div>")]
        [InlineData("<div style=\"display:url('x'\"></div>")]
        [InlineData("<div style=\"display:'x\"></div>")]
        public void RejectsMalformedLiteralStyles(string template) {
            // Verify that the compiler rejects malformed literal styles.
            var exception = Assert.Throws<XTemplateException>(() => new XTemplateCompiler().Compile(template));

            Assert.Contains("Invalid style declaration", exception.Message, StringComparison.Ordinal);
        }
        [Fact]
        public void RejectsStaticallyNamedGenericStyleBindings() {
            // Verify that the compiler rejects statically named generic style bindings.
            var exception = Assert.Throws<XTemplateException>(() => new XTemplateCompiler().Compile("<div x-attr:style=\"state.value\"></div>"));

            Assert.Contains("cannot target 'style'", exception.Message, StringComparison.Ordinal);
        }
        [Fact]
        public void RejectsInlineStylesInsideRawPreformattedContent() {
            // Verify that the compiler rejects inline styles inside raw preformatted content.
            Assert.Throws<XTemplateException>(() => new XTemplateCompiler().Compile("<div x-pre><span style=\"display:none\"></span></div>"));
        }
        [Fact]
        public void CollectsDeterministicCustomElementDependenciesWithStructuralScopes() {
            // Verify that the compiler collects deterministic custom element dependencies with structural scopes.
            var result = new XTemplateCompiler().CompileArtifact("<div><x-button></x-button><x-button x-if=\"state.visible\"></x-button><span></span><x-datafield x-for=\"item in state.items\"></x-datafield></div>");

            Assert.NotEmpty(result.RenderJavaScript);
            Assert.Equal(new[] { "component:x-button", "component:x-datafield" }, result.Dependencies.Select(dependency => dependency.Resource));
            Assert.Single(result.Dependencies[0].AncestorPaths);
            Assert.Equal(new[] { "div" }, result.Dependencies[0].AncestorPaths[0]);
        }
        [Fact]
        public void RecordsLazyDependencyScopesWithoutSuppressingStaticSlotMetadata() {
            // Verify that the compiler records lazy dependency scopes without suppressing static slot metadata.
            var result = new XTemplateCompiler().CompileArtifact("<x-lazy><x-heavy-component></x-heavy-component><slot name=\"details\"></slot></x-lazy>");

            Assert.Equal(new[] { "component:x-lazy", "component:x-heavy-component" }, result.Dependencies.Select(dependency => dependency.Resource));
            Assert.Empty(result.Dependencies[0].AncestorPaths[0]);
            Assert.Equal(new[] { "x-lazy" }, result.Dependencies[1].AncestorPaths[0]);
            Assert.Equal(new[] { "details" }, result.Slots);
        }
        [Fact]
        public void CollectsOnlyActualUniqueStaticSlotDeclarations() {
            // Verify that the compiler collects only actual unique static slot declarations.
            var result = new XTemplateCompiler().CompileArtifact("<slot></slot><slot name=\"footer\"></slot><slot name=\"footer\"></slot><div slot=\"cancel\"></div><slot name=\"cancel\" x-if=\"state.visible\"></slot>");

            Assert.Equal(new[] { "", "footer", "cancel" }, result.Slots);
        }
        [Fact]
        public void DynamicTagsPreserveMetadataFromAuthoredSlotsOnly() {
            // Verify that dynamic tags preserve metadata from authored slots only.
            var result = new XTemplateCompiler().CompileArtifact("<slot name=\"header\" x-is=\"state.slotTag\"></slot><div x-is=\"state.elementTag\"></div>");

            Assert.Equal(new[] { "header" }, result.Slots);
        }
        [Fact]
        public void TreatsXPreChildrenAsOpaqueForMetadata() {
            // Verify that the compiler treats xpre children as opaque for metadata.
            var result = new XTemplateCompiler().CompileArtifact("<x-visible></x-visible><div x-pre><x-fake></x-fake><slot name=\"fake\"></slot></div>");

            Assert.Equal(new[] { "component:x-visible" }, result.Dependencies.Select(dependency => dependency.Resource));
            Assert.Empty(result.Slots);
        }
        [Theory]
        [InlineData("<slot x-attr:name=\"state.slot\"></slot>")]
        [InlineData("<slot x-attr:[state.attribute]=\"state.slot\"></slot>")]
        [InlineData("<slot x-attr=\"state.attributes\"></slot>")]
        public void RejectsDynamicSlotNames(string template) {
            // Verify that the compiler rejects dynamic slot names.
            var exception = Assert.Throws<InvalidOperationException>(() => new XTemplateCompiler().CompileArtifact(template));

            Assert.Contains("Slot names must be declared statically", exception.Message, StringComparison.Ordinal);
        }
        [Fact]
        public void CompilesUrlBearingAttributesThroughTheAttributeRewriterWithStaticSiblingAttributes() {
            // Verify that the compiler compiles URL bearing attributes through the attribute rewriter with static sibling attributes.
            var javascript = new XTemplateCompiler().Compile("<a href=\"details\"></a><img src=\"images/a.png\"><input type=\"image\" src=\"send.png\">");

            Assert.Contains("\"href\":utils.rewriteAttribute(\"a\", {\"href\":\"details\"}", javascript, StringComparison.Ordinal);
            Assert.Contains("\"src\":utils.rewriteAttribute(\"img\", {\"src\":\"images/a.png\"}", javascript, StringComparison.Ordinal);
            Assert.Contains("\"src\":utils.rewriteAttribute(\"input\", {\"type\":\"image\",\"src\":\"send.png\"}", javascript, StringComparison.Ordinal);
        }
        [Theory]
        [InlineData("x-if", "x-elseif")]
        [InlineData("x-if", "x-else")]
        [InlineData("x-if", "x-for")]
        [InlineData("x-if", "x-recursive")]
        [InlineData("x-if", "x-once")]
        [InlineData("x-elseif", "x-else")]
        [InlineData("x-elseif", "x-for")]
        [InlineData("x-elseif", "x-recursive")]
        [InlineData("x-elseif", "x-once")]
        [InlineData("x-else", "x-for")]
        [InlineData("x-else", "x-recursive")]
        [InlineData("x-else", "x-once")]
        [InlineData("x-for", "x-recursive")]
        [InlineData("x-for", "x-once")]
        [InlineData("x-recursive", "x-once")]
        public void RejectsEveryPrimaryStructuralDirectiveCombination(string first, string second) {
            // Verify that the compiler rejects every primary structural directive combination.
            var exception = Assert.Throws<InvalidOperationException>(() => new XTemplateCompiler().Compile($"<div {Attribute(first)} {Attribute(second)}></div>"));

            Assert.Contains("more than one primary structural directive", exception.Message, StringComparison.Ordinal);
            Assert.Contains($"'{first}'", exception.Message, StringComparison.Ordinal);
            Assert.Contains($"'{second}'", exception.Message, StringComparison.Ordinal);
        }
        [Theory]
        [InlineData("x-if", "x-for")]
        [InlineData("x-once", "x-recursive")]
        public void RejectsPrimaryStructuralDirectivesIndependentlyOfAttributeOrder(string first, string second) {
            // Verify that the compiler rejects primary structural directives independently of attribute order.
            var compiler = new XTemplateCompiler();
            var firstException = Assert.Throws<InvalidOperationException>(() => compiler.Compile($"<div {Attribute(first)} {Attribute(second)}></div>"));
            var secondException = Assert.Throws<InvalidOperationException>(() => compiler.Compile($"<div {Attribute(second)} {Attribute(first)}></div>"));

            Assert.Equal(firstException.Message, secondException.Message);
        }
        [Fact]
        public void AllowsPrimaryStructuralDirectivesWithAuxiliaryAndNonStructuralDirectives() {
            // Verify that the compiler allows primary structural directives with auxiliary and non structural directives.
            var compiler = new XTemplateCompiler();

            Assert.NotEmpty(compiler.Compile("<div x-if=\"state.visible\" x-show=\"state.enabled\"></div>"));
            Assert.NotEmpty(compiler.Compile("<div x-for=\"item in state.items\" x-key=\"id\" x-class:selected=\"item.selected\"></div>"));
            Assert.NotEmpty(compiler.Compile("<div x-recursive=\"item in state.items\" x-key=\"id\" x-recursive-wrapper=\"ul\"></div>"));
            Assert.NotEmpty(compiler.Compile("<div x-once x-class:ready=\"state.ready\"></div>"));
        }
        [Theory]
        [InlineData("id")]
        [InlineData("id,href")]
        [InlineData(" \t id , href, _path2 \uFEFF")]
        public void CompilesKeyFieldsOnBothLoopTypes(string fields) {
            // Verify that the compiler compiles key fields on both loop types.
            var compiler = new XTemplateCompiler();
            foreach (var directive in new[] { "x-for", "x-recursive" }) {
                var javascript = compiler.Compile($"<li {directive}=\"item in state.items\" x-key=\"{fields}\">{{{{ item.label }}}}</li>");

                Assert.Contains("forType:'key'", javascript, StringComparison.Ordinal);
            }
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
        public void RejectsInvalidKeyFieldsAtTheDirectiveOffset(string? fields) {
            // Verify that the compiler rejects invalid key fields at the directive offset.
            var compiler = new XTemplateCompiler();
            var key = fields == null ? "x-key" : $"x-key=\"{fields}\"";
            foreach (var directive in new[] { "x-for", "x-recursive" }) {
                var template = $"<li {directive}=\"item in state.items\" {key}></li>";
                var exception = Assert.Throws<InvalidOperationException>(() => compiler.Compile(template));

                Assert.Contains("XTemplate member names", exception.Message, StringComparison.Ordinal);
                Assert.Contains($"template offset {template.IndexOf("x-key", StringComparison.Ordinal)}.", exception.Message, StringComparison.Ordinal);
            }
        }
        [Fact]
        public void RejectsKeyFieldsWithoutALoop() {
            // Verify that the compiler rejects key fields without aloop.
            var exception = Assert.Throws<InvalidOperationException>(() => new XTemplateCompiler().Compile("<li x-if=\"true\" x-key=\"id,href\"></li>"));

            Assert.Contains("'x-key' requires 'x-for' or 'x-recursive'", exception.Message, StringComparison.Ordinal);
        }
        [Theory]
        [InlineData("<div x-elseif=\"state.a\"></div>", "x-elseif")]
        [InlineData("<div x-else></div>", "x-else")]
        [InlineData("<div x-if=\"state.a\"></div><span></span><div x-elseif=\"state.b\"></div>", "x-elseif")]
        [InlineData("<div x-if=\"state.a\"></div><span></span><div x-else></div>", "x-else")]
        [InlineData("<div x-if=\"state.a\"></div><div x-else></div><div x-elseif=\"state.b\"></div>", "x-elseif")]
        [InlineData("<div x-if=\"state.a\"></div><div x-else></div><div x-else></div>", "x-else")]
        [InlineData("<div x-if=\"state.a\"></div><div x-for=\"item in state.items\"></div><div x-elseif=\"state.b\"></div>", "x-elseif")]
        [InlineData("<div x-if=\"state.a\"></div><div x-once></div><div x-else></div>", "x-else")]
        [InlineData("<div x-if=\"state.a\"></div>text<div x-else></div>", "x-else")]
        public void RejectsInvalidConditionalChains(string template, string directive) {
            // Verify that the compiler rejects invalid conditional chains.
            var exception = Assert.Throws<InvalidOperationException>(() => new XTemplateCompiler().Compile(template));

            Assert.Contains($"Directive '{directive}'", exception.Message, StringComparison.Ordinal);
        }
        [Theory]
        [InlineData("<div x-if=\"state.a\"></div><div x-elseif=\"state.b\"></div><div x-else></div>")]
        [InlineData("<div x-if=\"state.a\"></div><div x-if=\"state.b\"></div>")]
        [InlineData("<div x-if=\"state.a\"></div><div x-elseif=\"state.b\"></div><div x-if=\"state.c\"></div><div x-else></div>")]
        [InlineData("<div x-if=\"state.a\"></div>\n<!-- formatting -->\n<div x-elseif=\"state.b\"></div>\n<div x-else></div>")]
        [InlineData("<div x-if=\"state.outer\"><span x-if=\"state.innerA\"></span><span x-elseif=\"state.innerB\"></span><span x-else></span></div><div x-else></div>")]
        public void AllowsValidConditionalChains(string template) {
            // Verify that the compiler allows valid conditional chains.
            Assert.NotEmpty(new XTemplateCompiler().Compile(template));
        }

        // methods private
        private static string Attribute(string directive) {
            // Build a valid attribute for the directive so the test can isolate the selected validation rule.
            return directive switch {
                "x-if" or "x-elseif" => $"{directive}=\"state.visible\"",
                "x-for" or "x-recursive" => $"{directive}=\"item in state.items\"",
                "x-else" or "x-once" => directive,
                _ => throw new ArgumentOutOfRangeException(nameof(directive))
            };
        }
    }
}
