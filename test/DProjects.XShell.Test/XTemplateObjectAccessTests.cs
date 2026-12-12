using System.Collections;
using DProjects.XShell.Services.XTemplate;

namespace DProjects.XShell.Test {

    // Verifies which members X Templates can read from dictionaries and explicitly adapted objects.
    public sealed class XTemplateObjectAccessTests {

        // inner classes
        private sealed class SideEffectModel {
            private int _getterCalls;

            public int GetterCalls => _getterCalls;
            public string Dangerous { get { _getterCalls++; return "unsafe"; } }
        }
        private sealed class AttributeModel { }
        private sealed class AttributeModelAdapter : IXTemplateObjectAdapter {
            public bool CanAdapt(object value) {
                // Check whether this adapter can expose the value to template expressions.
                return value is AttributeModel;
            }
            public bool TryGetMember(object value, string name, out object? member) {
                // Resolve a named member through the supported object access contract.
                member = name switch { "active" => true, "featured" => true, _ => null };
                return member != null;
            }
            public IEnumerable<KeyValuePair<string, object?>> GetMembers(object value) {
                // Enumerate the members exposed to template expressions.
                yield return new("active", true);
                yield return new("featured", true);
            }
        }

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

        private sealed class AdaptedEnumerable : IEnumerable {
            public IEnumerator GetEnumerator() {
                // Expose the fixture values through the requested enumeration interface.
                return new[] { "collection-value" }.GetEnumerator();
            }
        }

        private sealed class AdaptedEnumerableAdapter : IXTemplateObjectAdapter {
            public bool CanAdapt(object value) {
                // Check whether this adapter can expose the value to template expressions.
                return value is AdaptedEnumerable;
            }
            public bool TryGetMember(object value, string name, out object? member) {
                // Resolve a named member through the supported object access contract.
                member = name switch { "name" => "adapted", "length" => "adapter-length", _ => null };
                return member != null;
            }
            public IEnumerable<KeyValuePair<string, object?>> GetMembers(object value) {
                // Enumerate the members exposed to template expressions.
                yield return new("name", "adapted");
                yield return new("length", "adapter-length");
            }
        }

