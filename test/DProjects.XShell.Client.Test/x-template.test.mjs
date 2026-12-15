import assert from "node:assert/strict";
import test from "node:test";

import definition from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/components/x-template.js";

function fixture(t, {elements = [], prepare = () => ({})} = {}) {
    // Exercise the controller's actual lifecycle with controlled renderers and animation frames.
    const listeners = new Map(), frames = [], queued = [], renderers = [], dispatched = [], contexts = [];
    globalThis.requestAnimationFrame = callback => frames.push(callback);
    globalThis.document = {
        baseURI: "https://example.test/",
        createElement() {
            return {
                remove: t.mock.fn(),
                querySelectorAll(selector) {
                    assert.equal(selector, "x-datafield, x-form-assert, x-schema");
                    return elements;
                }
            };
        }
    };
    t.after(() => {
        delete globalThis.requestAnimationFrame;
        delete globalThis.document;
    });
    const editor = {appendChild: t.mock.fn()};
    const host = {
        shadowRoot: {querySelector: selector => selector === ".editor" ? editor : null},
        dispatchEvent(event) { dispatched.push(event); }
    };
    const state = {template: "initial", value: {name: "Ada"}, ready: false, renderingError: ""};
    const navigation = {mode: "hash"};
    const controller = definition.controller({
        state, host, getPage: () => null, i18n: {id: "i18n"}, navigation,
        events: {on(target, name, listener) { listeners.set(name, listener); }},
        postRender(name, ...args) { queued.push(() => controller[name](...args)); },
        loader: {async load([source]) { await prepare(source).load?.(); }},
        dependencies: {renderEngineXClient(source, context) {
            contexts.push(context);
            const hooks = prepare(source);
            hooks.compile?.();
            return {
                dependencies: [source],
                init: hooks.init ?? (() => {}),
                create(options) {
                    const renderer = {
                        options,
                        mount: t.mock.fn(() => hooks.mount?.(options)),
                        render: t.mock.fn(() => hooks.render?.(options)),
                        unmount: t.mock.fn(() => hooks.unmount?.(options))
                    };
                    renderers.push(renderer);
                    return renderer;
                }
            };
        }}
    });
    controller.load();

    return {
        controller, host, state, navigation, renderers, contexts, editor, frames, queued,
        mount() {
            controller.mount();
            return queued.shift()();
        },
        set(prop, newValue) {
            const oldValue = state[prop];
            state[prop] = newValue;
            return listeners.get("change:" + prop)({oldValue, newValue});
        },
        events(type) { return dispatched.filter(event => event.type === type).map(event => event.detail); }
    };
}

test("x-template waits for dependencies and initialization before it can validate", async t => {
    const load = Promise.withResolvers(), init = Promise.withResolvers(), initStarted = Promise.withResolvers();
    const calls = [];
    const elements = ["City", "Rule"].map(label => ({
        validate(detail) {
            calls.push([label, detail]);
            return [{type: "error", label, path: label, message: "Invalid"}];
        }
    }));
    const f = fixture(t, {elements, prepare: () => ({load: () => load.promise, init() {
        initStarted.resolve();
        return init.promise;
    }})});

    assert.equal(f.host.ready, false);
    assert.equal(Reflect.set(f.host, "ready", true), false);
    assert.equal(f.controller.validate()[0].message, "Editor not ready.");
    const mounted = f.mount();
    assert.equal(f.host.ready, false);
    assert.equal(f.renderers.length, 0);
    load.resolve();
    await initStarted.promise;
    assert.equal(f.host.ready, false);
    assert.equal(f.editor.appendChild.mock.callCount(), 0);
    init.resolve();
    await mounted;

    assert.equal(f.host.ready, true);
    assert.deepEqual(f.events("readychange"), [{oldValue: false, newValue: true}]);
    assert.deepEqual(f.controller.validate(true), elements.map((_, index) => ({
        type: "error", label: ["City", "Rule"][index], path: ["City", "Rule"][index], message: "Invalid"
    })));
    assert.deepEqual(calls, [["City", true], ["Rule", true]]);
    assert.deepEqual(Object.keys(f.contexts[0]), ["resourceName", "resourcePath", "resourceDefinition", "appBasePath", "componentLazy", "i18n", "navigationMode"]);
    assert.equal(f.contexts[0].i18n.id, "i18n");
    assert.equal(f.contexts[0].navigationMode, "hash");
    f.navigation.mode = "path";
    assert.equal(f.contexts[0].navigationMode, "path");
});

