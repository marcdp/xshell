using System.Text;
using System.Text.Json;
using DProjects.XShell.Services.XTemplate;

namespace DProjects.XShell.Test {

    // Checks how compiled templates update the JavaScript DOM across events, style changes, and render transitions.
    public sealed class XTemplateDomRuntimeTests {

        // inner classes
        private sealed record EventModifierCase(string Template, object Event, bool InvokesHandler);

        // methods
        [Fact]
        public void DomRuntimeAppliesEventModifierFilters() {
            // Verify that DOM runtime applies event modifier filters.
            var cases = new[] {
                new EventModifierCase("<button x-on:click.alt=\"command\"></button>", new { altKey = true }, true),
                new EventModifierCase("<button x-on:click.alt=\"command\"></button>", new { altKey = false, altlKey = true }, false),
                new EventModifierCase("<button x-on:click.left=\"command\"></button>", new { button = 0 }, true),
                new EventModifierCase("<button x-on:click.left=\"command\"></button>", new { button = 1 }, false),
                new EventModifierCase("<button x-on:click.left=\"command\"></button>", new { button = 2 }, false),
                new EventModifierCase("<button x-on:click.middle=\"command\"></button>", new { button = 0 }, false),
                new EventModifierCase("<button x-on:click.middle=\"command\"></button>", new { button = 1 }, true),
                new EventModifierCase("<button x-on:click.middle=\"command\"></button>", new { button = 2 }, false),
                new EventModifierCase("<button x-on:click.right=\"command\"></button>", new { button = 0 }, false),
                new EventModifierCase("<button x-on:click.right=\"command\"></button>", new { button = 1 }, false),
                new EventModifierCase("<button x-on:click.right=\"command\"></button>", new { button = 2 }, true),
                new EventModifierCase("<button x-on:click.ctrl.left=\"command\"></button>", new { ctrlKey = true, button = 0 }, true),
                new EventModifierCase("<button x-on:click.ctrl.left=\"command\"></button>", new { ctrlKey = false, button = 0 }, false),
                new EventModifierCase("<button x-on:click.ctrl.left=\"command\"></button>", new { ctrlKey = true, button = 2 }, false),
                new EventModifierCase("<button x-on:click.alt.shift.right=\"command\"></button>", new { altKey = true, shiftKey = true, button = 2 }, true),
                new EventModifierCase("<button x-on:click.alt.shift.right=\"command\"></button>", new { altKey = false, shiftKey = true, button = 2 }, false)
            };

            Assert.Equal(cases.Select(@case => @case.InvokesHandler), ExecuteEventModifierFilters(cases));
        }
        [Fact]
        public void DomRuntimeNamedStylesUseStructuredBindingsAndRemoveNullValues() {
            // Verify that DOM runtime named styles use structured bindings and remove null values.
            using var result = JsonDocument.Parse(ExecuteNamedStyleRuntime());
            var root = result.RootElement;

            Assert.Equal("red", root.GetProperty("initial").GetProperty("border").GetProperty("value").GetString());
            Assert.Equal("8", root.GetProperty("initial").GetProperty("margin-top").GetProperty("value").GetString());
            Assert.Equal("blue", root.GetProperty("initial").GetProperty("--accent-color").GetProperty("value").GetString());
            Assert.False(root.GetProperty("updated").TryGetProperty("border", out _));
            Assert.Equal("kept", root.GetProperty("updated").GetProperty("external").GetProperty("value").GetString());
            Assert.Equal(new[] { "border", "margin-top", "--accent-color" }, root.GetProperty("initialSetCalls").EnumerateArray().Select(item => item.GetString()));
            Assert.Empty(root.GetProperty("setCalls").EnumerateArray());
            Assert.Equal(new[] { "border" }, root.GetProperty("removeCalls").EnumerateArray().Select(item => item.GetString()));
            Assert.False(root.GetProperty("attributes").TryGetProperty("style", out _));
            Assert.Equal(2, root.GetProperty("borderReads").GetInt32());
        }
        [Fact]
        public void DomRuntimeWholeObjectStylesUseStructuredBindingsAndRemoveNullValues() {
            // Verify that DOM runtime whole object styles use structured bindings and remove null values.
            using var result = JsonDocument.Parse(ExecuteWholeObjectStyleRuntime());
            var root = result.RootElement;

            Assert.Equal("red", root.GetProperty("initial").GetProperty("border").GetProperty("value").GetString());
            Assert.False(root.GetProperty("updated").TryGetProperty("border", out _));
            Assert.Equal("kept", root.GetProperty("updated").GetProperty("external").GetProperty("value").GetString());
            Assert.Equal(new[] { "border" }, root.GetProperty("initialSetCalls").EnumerateArray().Select(item => item.GetString()));
            Assert.Equal(new[] { "border" }, root.GetProperty("removeCalls").EnumerateArray().Select(item => item.GetString()));
            Assert.False(root.GetProperty("attributes").TryGetProperty("style", out _));
        }
        [Fact]
        public void DomRuntimeReconcilesNullCollectionTransitions() {
            // Verify that DOM runtime reconciles null collection transitions.
            using var result = JsonDocument.Parse(ExecuteNullCollectionTransitions());
            var root = result.RootElement;

            Assert.Equal(new[] { 0, 2, 0, 0 }, root.GetProperty("positional").EnumerateArray().Select(item => item.GetInt32()));
            Assert.Equal(new[] { 0, 2, 0, 0 }, root.GetProperty("keyed").EnumerateArray().Select(item => item.GetInt32()));
            Assert.Equal(new[] { 0, 1, 2, 1, 0 }, root.GetProperty("recursive").EnumerateArray().Select(item => item.GetInt32()));
        }
        [Fact]
        public void CompiledLoopsResolveKeyFieldsInOrderAndKeepUndefinedKeys() {
            // Verify that compiled loops resolve key fields in order and keep undefined keys.
            var compiler = new XTemplateCompiler();
            var flat = compiler.Compile("<li x-for=\"(item,index) in state.items\" x-key=\" id , href , path , command \">{{ item.label }}</li>");
            var recursive = compiler.Compile("<li x-recursive=\"(item,index,indexAbsolute,depth) in state.items\" x-key=\"id,href,path,command\" x-recursive-wrapper=\"ul\">{{ depth }}:{{ index }}:{{ indexAbsolute }}:{{ item.label }}</li>");
            var single = compiler.Compile("<li x-for=\"undefined in state.items\" x-key=\"id\">Single</li>");
            var runtimePath = Path.Combine(AppContext.BaseDirectory, "Resources", "DProjects.XShell", "xshell", "render-engines", "x.js");
            var modulePath = Path.Combine(Path.GetTempPath(), $"xtemplate-key-fields-{Guid.NewGuid():N}.mjs");
            try {
                // Run the compiled functions against the browser runtime's VDOM and member-access utilities.
                File.WriteAllText(modulePath, $$$"""
                    import assert from "node:assert/strict";
                    globalThis.HTMLElement = class {};
                    globalThis.CSSStyleSheet = class { replaceSync() {} };
                    globalThis.customElements = { get() {}, define() {} };
                    globalThis.window = { customElements: globalThis.customElements };
                    const { XTemplateRuntimeUtils } = await import({{{JsonSerializer.Serialize(new Uri(runtimePath).AbsoluteUri)}}});
                    const flat = {{{flat}}};
                    const recursive = {{{recursive}}};
                    const single = {{{single}}};
                    const render = (renderer, items) => renderer({items}, null, null, XTemplateRuntimeUtils, null, 0);
                    const keys = ([start, ...rest]) => {
                        const end = rest.pop();
                        assert.equal(start.children, "x-for-start");
                        assert.equal(end.children, "x-for-end");
                        assert.deepEqual([start.options.forType, end.options.forType], ["key", "key"]);
                        return rest.map(node => {
                            assert.ok(Object.hasOwn(node.options, "key"));
                            return node.options.key;
                        });
                    };

                    // Assert exact values and prove lookup short-circuits without reading a field twice.
                    let idReads = 0;
                    const items = [
                        { get id() { idReads++; return "first"; }, get href() { assert.fail("Read a lower-priority field"); } },
                        { href: "/missing-id" }, { id: "", href: "/empty-id" }, { id: undefined, href: "/undefined-id" },
                        { id: null, href: "", path: "/third" }, { command: "open" },
                        { id: 0, href: "/unused" }, { id: false, href: "/unused" }, { id: " ", href: "/unused" },
                        { label: "absent" }, { id: null, href: "", path: undefined }
                    ];
                    const expected = ["first", "/missing-id", "/empty-id", "/undefined-id", "/third", "open", 0, false, " ", undefined, undefined];
                    for (const renderer of [flat, recursive]) {
                        assert.deepEqual(keys(render(renderer, items)), expected);
                        assert.deepEqual(keys(render(renderer, [{}])), [undefined]);
                    }
                    assert.equal(idReads, 2);
                    assert.deepEqual(keys(render(single, [{ id: "one" }, { id: 0 }, { id: false }, { id: "" }, { id: null }, {}])),
                        ["one", 0, false, undefined, undefined, undefined]);

                    // Descendants use their own fields and keep their list region inside the wrapper.
                    const root = render(recursive, [{ id: "root", children: [{ href: "/child", label: "child", children: [{ path: "/grandchild", label: "grandchild" }] }, { label: "no key" }] }])[1];
                    assert.equal(root.options.key, "root");
                    const wrapper = root.children.find(node => node.tag === "ul");
                    assert.deepEqual(keys(wrapper.children), ["/child", undefined]);
                    const child = wrapper.children[1];
                    const missing = wrapper.children[2];
                    assert.equal(child.children.filter(node => node.tag === "#text").map(node => node.children).join(""), "1:0:1:child");
                    assert.equal(missing.children.filter(node => node.tag === "#text").map(node => node.children).join(""), "1:1:3:no key");
                    const grandchildWrapper = child.children.find(node => node.tag === "ul");
                    assert.deepEqual(keys(grandchildWrapper.children), ["/grandchild"]);
                    assert.equal(grandchildWrapper.children[1].children.filter(node => node.tag === "#text").map(node => node.children).join(""), "2:0:2:grandchild");
                    """);
                using var process = NodeTestRuntime.Start(modulePath);
                var error = process.StandardError.ReadToEnd();
                process.WaitForExit();
                Assert.True(process.ExitCode == 0, $"JavaScript key-field runtime failed:{Environment.NewLine}{error}");
            } finally {
                if (File.Exists(modulePath)) File.Delete(modulePath);
            }
        }
        [Fact]
        public void DomRuntimePreservesConditionalVNodePositionsAcrossTransitions() {
            // Verify that DOM runtime preserves conditional VNode positions across transitions.
            using var result = JsonDocument.Parse(ExecuteConditionalRuntime());
            var root = result.RootElement;
            var expected = new[] {
                new[] { "div:Ready", "#comment:x-elseif", "#comment:x-else" },
                new[] { "#comment:x-if", "div:Working", "#comment:x-else" },
                new[] { "#comment:x-if", "#comment:x-elseif", "div:Other" },
                new[] { "div:Ready", "#comment:x-elseif", "#comment:x-else" },
                new[] { "#comment:x-if", "#comment:x-elseif", "div:Other" },
                new[] { "#comment:x-if", "div:Working", "#comment:x-else" }
            };

            var readyVNodes = root.GetProperty("readyVNodes").EnumerateArray().Select(node => $"{node.GetProperty("tag").GetString()}:{node.GetProperty("label").GetString()}");
            Assert.Equal(expected[0], readyVNodes);

            var snapshots = root.GetProperty("snapshots").EnumerateArray().ToArray();
            Assert.Equal(expected.Length, snapshots.Length);
            for (var index = 0; index < expected.Length; index++) {
                var actual = snapshots[index].EnumerateArray().Select(node => $"{node.GetProperty("tag").GetString()}:{node.GetProperty("text").GetString()}");
                Assert.Equal(expected[index], actual);
            }

            Assert.Equal(new[] { 1, 2, 2, 1, 2, 2 }, root.GetProperty("statusReads").EnumerateArray().Select(item => item.GetInt32()));
        }