        // methods
        [Fact]
        public void ExposesStringKeyDictionariesForSpreadsAndIteration() {
            // Verify that the X Template object access code exposes string key dictionaries for spreads and iteration.
            var state = new Dictionary<string, object?> {
                ["attributes"] = new Dictionary<string, object?> { ["title"] = "Hello", ["hidden"] = false },
                ["values"] = new Dictionary<string, object?> { ["beta"] = 2, ["alpha"] = 1 }
            };

            var renderer = new XTemplateRenderer();
            var template = "<div x-attr=\"state.attributes\"></div><i x-for=\"key in state.values\">{{ key }}</i>";
            var html = renderer.Render(template, state);

            Assert.Equal("<div title=\"Hello\"></div><i>beta</i><i>alpha</i>", html);
            Assert.Equal(html, renderer.Render(template, state));
        }
        [Fact]
        public void DoesNotReflectOrInvokePocoGettersByDefault() {
            // Verify that the X Template object access code does not reflect or invoke poco getters by default.
            var model = new SideEffectModel();
            var state = new Dictionary<string, object?> { ["model"] = model };
            var renderer = new XTemplateRenderer();

            Assert.Null(XTemplateExpressions.Evaluate("state.model.Dangerous", new XTemplateExpressionContext(new Dictionary<string, object?> { ["state"] = state })));
            var exception = Assert.Throws<XTemplateException>(() => renderer.Render("<i x-for=\"key in state.model\">{{ key }}</i>", state));

            Assert.Contains("not exposed to XTemplate", exception.Message, StringComparison.Ordinal);
            Assert.Equal(0, model.GetterCalls);
        }
        [Fact]
        public void UsesExplicitAdaptersForMembersAndObjectValuedAttributes() {
            // Verify that the X Template object access code uses explicit adapters for members and object valued attributes.
            var state = new Dictionary<string, object?> { ["model"] = new AttributeModel() };
            var renderer = new XTemplateRenderer(new[] { new AttributeModelAdapter() });

            var html = renderer.Render("<div x-attr:class=\"state.model\"></div><i x-for=\"key in state.model\">{{ key }}</i>", state);

            Assert.Equal("<div class=\"active featured\"></div><i>active</i><i>featured</i>", html);
        }
        [Fact]
        public void RejectsNonStringDictionaryKeys() {
            // Verify that the X Template object access code rejects non string dictionary keys.
            var state = new Dictionary<string, object?> { ["values"] = new Hashtable { [1] = "one" } };

            var exception = Assert.Throws<XTemplateException>(() => new XTemplateRenderer().Render("<i x-for=\"key in state.values\">{{ key }}</i>", state));

            Assert.Contains("must use string keys", exception.Message, StringComparison.Ordinal);
        }
        [Fact]
        public void UsesReadOnlyDictionaryMembersBeforeCollectionSemantics() {
            // Verify that the X Template object access code uses read only dictionary members before collection semantics.
            IReadOnlyDictionary<string, object?> map = new ReadOnlyMap(new Dictionary<string, object?> { ["name"] = "Ada" });
            var state = new Dictionary<string, object?> { ["map"] = map };
            var context = new XTemplateExpressionContext(new Dictionary<string, object?> { ["state"] = state });

            Assert.Equal("Ada", XTemplateExpressions.Evaluate("state.map.name", context));
            Assert.Null(XTemplateExpressions.Evaluate("state.map.missing", context));
        }
        [Fact]
        public void RendersReadOnlyDictionaryKeysBeforeCollectionSemantics() {
            // Verify that the X Template object access code renders read only dictionary keys before collection semantics.
            IReadOnlyDictionary<string, object?> map = new ReadOnlyMap(new Dictionary<string, object?> { ["name"] = "Ada", ["city"] = "Paris" });
            var state = new Dictionary<string, object?> { ["map"] = map };

            var html = new XTemplateRenderer().Render("<i x-for=\"key in state.map\">{{ key }}</i>", state);

            Assert.Equal("<i>name</i><i>city</i>", html);
        }
        [Fact]
        public void UsesExplicitAdapterBeforeCollectionSemanticsForEnumerableObjects() {
            // Verify that the X Template object access code uses explicit adapter before collection semantics for enumerable objects.
            var state = new Dictionary<string, object?> { ["model"] = new AdaptedEnumerable() };
            var context = new XTemplateExpressionContext(new Dictionary<string, object?> { ["state"] = state }, new[] { new AdaptedEnumerableAdapter() });

            Assert.Equal("adapted", XTemplateExpressions.Evaluate("state.model.name", context));
            Assert.Equal("adapter-length", XTemplateExpressions.Evaluate("state.model.length", context));
            Assert.Equal("adapted", XTemplateExpressions.Evaluate("state.model[\"name\"]", context));
        }
        [Fact]
        public void RendersExplicitAdapterMembersBeforeCollectionSemanticsForEnumerableObjects() {
            // Verify that the X Template object access code renders explicit adapter members before collection semantics for enumerable objects.
            var state = new Dictionary<string, object?> { ["model"] = new AdaptedEnumerable() };
            var renderer = new XTemplateRenderer(new[] { new AdaptedEnumerableAdapter() });

            var html = renderer.Render("<i x-for=\"key in state.model\">{{ key }}</i>", state);

            Assert.Equal("<i>name</i><i>length</i>", html);
        }
        [Fact]
        public void KeepsCollectionSemanticsForUnadaptedLists() {
            // Verify that the X Template object access code keeps collection semantics for unadapted lists.
            var state = new Dictionary<string, object?> { ["items"] = new[] { "first", "second" } };
            var context = new XTemplateExpressionContext(new Dictionary<string, object?> { ["state"] = state });

            Assert.Equal(2d, XTemplateExpressions.Evaluate("state.items.length", context));
            Assert.Equal("second", XTemplateExpressions.Evaluate("state.items[1]", context));
        }
        [Fact]
        public void RendersOrdinaryListsAsCollectionElements() {
            // Verify that the X Template object access code renders ordinary lists as collection elements.
            var state = new Dictionary<string, object?> { ["items"] = new[] { "first", "second" } };

            var html = new XTemplateRenderer().Render("<i x-for=\"item in state.items\">{{ item }}</i>", state);

            Assert.Equal("<i>first</i><i>second</i>", html);
        }
    }
}
