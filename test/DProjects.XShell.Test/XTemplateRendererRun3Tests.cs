using System.Collections;
using DProjects.XShell.Services.XTemplate;

namespace DProjects.XShell.Test {

    // Checks recursive server rendering, including traversal order, scope variables, and collection handling.
    public sealed class XTemplateRendererRun3Tests {

        // inner classes
        private sealed class ReadOnlyMap : IReadOnlyDictionary<string, object?> {
            private readonly Dictionary<string, object?> _values;

            public ReadOnlyMap(Dictionary<string, object?> values) {
                _values = values;
            }

            public object? this[string key] => _values[key];
            public IEnumerable<string> Keys => _values.Keys;
            public IEnumerable<object?> Values => _values.Values;
            public int Count => _values.Count;

            public bool ContainsKey(string key) {
                // Delegate key lookup to the backing dictionary so the fixture exposes read-only map behavior.
                return _values.ContainsKey(key);
            }
            public bool TryGetValue(string key, out object? value) {
                // Resolve an identifier from the values exposed to the current scope.
                return _values.TryGetValue(key, out value);
            }
            public IEnumerator<KeyValuePair<string, object?>> GetEnumerator() {
                // Expose the fixture values through the requested enumeration interface.
                return _values.GetEnumerator();
            }
            IEnumerator IEnumerable.GetEnumerator() {
                // Expose the fixture values through the requested enumeration interface.
                return GetEnumerator();
            }
        }
        private sealed record Node(string name, Node[] children);
        private sealed record DepthNode(string name, int depth, string[] values, DepthNode[] children);
        private sealed record Menu(int id, string label, string href, Menu[] children);