        // methods private
        private static bool[] ExecuteEventModifierFilters(IReadOnlyList<EventModifierCase> cases) {
            // Run each event fixture through the render engine and record whether the handler fires.
            var runtimePath = Path.Combine(AppContext.BaseDirectory, "Resources", "DProjects.XShell", "xshell", "render-engines", "x.js");
            var modulePath = Path.Combine(Path.GetTempPath(), $"xtemplate-event-modifiers-{Guid.NewGuid():N}.mjs");
            try {
                var runs = new StringBuilder("[");
                foreach (var @case in cases) {
                    if (runs.Length > 1) runs.Append(',');
                    runs.Append("{event:").Append(JsonSerializer.Serialize(@case.Event));
                    runs.Append(",renderer:").Append(new XTemplateCompiler().Compile(@case.Template));
                    runs.Append('}');
                }
                runs.Append(']');
                File.WriteAllText(modulePath, $$"""
                    class FakeFragment {
                        childNodes = [];
                        appendChild(child) { this.childNodes.push(child); return child; }
                        append(child) { this.appendChild(child); }
                        cloneNode(deep) {
                            const clone = new FakeFragment();
                            if (deep) clone.childNodes = this.childNodes.map(child => child.cloneNode(true));
                            return clone;
                        }
                        querySelectorAll() { return []; }
                    }
                    class FakeElement {
                        constructor(tag) { this.tagName = tag.toUpperCase(); this.localName = tag.toLowerCase(); this.listeners = {}; this.childNodes = []; this.innerHTML = ""; }
                        addEventListener(name, listener) { this.listeners[name] = listener; }
                        appendChild(child) {
                            if (child instanceof FakeFragment) this.childNodes.push(...child.childNodes);
                            else this.childNodes.push(child);
                            return child;
                        }
                        append(child) { this.appendChild(child); }
                        cloneNode(deep) {
                            const clone = new FakeElement(this.localName);
                            if (deep) clone.childNodes = this.childNodes.map(child => child.cloneNode(true));
                            return clone;
                        }
                        replaceChildren() { this.childNodes = []; }
                        setAttribute() {}
                    }
                    globalThis.DocumentFragment = FakeFragment;
                    globalThis.HTMLElement = class {};
                    globalThis.CSSStyleSheet = class { replaceSync() {} };
                    globalThis.customElements = { get() {}, define() {} };
                    globalThis.window = { customElements: globalThis.customElements };
                    globalThis.document = {
                        createElement(tag) {
                            if (tag.toLowerCase() !== "template") return new FakeElement(tag);
                            const element = new FakeElement(tag);
                            element.content = new FakeFragment();
                            Object.defineProperty(element, "innerHTML", { get() { return ""; }, set() {} });
                            return element;
                        },
                        createDocumentFragment() { return new FakeFragment(); },
                        createComment() { return new FakeElement("#comment"); },
                        createTextNode() { return new FakeElement("#text"); }
                    };
                    const { default: createRenderEngineFactoryX } = await import({{JsonSerializer.Serialize(new Uri(runtimePath).AbsoluteUri)}});
                    const runs = {{runs}};
                    const results = runs.map(run => {
                        const factoryContext = {};
                        const factory = createRenderEngineFactoryX.call(factoryContext, "<button></button>", {}, { render:run.renderer, dependencies:[], slots:[] });
                        factory.init();
                        const host = new FakeElement("host");
                        let calls = 0;
                        const engine = factory.create({ host, state: {}, handler: () => calls++, invalidate: () => {} });
                        engine.render();
                        host.childNodes[0].listeners.click(run.event);
                        return calls === 1;
                    });
                    console.log(JSON.stringify(results));
                    """);
                using var process = NodeTestRuntime.Start(modulePath);
                var output = process.StandardOutput.ReadToEnd();
                var error = process.StandardError.ReadToEnd();
                process.WaitForExit();
                Assert.True(process.ExitCode == 0, $"JavaScript event modifier runtime failed:{Environment.NewLine}{error}");
                return JsonSerializer.Deserialize<bool[]>(output) ?? throw new InvalidOperationException("JavaScript event modifier runtime returned no results.");
            } finally {
                if (File.Exists(modulePath)) File.Delete(modulePath);
            }
        }
        private static string ExecuteNamedStyleRuntime() {
            // Observe how named style bindings update and remove DOM style declarations.
            var runtimePath = Path.Combine(AppContext.BaseDirectory, "Resources", "DProjects.XShell", "xshell", "render-engines", "x.js");
            var modulePath = Path.Combine(Path.GetTempPath(), $"xtemplate-named-styles-{Guid.NewGuid():N}.mjs");
            var renderer = new XTemplateCompiler().Compile("<div x-style:border=\"state.border\" x-style:margin-top=\"state.margin\" x-style:--accent-color=\"state.accent\"></div>");
            try {
                File.WriteAllText(modulePath, $$"""
                    class FakeStyle {
                        constructor() { this.values = {}; this.setCalls = []; this.removeCalls = []; }
                        setProperty(name, value, priority) { this.setCalls.push(name); this.values[name] = { value, priority }; }
                        removeProperty(name) { this.removeCalls.push(name); delete this.values[name]; }
                    }
                    class FakeFragment {
                        childNodes = [];
                        appendChild(child) { if (child instanceof FakeFragment) this.childNodes.push(...child.childNodes); else this.childNodes.push(child); return child; }
                        append(child) { this.appendChild(child); }
                        querySelectorAll() { return []; }
                    }
                    class FakeElement {
                        constructor(tag) { this.tagName = tag.toUpperCase(); this.localName = tag.toLowerCase(); this.childNodes = []; this.attributes = {}; this.style = new FakeStyle(); this.innerHTML = ""; }
                        appendChild(child) { if (child instanceof FakeFragment) this.childNodes.push(...child.childNodes); else this.childNodes.push(child); return child; }
                        append(child) { this.appendChild(child); }
                        replaceChildren() { this.childNodes = []; }
                        setAttribute(name, value) { this.attributes[name] = value; }
                        removeAttribute(name) { delete this.attributes[name]; }
                        querySelectorAll() { return []; }
                    }
                    globalThis.DocumentFragment = FakeFragment;
                    globalThis.HTMLElement = class {};
                    globalThis.CSSStyleSheet = class { replaceSync() {} };
                    globalThis.customElements = { get() {}, define() {} };
                    globalThis.window = { customElements: globalThis.customElements };
                    globalThis.document = {
                        createElement(tag) { const element = new FakeElement(tag); if (tag.toLowerCase() === "template") element.content = new FakeFragment(); return element; },
                        createDocumentFragment() { return new FakeFragment(); },
                        createComment() { return new FakeElement("#comment"); },
                        createTextNode() { return new FakeElement("#text"); }
                    };
                    const { default: createRenderEngineFactoryX } = await import({{JsonSerializer.Serialize(new Uri(runtimePath).AbsoluteUri)}});
                    const renderer = {{renderer}};
                    const factoryContext = {};
                    const factory = createRenderEngineFactoryX.call(factoryContext, "<div></div>", {}, { render:renderer, dependencies:[], slots:[] });
                    factory.init();
                    let borderReads = 0;
                    const state = { _border:"red", margin:8, accent:"blue" };
                    Object.defineProperty(state, "border", { get() { borderReads++; return this._border; } });
                    const host = new FakeElement("host");
                    const engine = factory.create({ host, state, handler:() => {}, invalidate:() => {} });
                    engine.render();
                    const element = host.childNodes[0];
                    const initial = structuredClone(element.style.values);
                    const initialSetCalls = [...element.style.setCalls];
                    element.style.setProperty("external", "kept", "");
                    element.style.setCalls = [];
                    element.style.removeCalls = [];
                    state._border = null;
                    engine.render();
                    console.log(JSON.stringify({ initial, updated:element.style.values, initialSetCalls, setCalls:element.style.setCalls, removeCalls:element.style.removeCalls, attributes:element.attributes, borderReads }));
                    """);
                using var process = NodeTestRuntime.Start(modulePath);
                var output = process.StandardOutput.ReadToEnd();
                var error = process.StandardError.ReadToEnd();
                process.WaitForExit();
                Assert.True(process.ExitCode == 0, $"JavaScript named-style runtime failed:{Environment.NewLine}{error}");
                return output.Trim();
            } finally {
                if (File.Exists(modulePath)) File.Delete(modulePath);
            }
        }
        private static string ExecuteWholeObjectStyleRuntime() {
            // Observe how a map of styles updates the DOM across successive renderer calls.
            var runtimePath = Path.Combine(AppContext.BaseDirectory, "Resources", "DProjects.XShell", "xshell", "render-engines", "x.js");
            var modulePath = Path.Combine(Path.GetTempPath(), $"xtemplate-whole-object-style-runtime-{Guid.NewGuid():N}.mjs");
            var renderer = new XTemplateCompiler().Compile("<div x-style=\"state.styles\"></div>");
            try {
                File.WriteAllText(modulePath, $$"""
                    class FakeStyle {
                        constructor() { this.values = {}; this.setCalls = []; this.removeCalls = []; }
                        setProperty(name, value, priority) { this.setCalls.push(name); this.values[name] = { value, priority }; }
                        removeProperty(name) { this.removeCalls.push(name); delete this.values[name]; }
                    }
                    class FakeFragment {
                        childNodes = [];
                        appendChild(child) { if (child instanceof FakeFragment) this.childNodes.push(...child.childNodes); else this.childNodes.push(child); return child; }
                        append(child) { this.appendChild(child); }
                        querySelectorAll() { return []; }
                    }
                    class FakeElement {
                        constructor(tag) { this.tagName = tag.toUpperCase(); this.localName = tag.toLowerCase(); this.childNodes = []; this.attributes = {}; this.style = new FakeStyle(); this.innerHTML = ""; }
                        appendChild(child) { if (child instanceof FakeFragment) this.childNodes.push(...child.childNodes); else this.childNodes.push(child); return child; }
                        append(child) { this.appendChild(child); }
                        replaceChildren() { this.childNodes = []; }
                        setAttribute(name, value) { this.attributes[name] = value; }
                        removeAttribute(name) { delete this.attributes[name]; }
                        querySelectorAll() { return []; }
                    }
                    globalThis.DocumentFragment = FakeFragment;
                    globalThis.HTMLElement = class {};
                    globalThis.CSSStyleSheet = class { replaceSync() {} };
                    globalThis.customElements = { get() {}, define() {} };
                    globalThis.window = { customElements: globalThis.customElements };
                    globalThis.document = {
                        createElement(tag) { const element = new FakeElement(tag); if (tag.toLowerCase() === "template") element.content = new FakeFragment(); return element; },
                        createDocumentFragment() { return new FakeFragment(); },
                        createComment() { return new FakeElement("#comment"); },
                        createTextNode() { return new FakeElement("#text"); }
                    };
                    const { default: createRenderEngineFactoryX } = await import({{JsonSerializer.Serialize(new Uri(runtimePath).AbsoluteUri)}});
                    const renderer = {{renderer}};
                    const factory = createRenderEngineFactoryX.call({}, "<div></div>", {}, { render:renderer, dependencies:[], slots:[] });
                    factory.init();
                    const host = new FakeElement("host");
                    const state = { styles: { border: "red" } };
                    const engine = factory.create({ host, state, handler:() => {}, invalidate:() => {} });
                    engine.render();
                    const element = host.childNodes[0];
                    const initial = structuredClone(element.style.values);
                    const initialSetCalls = [...element.style.setCalls];
                    element.style.setProperty("external", "kept", "");
                    element.style.setCalls = [];
                    element.style.removeCalls = [];
                    state.styles = { border: null };
                    engine.render();
                    console.log(JSON.stringify({ initial, updated:element.style.values, initialSetCalls, removeCalls:element.style.removeCalls, attributes:element.attributes }));
                    """);
                using var process = NodeTestRuntime.Start(modulePath);
                var output = process.StandardOutput.ReadToEnd();
                var error = process.StandardError.ReadToEnd();
                process.WaitForExit();
                Assert.True(process.ExitCode == 0, $"JavaScript whole-object style reconciliation failed:{Environment.NewLine}{error}");
                return output.Trim();
            } finally {
                if (File.Exists(modulePath)) File.Delete(modulePath);
            }
        }
        private static string ExecuteNullCollectionTransitions() {
            // Compare keyed and positional rendering as the collection changes between null and populated values.
            var runtimePath = Path.Combine(AppContext.BaseDirectory, "Resources", "DProjects.XShell", "xshell", "render-engines", "x.js");
            var modulePath = Path.Combine(Path.GetTempPath(), $"xtemplate-null-transitions-{Guid.NewGuid():N}.mjs");
            try {
                var positionalRenderer = new XTemplateCompiler().Compile("<li x-for=\"item in state.items\">{{ item.label }}</li>");
                var keyedRenderer = new XTemplateCompiler().Compile("<li x-for=\"item in state.items\" x-key=\"id\">{{ item.label }}</li>");
                var recursiveRenderer = new XTemplateCompiler().Compile("<li x-recursive=\"item in state.items\" x-key=\"id\">{{ item.label }}</li>");
                File.WriteAllText(modulePath, $$$"""
                    class FakeStyle { setProperty() {} removeProperty() {} }
                    class FakeNode {
                        constructor(tag, text = "") { this.localName = tag.toLowerCase(); this.tagName = tag.toUpperCase(); this.childNodes = []; this.attributes = {}; this.listeners = {}; this.style = new FakeStyle(); this._text = text; }
                        get firstChild() { return this.childNodes[0] ?? null; }
                        get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null; }
                        get textContent() { return this._text + this.childNodes.map(child => child.textContent).join(""); }
                        set textContent(value) { this._text = value ?? ""; this.childNodes = []; }
                        appendChild(child) { if (child instanceof FakeFragment) this.childNodes.push(...child.childNodes); else this.childNodes.push(child); return child; }
                        append(child) { return this.appendChild(child); }
                        insertBefore(child, reference) { const current = this.childNodes.indexOf(child); if (current >= 0) this.childNodes.splice(current, 1); const index = reference == null ? this.childNodes.length : this.childNodes.indexOf(reference); this.childNodes.splice(index < 0 ? this.childNodes.length : index, 0, child); return child; }
                        removeChild(child) { const index = this.childNodes.indexOf(child); if (index >= 0) this.childNodes.splice(index, 1); return child; }
                        replaceChild(child, oldChild) { const index = this.childNodes.indexOf(oldChild); this.childNodes[index] = child; return oldChild; }
                        replaceChildren(...children) { this.childNodes = []; this._text = ""; for (const child of children) this.appendChild(child); }
                        setAttribute(name, value) { this.attributes[name] = value; }
                        removeAttribute(name) { delete this.attributes[name]; }
                        addEventListener(name, listener) { this.listeners[name] = listener; }
                        querySelectorAll() { return []; }
                    }
                    class FakeFragment extends FakeNode { constructor() { super("#fragment"); } }
                    globalThis.DocumentFragment = FakeFragment;
                    globalThis.HTMLElement = class {};
                    globalThis.CSSStyleSheet = class { replaceSync() {} };
                    globalThis.customElements = { get() {}, define() {} };
                    globalThis.window = { customElements: globalThis.customElements };
                    globalThis.document = {
                        createElement(tag) { return new FakeNode(tag); },
                        createDocumentFragment() { return new FakeFragment(); },
                        createComment(text) { return new FakeNode("#comment", text); },
                        createTextNode(text) { return new FakeNode("#text", text); }
                    };
                    const { default:createRenderEngineFactoryX } = await import({{{JsonSerializer.Serialize(new Uri(runtimePath).AbsoluteUri)}}});
                    const count = (node) => (node.localName === "li" ? 1 : 0) + node.childNodes.reduce((total, child) => total + count(child), 0);
                    const create = (renderer, state) => {
                        const factory = createRenderEngineFactoryX("", {}, {render:renderer, dependencies:[], slots:[]});
                        factory.init();
                        const host = new FakeNode("host");
                        return {engine:factory.create({host, state, handler:() => {}, invalidate:() => {}}), host};
                    };
                    const transitionList = (renderer) => {
                        const state = {items:null};
                        const {engine, host} = create(renderer, state);
                        const result = [];
                        engine.render(); result.push(count(host));
                        state.items = [{id:1,label:"A"},{id:2,label:"B"}]; engine.render(); result.push(count(host));
                        state.items = null; engine.render(); result.push(count(host));
                        state.items = []; engine.render(); result.push(count(host));
                        return result;
                    };
                    const root = {id:1,label:"Root",children:null};
                    const recursiveState = {items:null};
                    const recursiveEngine = create({{{recursiveRenderer}}}, recursiveState);
                    const recursive = [];
                    recursiveEngine.engine.render(); recursive.push(count(recursiveEngine.host));
                    recursiveState.items = [root]; recursiveEngine.engine.render(); recursive.push(count(recursiveEngine.host));
                    root.children = [{id:2,label:"Child",children:null}]; recursiveEngine.engine.render(); recursive.push(count(recursiveEngine.host));
                    root.children = null; recursiveEngine.engine.render(); recursive.push(count(recursiveEngine.host));
                    recursiveState.items = null; recursiveEngine.engine.render(); recursive.push(count(recursiveEngine.host));
                    console.log(JSON.stringify({positional:transitionList({{{positionalRenderer}}}), keyed:transitionList({{{keyedRenderer}}}), recursive}));
                    """);
                using var process = NodeTestRuntime.Start(modulePath);
                var output = process.StandardOutput.ReadToEnd();
                var error = process.StandardError.ReadToEnd();
                process.WaitForExit();
                Assert.True(process.ExitCode == 0, $"JavaScript null collection transition runtime failed:{Environment.NewLine}{error}");
                return output.Trim();
            } finally {
                if (File.Exists(modulePath)) File.Delete(modulePath);
            }
        }
        private static string ExecuteConditionalRuntime() {
            // Run the compiled conditional branches through state changes and capture their DOM output.
            var runtimePath = Path.Combine(AppContext.BaseDirectory, "Resources", "DProjects.XShell", "xshell", "render-engines", "x.js");
            var modulePath = Path.Combine(Path.GetTempPath(), $"xtemplate-conditional-runtime-{Guid.NewGuid():N}.mjs");
            var renderer = new XTemplateCompiler().Compile("<div x-if=\"state.status == 'ready'\">Ready</div><div x-elseif=\"state.status == 'working'\">Working</div><div x-else>Other</div>");
            try {
                File.WriteAllText(modulePath, $$$"""
                    class FakeStyle { setProperty() {} removeProperty() {} }
                    class FakeNode {
                        constructor(tag, text = "") { this.localName = tag.toLowerCase(); this.tagName = tag.toUpperCase(); this.childNodes = []; this.attributes = {}; this.listeners = {}; this.style = new FakeStyle(); this._text = text; }
                        get firstChild() { return this.childNodes[0] ?? null; }
                        get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null; }
                        get textContent() { return this._text + this.childNodes.map(child => child.textContent).join(""); }
                        set textContent(value) { this._text = value ?? ""; this.childNodes = []; }
                        appendChild(child) { if (child instanceof FakeFragment) this.childNodes.push(...child.childNodes); else this.childNodes.push(child); return child; }
                        append(child) { return this.appendChild(child); }
                        insertBefore(child, reference) { const index = reference == null ? this.childNodes.length : this.childNodes.indexOf(reference); this.childNodes.splice(index < 0 ? this.childNodes.length : index, 0, child); return child; }
                        removeChild(child) { const index = this.childNodes.indexOf(child); if (index >= 0) this.childNodes.splice(index, 1); return child; }
                        replaceChild(child, oldChild) { const index = this.childNodes.indexOf(oldChild); this.childNodes[index] = child; return oldChild; }
                        replaceChildren(...children) { this.childNodes = []; this._text = ""; for (const child of children) this.appendChild(child); }
                        setAttribute(name, value) { this.attributes[name] = value; }
                        removeAttribute(name) { delete this.attributes[name]; }
                        addEventListener(name, listener) { this.listeners[name] = listener; }
                        querySelectorAll() { return []; }
                    }
                    class FakeFragment extends FakeNode { constructor() { super("#fragment"); } }
                    globalThis.DocumentFragment = FakeFragment;
                    globalThis.HTMLElement = class {};
                    globalThis.CSSStyleSheet = class { replaceSync() {} };
                    globalThis.customElements = { get() {}, define() {} };
                    globalThis.window = { customElements: globalThis.customElements };
                    globalThis.document = {
                        createElement(tag) { const element = new FakeNode(tag); if (tag.toLowerCase() === "template") element.content = new FakeFragment(); return element; },
                        createDocumentFragment() { return new FakeFragment(); },
                        createComment(text) { return new FakeNode("#comment", text); },
                        createTextNode(text) { return new FakeNode("#text", text); }
                    };
                    const { default:createRenderEngineFactoryX, XTemplateRuntimeUtils } = await import({{{JsonSerializer.Serialize(new Uri(runtimePath).AbsoluteUri)}}});
                    const renderer = {{{renderer}}};
                    const summarizeVNode = node => ({ tag:node.tag, index:node.options.index, label:node.tag === "#comment" ? node.children : node.children[0]?.children });
                    const readyVNodes = renderer({status:"ready"}, () => {}, () => {}, XTemplateRuntimeUtils, {}, 0).map(summarizeVNode);
                    const factory = createRenderEngineFactoryX("", {}, {render:renderer, dependencies:[], slots:[]});
                    factory.init();
                    let statusReads = 0;
                    const state = { _status:"ready" };
                    Object.defineProperty(state, "status", { get() { statusReads++; return this._status; } });
                    const host = new FakeNode("host");
                    const engine = factory.create({host, state, handler:() => {}, invalidate:() => {}});
                    const statuses = ["ready", "working", "other", "ready", "other", "working"];
                    const snapshots = [];
                    const reads = [];
                    for (const status of statuses) {
                        state._status = status;
                        const before = statusReads;
                        engine.render();
                        reads.push(statusReads - before);
                        snapshots.push(host.childNodes.map(node => ({tag:node.localName, text:node.textContent})));
                    }
                    console.log(JSON.stringify({readyVNodes, snapshots, statusReads:reads}));
                    """
                );
                using var process = NodeTestRuntime.Start(modulePath);
                var output = process.StandardOutput.ReadToEnd();
                var error = process.StandardError.ReadToEnd();
                process.WaitForExit();
                Assert.True(process.ExitCode == 0, $"JavaScript conditional runtime failed:{Environment.NewLine}{error}");
                return output.Trim();
            } finally {
                if (File.Exists(modulePath)) File.Delete(modulePath);
            }
        }
    }
}