test("x-template retires replacements immediately and ignores obsolete callbacks, frames and errors", async t => {
    const obsolete = Promise.withResolvers();
    const f = fixture(t, {prepare: source => source === "obsolete" ? {load: () => obsolete.promise} : {}});
    await f.mount();
    const [previous] = f.renderers;
    const previousModel = f.state.value;
    previous.options.state.name = "Grace";
    previous.options.invalidate();
    const pending = f.set("template", "obsolete");
    assert.equal(f.host.ready, false);
    assert.equal(previous.unmount.mock.callCount(), 1);
    assert.equal(previous.options.host.remove.mock.callCount(), 1);
    assert.equal(f.controller.validate()[0].message, "Editor not ready.");

    const replacement = {name: "Lin"};
    const replacingModel = f.set("value", replacement);
    await f.set("template", "current");
    assert.equal(f.host.ready, true);
    assert.equal(f.renderers.length, 2);
    assert.equal(f.renderers[1].options.state, replacement);
    const current = f.renderers[1];
    current.options.state.name = "Sam";
    current.options.invalidate();
    previous.options.handler("save", {event: {detail: {id: 7}}});
    previous.options.invalidate();
    f.frames.shift()();
    current.options.invalidate();
    assert.equal(f.frames.length, 1, "The stale frame must not reset the current frame's pending flag");
    f.frames.shift()();
    obsolete.reject(new Error("Obsolete dependency error"));
    await Promise.all([pending, replacingModel]);

    assert.equal(f.state.renderingError, "");
    assert.equal(f.host.ready, true);
    assert.equal(previousModel.name, "Grace");
    assert.equal(current.render.mock.callCount(), 2);
    assert.equal(f.events("command").length, 0);
    assert.equal(f.events("change").length, 3);
    assert.deepEqual(f.events("change")[1].oldValue, {name: "Lin"});
    assert.deepEqual(f.controller.validate(), []);
});

test("x-template reports failures at each render stage and recovers on replacement", async t => {
    const failures = ["compile", "load", "init", "mount", "render"];
    const f = fixture(t, {prepare: source => failures.includes(source) ? {[source]() { throw new Error(source + " failure"); }} : {}});
    await f.mount();
    for (const stage of failures) {
        await f.set("template", stage);
        assert.equal(f.host.ready, false);
        assert.deepEqual(f.controller.validate(), [{type: "error", label: "", message: stage + " failure"}]);
        await f.set("template", "valid");
        assert.equal(f.host.ready, true);
        assert.deepEqual(f.controller.validate(), []);
    }

    const current = f.renderers.at(-1);
    current.render.mock.mockImplementation(() => { throw new Error("Incremental render failure"); });
    current.options.invalidate();
    f.frames.shift()();
    assert.equal(f.host.ready, false);
    assert.equal(current.unmount.mock.callCount(), 1);
    assert.equal(f.controller.validate()[0].message, "Incremental render failure");
    await f.set("template", "recovered");
    assert.equal(f.host.ready, true);
    await f.set("value", null);
    assert.equal(f.host.ready, false);
    assert.equal(f.controller.validate()[0].message, "Editor not ready.");
});

test("x-template preserves initialization callbacks and retires a render superseded during mounting", async t => {
    let f, replacing;
    const prepare = source => source === "initial" ? {
        mount(options) {
            assert.equal(f.host.ready, false);
            options.handler("save", {event: {detail: {id: 7}}});
            options.state.name = "Grace";
            options.invalidate();
            replacing = f.set("template", "replacement");
            throw new Error("Obsolete mounting error");
        }
    } : {};
    f = fixture(t, {prepare});
    await f.mount();
    await replacing;
    assert.equal(f.host.ready, true);
    assert.equal(f.state.renderingError, "");
    assert.equal(f.renderers[0].render.mock.callCount(), 0);
    assert.deepEqual(f.events("command"), [{name: "save", detail: {id: 7}}]);
    assert.deepEqual(f.events("change")[0], {oldValue: {name: "Ada"}, newValue: {name: "Grace"}});
    assert.deepEqual(f.events("readychange"), [{oldValue: false, newValue: true}]);
});

test("x-template discards pending work and snapshots on unmount and unload", async t => {
    const gates = new Map(["blocked", "final"].map(source => [
        source, {...Promise.withResolvers(), entered: Promise.withResolvers()}
    ]));
    const f = fixture(t, {prepare: source => {
        const gate = gates.get(source);
        return gate ? {init() {
            gate.entered.resolve();
            return gate.promise;
        }} : {};
    }});
    await f.mount();
    const first = f.renderers[0];
    const pending = f.set("template", "blocked");
    await gates.get("blocked").entered.promise;
    f.controller.unmount();
    await f.set("template", "remount");
    await f.set("value", {name: "New baseline"});
    first.options.invalidate();
    first.options.handler("save");
    assert.equal(f.events("change").length, 0);
    assert.equal(f.events("command").length, 0);
    assert.equal(f.host.ready, false);
    await f.mount();
    gates.get("blocked").resolve();
    await pending;
    const remounted = f.renderers[1];
    remounted.options.state.name = "Edited";
    remounted.options.invalidate();
    assert.deepEqual(f.events("change")[0].oldValue, {name: "New baseline"});

    const pendingUnload = f.set("template", "final");
    await gates.get("final").entered.promise;
    f.controller.unload();
    gates.get("final").resolve();
    await pendingUnload;
    await f.set("value", {unclonableWhileInactive() {}});
    f.controller.mount();
    remounted.options.invalidate();
    assert.equal(f.host.ready, false);
    assert.equal(f.renderers.length, 2);
    assert.equal(f.events("change").length, 1);
    assert.equal(f.queued.length, 0);
    assert.equal(f.host.validate()[0].message, "Editor not ready.");
});