        // methods
        [Fact]
        public void RendersRecursiveItemsWithDepthFirstScopeAndWrapper() {
            // Verify that the renderer renders recursive items with depth first scope and wrapper.
            var state = new {
                items = new[] {
                    new Node("Root", new[] { new Node("Leaf", Array.Empty<Node>()) }),
                    new Node("Other", Array.Empty<Node>())
                }
            };
            var html = Render("<ul><li x-recursive=\"(item,index,indexAbsolute) in state.items\" x-recursive-wrapper=\"ul\">{{ indent }}:{{ index }}:{{ indexAbsolute }}:{{ item.name }}</li></ul>", state);

            Assert.Equal("<ul><li>0:0:0:Root<ul><li>1:0:1:Leaf</li></ul></li><li>0:1:2:Other</li></ul>", html);
        }
        [Fact]
        public void RendersRecursiveItemsWithDepthFirstTraversalAndRecursiveLocals() {
            // Verify that the renderer renders recursive items with depth first traversal and recursive locals.
            var state = new {
                items = new[] {
                    new Node("A", new[] { new Node("A1", Array.Empty<Node>()), new Node("A2", Array.Empty<Node>()) }),
                    new Node("B", new[] { new Node("B1", Array.Empty<Node>()) })
                }
            };
            var html = Render("<ul><li x-recursive=\"(item,index,indexAbsolute) in state.items\" x-recursive-wrapper=\"ul\">{{ item.name }}:{{ index }}:{{ indexAbsolute }}:{{ indent }}</li></ul>", state);

            Assert.Equal("<ul><li>A:0:0:0<ul><li>A1:0:1:1</li><li>A2:1:2:1</li></ul></li><li>B:1:3:0<ul><li>B1:0:4:1</li></ul></li></ul>", html);
        }
        [Fact]
        public void ContinuesAbsoluteRecursiveIndexAfterReturningFromDeeperBranch() {
            // Verify that the renderer continues absolute recursive index after returning from deeper branch.
            var state = new {
                items = new[] {
                    new Node("A", new[] { new Node("A1", new[] { new Node("A1a", Array.Empty<Node>()) }), new Node("A2", Array.Empty<Node>()) }),
                    new Node("B", Array.Empty<Node>())
                }
            };
            var html = Render("<span x-recursive=\"(item,index,indexAbsolute) in state.items\" x-recursive-wrapper=\"div\">{{ item.name }}={{ index }}={{ indexAbsolute }}={{ indent }}</span>", state);

            Assert.Equal("<span>A=0=0=0<div><span>A1=0=1=1<div><span>A1a=0=2=2</span></div></span><span>A2=1=3=1</span></div></span><span>B=1=4=0</span>", html);
        }
        [Fact]
        public void MakesExplicitRecursiveDepthAvailableAcrossExpressionContextsAndNestedLoops() {
            // Verify that the renderer makes explicit recursive depth available across expression contexts and nested loops.
            var state = new {
                trees = new[] {
                    new DepthNode("A", 0, ["a"], [new DepthNode("A1", 1, ["b", "c"], [new DepthNode("A1a", 2, [], [])])]),
                    new DepthNode("B", 0, [], [])
                },
                other = new[] { new DepthNode("Other", 0, ["z"], []) }
            };
            const string template = "<article x-recursive=\"(item,index,indexAbsolute,depth) in state.trees\" x-attr:data-depth=\"depth\" x-class:nested=\"depth > 0\" x-style:--depth=\"depth\"><span x-if=\"depth == item.depth\" x-text=\"depth\"></span><b>{{ depth }}:{{ index }}:{{ indexAbsolute }}:{{ item.name }}</b><i x-for=\"value in item.values\">{{ depth }}-{{ value }}</i></article><section x-recursive=\"item in state.other\" x-attr:data-depth=\"indent\">{{ item.name }}:{{ indent }}</section>";
            var renderer = new XTemplateRenderer(new[] { new XTemplateReflectionObjectAdapter() }, options: new XTemplateRendererOptions { AllowStyleAttributes = true });

            var html = renderer.Render(template, state);

            Assert.Equal("<article data-depth=\"0\" style=\"--depth:0\"><span>0</span><b>0:0:0:A</b><i>0-a</i><article data-depth=\"1\" class=\"nested\" style=\"--depth:1\"><span>1</span><b>1:0:1:A1</b><i>1-b</i><i>1-c</i><article data-depth=\"2\" class=\"nested\" style=\"--depth:2\"><span>2</span><b>2:0:2:A1a</b></article></article></article><article data-depth=\"0\" style=\"--depth:0\"><span>0</span><b>0:1:3:B</b></article><section data-depth=\"0\">Other:0</section>", html);
        }
        [Fact]
        public void RendersNoRecursiveChildrenForNullCollection() {
            // Verify that the renderer renders no recursive children for null collection.
            var html = Render("<li x-recursive=\"item in state.items\">{{ item.label }}</li>", new { items = new[] { new { label = "Root", children = (object?)null } } });

            Assert.Equal("<li>Root</li>", html);
        }
        [Fact]
        public void TreatsNullRecursiveRootSourcesAsEmptyCollections() {
            // Verify that the renderer treats null recursive root sources as empty collections.
            var html = Render("<ul><li x-recursive=\"item in state.items\">{{ item.label }}</li></ul>", new { items = (object?)null });

            Assert.Equal("<ul></ul>", html);
        }
        [Fact]
        public void RendersNoRecursiveChildrenForEmptyCollection() {
            // Verify that the renderer renders no recursive children for empty collection.
            var html = Render("<li x-recursive=\"item in state.items\">{{ item.label }}</li>", new { items = new[] { new { label = "Root", children = (object?)Array.Empty<object>() } } });

            Assert.Equal("<li>Root</li>", html);
        }
        [Fact]
        public void UsesObjectSemanticsForRecursiveReadOnlyDictionaryChildren() {
            // Verify that the renderer uses object semantics for recursive read only dictionary children.
            var children = new ReadOnlyMap(new Dictionary<string, object?> { ["Child"] = null });
            var state = new { items = new[] { new { label = "Root", children = (object?)children } } };

            var html = Render("<li x-recursive=\"item in state.items\">{{ item.label ?? item }}</li>", state);

            Assert.Equal("<li>Root<li>Child</li></li>", html);
        }
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        [InlineData(-1)]
        [InlineData(1.5)]
        public void RejectsInvalidRecursiveChildCollections(object children) {
            // Verify that the renderer rejects invalid recursive child collections.
            var exception = Assert.Throws<XTemplateException>(() => Render("<li x-recursive=\"item in state.items\">{{ item.label }}</li>", new { items = new[] { new { label = "Root", children = (object?)children } } }));

            Assert.IsType<XTemplateException>(exception);
        }
        [Fact]
        public void ExpandsNonNegativeIntegerRecursiveChildCollections() {
            // Verify that the renderer expands non negative integer recursive child collections.
            var html = Render("<li x-recursive=\"(item,index) in state.items\">{{ index }}</li>", new { items = new[] { new { label = "Root", children = (object?)3 } } });

            Assert.Equal("<li>0<li>0</li><li>1</li><li>2</li></li>", html);
        }
        [Fact]
        public void ValidatesRecursiveSyntaxWrapperAndKeyUse() {
            // Verify that the renderer validates recursive syntax wrapper and key use.
            Assert.Throws<XTemplateException>(() => Render("<li x-recursive=\"(item,index,absolute,depth,extra) in state.items\"></li>", new { items = Array.Empty<object>() }));
            var indent = Assert.Throws<XTemplateException>(() => Render("<li x-recursive=\"(item,index,indent) in state.items\"></li>", new { items = Array.Empty<object>() }));
            Assert.Contains("'indent' must be declared in the fourth tuple position", indent.Message, StringComparison.Ordinal);
            Assert.Equal("<li>0</li>", Render("<li x-recursive=\"(item,index,indexAbsolute,depth) in state.items\">{{ depth }}</li>", new { items = new[] { new { children = Array.Empty<object>() } } }));
            Assert.Equal("<li>0</li>", Render("<li x-recursive=\"(item,index,indexAbsolute,indent) in state.items\">{{ indent }}</li>", new { items = new[] { new { children = Array.Empty<object>() } } }));
            Assert.Throws<XTemplateException>(() => Render("<li x-recursive=\"(item,item) in state.items\"></li>", new { items = Array.Empty<object>() }));
            Assert.Throws<XTemplateException>(() => Render("<li x-recursive-wrapper=\"ul\"></li>"));
            Assert.Throws<XTemplateException>(() => Render("<li x-key=\"id\"></li>"));
            Assert.Equal("<li>A</li>", Render("<li x-recursive=\"item in state.items\" x-key=\"id\">{{ item.name }}</li>", new { items = new[] { new { id = 1, name = "A", children = Array.Empty<object>() } } }));
        }
        [Fact]
        public void SerializesInputModelValuesWithoutClientBehavior() {
            // Verify that the renderer serializes input model values without client behavior.
            var state = new { name = "M<&\"'", count = 4, enabled = true, disabled = false, choice = "b" };
            var html = Render("<input x-model=\"state.name\"><input type=\"number\" x-model=\"state.count\"><input type=\"checkbox\" x-model=\"state.enabled\"><input type=\"checkbox\" x-model=\"state.disabled\"><input type=\"radio\" value=\"a\" x-model=\"state.choice\"><input type=\"radio\" value=\"b\" x-model=\"state.choice\">", state);

            Assert.Equal("<input value=\"M&lt;&amp;&quot;&#39;\"><input type=\"number\" value=\"4\"><input type=\"checkbox\" checked><input type=\"checkbox\"><input type=\"radio\" value=\"a\"><input type=\"radio\" value=\"b\" checked>", html);
        }
        [Fact]
        public void InputModelModifierPreservesServerModelInitialization() {
            // Verify that input model modifier preserves server model initialization.
            Assert.Equal("<input value=\"live\">", Render("<input x-model.input=\"state.query\">", new { query = "live" }));
            Assert.Equal("<x-field></x-field>", Render("<div x-is=\"state.tag\" x-model.input=\"state.value\"></div>", new { tag = "x-field", value = "live" }));
        }
        [Fact]
        public void RadioModelUsesScalarComparisonAndDoesNotSelectNull() {
            // Verify that radio model uses scalar comparison and does not select null.
            Assert.Equal("<input type=\"radio\" value=\"1\" checked>", Render("<input type=\"radio\" value=\"1\" x-model=\"state.choice\">", new { choice = 1 }));
            Assert.Equal("<input type=\"radio\" value=\"true\" checked>", Render("<input type=\"radio\" value=\"true\" x-model=\"state.choice\">", new { choice = true }));
            Assert.Equal("<input type=\"radio\" value=\"\">", Render("<input type=\"radio\" value=\"\" x-model=\"state.choice\">", new { choice = (object?)null }));
        }
        [Fact]
        public void RadioModelUsesResolvedDynamicValueAndNestedTarget() {
            // Verify that radio model uses resolved dynamic value and nested target.
            var html = Render("<input type=\"radio\" x-attr:value=\"state.radioValue\" x-model=\"state.form.choice\">", new { radioValue = 1, form = new { choice = "1" } });

            Assert.Equal("<input type=\"radio\" value=\"1\" checked>", html);
        }
        [Fact]
        public void RejectsInvalidAndAmbiguousModelCases() {
            // Verify that the renderer rejects invalid and ambiguous model cases.
            Assert.Throws<XTemplateException>(() => Render("<input x-model=\"state.a + state.b\">", new { a = 1, b = 2 }));
            Assert.Throws<XTemplateException>(() => Render("<input x-model.input=\"state.a + state.b\">", new { a = 1, b = 2 }));
            Assert.Throws<XTemplateException>(() => Render("<input x-model.foo=\"state.a\">", new { a = 1 }));
            Assert.Throws<XTemplateException>(() => Render("<input x-model=\"state.a\" x-model.input=\"state.a\">", new { a = 1 }));
            Assert.Throws<XTemplateException>(() => Render("<select multiple x-model=\"state.value\"><option value=\"a\">A</option></select>", new { value = "a" }));
            Assert.Throws<XTemplateException>(() => Render("<select multiple x-is=\"state.tag\" x-model=\"state.value\"></select>", new { tag = "x-datafield", value = "a" }));
        }
        [Theory]
        [InlineData("a", "<select><option value=\"a\" selected>A</option><option value=\"b\">B</option><option value=\"c\">C</option></select>")]
        [InlineData("b", "<select><option value=\"a\">A</option><option value=\"b\" selected>B</option><option value=\"c\">C</option></select>")]
        [InlineData("c", "<select><option value=\"a\">A</option><option value=\"b\">B</option><option value=\"c\" selected>C</option></select>")]
        public void SelectModelMarksTheMatchingExplicitValueOption(string value, string expected) {
            // Verify that select model marks the matching explicit value option.
            var html = Render("<select x-model=\"state.value\"><option value=\"a\">A</option><option value=\"b\">B</option><option value=\"c\">C</option></select>", new { value });

            Assert.Equal(expected, html);
        }
        [Fact]
        public void SelectModelNormalizesOptionsAndPreservesOptionMarkup() {
            // Verify that select model normalizes options and preserves option markup.
            var html = Render("<select id=\"choices\" x-model=\"state.value\"><option value=\"1\" selected data-id=\"first\">One</option><option class=\"choice\" selected data-id=\"second\"><span>Two</span> &amp; more</option><option value=\"3\" selected>Three</option></select>", new { value = "Two & more" });

            Assert.Equal("<select id=\"choices\"><option value=\"1\" data-id=\"first\">One</option><option class=\"choice\" selected data-id=\"second\"><span>Two</span> &amp; more</option><option value=\"3\">Three</option></select>", html);
        }
        [Fact]
        public void SelectModelUsesScalarConversionAndLeavesNoMatchUnselected() {
            // Verify that select model uses scalar conversion and leaves no match unselected.
            Assert.Equal("<select><option value=\"1\">One</option><option value=\"2\" selected>Two</option></select>", Render("<select x-model=\"state.value\"><option value=\"1\">One</option><option value=\"2\">Two</option></select>", new { value = 2 }));
            Assert.Equal("<select><option value=\"a\">A</option><option value=\"b\">B</option></select>", Render("<select x-model=\"state.value\"><option value=\"a\" selected>A</option><option value=\"b\">B</option></select>", new { value = "missing" }));
        }
        [Fact]
        public void PreservesPreformattedChildMarkupAndEvaluatesOutsideIt() {
            // Verify that the renderer preserves preformatted child markup and evaluates outside it.
            var html = Render("<div x-pre>{{ state.name }}<span x-if=\"state.visible\">Test</span><!-- note --></div><p>{{ state.name }}</p>", new { name = "Ada", visible = true });

            Assert.Equal("<div>{{ state.name }}<span x-if=\"state.visible\">Test</span><!-- note --></div><p>Ada</p>", html);
        }
        [Fact]
        public void RejectsBrowserDomChildrenButSuppressesOtherBrowserDirectives() {
            // Verify that the renderer rejects browser DOM children but suppresses other browser directives.
            Assert.Throws<XTemplateException>(() => Render("<div x-children=\"state.node\"></div>", new { node = new object() }));
            Assert.Equal("<button>Save</button>", Render("<button x-on:click.stop=\"save\" x-prop:value=\"state.value\" x-once>Save</button>", new { value = "x" }));
        }
        [Theory]
        [InlineData("<button x-on:=\"save\"></button>")]
        [InlineData("<button x-on:click=\"\"></button>")]
        public void RejectsMalformedBrowserOnlyDirectives(string template) {
            // Verify that the renderer rejects malformed browser only directives.
            Assert.Throws<XTemplateException>(() => Render(template, new { value = "x" }));
        }
        [Fact]
        public void CombinesRecursiveBindingsWithoutDirectiveLeakage() {
            // Verify that the renderer combines recursive bindings without directive leakage.
            var state = new { visible = true, selectedId = 2, menu = new[] { new Menu(1, "One", "/one", new[] { new Menu(2, "Two", "/two", Array.Empty<Menu>()) }) } };
            var html = Render("<nav x-if=\"state.visible\"><ul><li x-recursive=\"(item,index,indexAbsolute) in state.menu\" x-recursive-wrapper=\"ul\" x-key=\"id\" x-class:selected=\"item.id == state.selectedId\"><a x-attr:href=\"item.href\">{{ item.label }}</a></li></ul></nav>", state);

            Assert.Equal("<nav><ul><li><a href=\"/one\">One</a><ul><li class=\"selected\"><a href=\"/two\">Two</a></li></ul></li></ul></nav>", html);
            Assert.DoesNotContain("x-", html, StringComparison.Ordinal);
        }
        [Fact]
        public void ResolvesDynamicElementNamesWithFallbackNormalizationAndBindings() {
            // Verify that the renderer resolves dynamic element names with fallback normalization and bindings.
            var state = new { tag = "X-Card", value = "hello", visible = true };

            var html = Render("<div x-is=\"state.tag\" x-if=\"state.visible\" x-attr:data-value=\"state.value\" x-class:active=\"true\"><span>{{ state.value }}</span></div><p x-is=\"state.missing\">fallback</p>", state);

            Assert.Equal("<x-card data-value=\"hello\" class=\"active\"><span>hello</span></x-card><p>fallback</p>", html);
            Assert.DoesNotContain("x-is", html, StringComparison.Ordinal);
        }
        [Fact]
        public void ResolvesDynamicElementNamesInForAndRecursiveScopes() {
            // Verify that the renderer resolves dynamic element names in for and recursive scopes.
            var state = new {
                items = new[] { new { tag = "section", label = "A" }, new { tag = "X-Card", label = "B" } },
                tree = new[] { new { tag = "article", label = "root", children = new[] { new { tag = "x-leaf", label = "child", children = Array.Empty<object>() } } } }
            };

            var html = Render("<div x-is=\"item.tag\" x-for=\"item in state.items\">{{ item.label }}</div><span x-is=\"item.tag\" x-recursive=\"item in state.tree\">{{ item.label }}</span>", state);

            Assert.Equal("<section>A</section><x-card>B</x-card><article>root<x-leaf>child</x-leaf></article>", html);
        }
        [Theory]
        [InlineData("")]
        [InlineData("1div")]
        [InlineData("a b")]
        [InlineData("script")]
        [InlineData("style")]
        [InlineData("input")]
        public void RejectsInvalidForbiddenAndVoidDynamicElementNames(string tag) {
            // Verify that the renderer rejects invalid forbidden and void dynamic element names.
            Assert.Throws<XTemplateException>(() => Render("<div x-is=\"state.tag\"></div>", new { tag }));
        }
        [Fact]
        public void RejectsNonStringDynamicNamesAndVoidHosts() {
            // Verify that the renderer rejects non string dynamic names and void hosts.
            Assert.Throws<XTemplateException>(() => Render("<div x-is=\"state.tag\"></div>", new { tag = 123 }));
            Assert.Throws<XTemplateException>(() => Render("<input x-is=\"state.tag\">", new { tag = "div" }));
        }
        [Fact]
        public void RendersDynamicElementModelsAfterResolvingTheElementName() {
            // Verify that the renderer renders dynamic element models after resolving the element name.
            var template = "<div x-is=\"state.tag\" x-model=\"state.value\"><option value=\"a\">A</option><option value=\"b\">B</option></div>";

            Assert.Equal("<select><option value=\"a\">A</option><option value=\"b\" selected>B</option></select>", Render(template, new { tag = "select", value = "b" }));
            Assert.Equal("<x-datafield><option value=\"a\">A</option><option value=\"b\">B</option></x-datafield>", Render(template, new { tag = "x-datafield", value = "b" }));
            Assert.Equal("<div><option value=\"a\">A</option><option value=\"b\">B</option></div>", Render(template, new { tag = (string?)null, value = "b" }));
        }
        [Theory]
        [InlineData("slot")]
        [InlineData("SLOT")]
        public void RejectsDynamicSlotsFromOrdinaryAuthoredElements(string tag) {
            // Verify that the renderer rejects dynamic slots from ordinary authored elements.
            var exception = Assert.Throws<XTemplateException>(() => Render("<div x-is=\"state.tag\" name=\"header\"></div>", new { tag }));

            Assert.Contains("cannot create an undeclared slot element", exception.Message, StringComparison.Ordinal);
        }
        [Theory]
        [InlineData("slot", "<slot name=\"header\"></slot>")]
        [InlineData("SLOT", "<slot name=\"header\"></slot>")]
        [InlineData("div", "<div name=\"header\"></div>")]
        [InlineData(null, "<slot name=\"header\"></slot>")]
        public void AllowsAuthoredSlotsToResolveToSupportedElements(string? tag, string expected) {
            // Verify that the renderer allows authored slots to resolve to supported elements.
            Assert.Equal(expected, Render("<slot name=\"header\" x-is=\"state.tag\"></slot>", new { tag }));
        }
        [Fact]
        public void KeepsDynamicDirectivesLiteralInsideXPre() {
            // Verify that the renderer keeps dynamic directives literal inside xpre.
            var html = Render("<div x-pre><span x-is=\"state.tag\">{{ state.value }}</span></div>", new { tag = "section", value = "changed" });

            Assert.Equal("<div><span x-is=\"state.tag\">{{ state.value }}</span></div>", html);
        }

        // methods private
        private static string Render(string template, object? state = null) {
            // Render the fixture with reflected object members available to template expressions.
            return new XTemplateRenderer(new[] { new XTemplateReflectionObjectAdapter() }).Render(template, state ?? new { });
        }
    }
}
