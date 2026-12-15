import assert from "node:assert/strict";
import test from "node:test";

import datafieldDefinition from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/components/x-datafield.js";

const { contract } = datafieldDefinition;

globalThis.HTMLElement = class {};
globalThis.CSSStyleSheet = class { replaceSync() {} };
globalThis.customElements = { get() {}, define() {} };
globalThis.window = { customElements: globalThis.customElements };

const { XTemplateRuntimeUtils } = await import("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/render-engines/x.js");

function createListController({ value = [], itemDefault = null } = {}) {
    let assignments = 0;
    const target = { value, itemDefault };
    const state = new Proxy(target, {
        set(object, property, newValue) {
            object[property] = newValue;
            if (property === "value") assignments++;
            return true;
        }
    });
    const controller = datafieldDefinition.controller({ state });

    return {
        controller,
        state,
        valueAssignments: () => assignments
    };
}

function createLifecycleController({ value, defaultValue, type = "", domain, loader = {load() { throw new Error("Unexpected loader call"); }},
    temp = {async getAbsoluteUrl(value) { return value; }} } = {}) {
    const listeners = new Map();
    const dispatched = [];
    const target = {
        value,
        default: defaultValue,
        type,
        domain,
        domainNormalized: [],
        langs: [],
        langIndex: 0,
        multiple: false,
        validated: false,
        errors: [],
        autofocus: false
    };
    const state = new Proxy(target, {
        get(object, property) {
            if (property === "addEventListener") {
                return (event, listener) => {
                    const handlers = listeners.get(event) ?? [];
                    handlers.push(listener);
                    listeners.set(event, handlers);
                };
            }
            return object[property];
        },
        set(object, property, newValue) {
            const oldValue = object[property];
            object[property] = newValue;
            if (!Object.is(oldValue, newValue)) {
                for (const listener of listeners.get(`change:${String(property)}`) ?? []) {
                    listener({ prop: property, oldValue, newValue });
                }
            }
            return true;
        }
    });
    const host = {
        isConnected: false,
        firstElementChild: null,
        dispatchEvent(event) { dispatched.push(event); },
        shadowRoot: { querySelector() { return null; } }
    };
    const events = {
        on(element, eventNames, listener) {
            for (const eventName of eventNames) element.addEventListener(eventName, listener);
        }
    };
    const controller = datafieldDefinition.controller({
        state,
        events,
        host,
        timer: { setTimeout() {} },
        loader,
        i18n: {
            getLangLabel(lang) { return lang; },
            formatText(text) { return text; },
            getMainLangs() { return []; }
        },
        services: {has: name => name === "temp" && Boolean(temp), resolve: () => temp},
        dialog: {}
    });

    return { controller, dispatched, host, state };
}

test("A file datafield discards stale asynchronous Temp links", async () => {
    const pending = new Map([
        ["temp:/id/old.txt", Promise.withResolvers()],
        ["temp:/id/new.txt?size=7&provider=large", Promise.withResolvers()]
    ]);
    const {controller, state} = createLifecycleController({type: "file", value: "temp:/id/old.txt",
        temp: {async getAbsoluteUrl(reference) { return pending.get(reference).promise; }}});
    await controller.load();
    assert.equal(state.files[0].name, "old.txt");
    const replacement = "temp:/id/new.txt?size=7&provider=large";
    state.value = replacement;
    pending.get(replacement).resolve("https://example.test/large/id/new.txt?size=7");
    await new Promise(setImmediate);
    pending.get("temp:/id/old.txt").resolve("https://example.test/temp/id/old.txt");
    await new Promise(setImmediate);
    assert.equal(state.files[0].id, replacement);
    assert.equal(state.files[0].size, 7);
    assert.equal(state.files[0].url, "https://example.test/large/id/new.txt?size=7");
});

test("A file datafield keeps saved metadata and reports unavailable uploads without Temp", async () => {
    const value = "temp:/id/saved%20file.txt?size=7&provider=large";
    const {controller, state} = createLifecycleController({type: "file", value, temp: null});
    await controller.load();
    assert.deepEqual(state.files.map(({id, name, size, url}) => ({id, name, size, url})),
        [{id: value, name: "saved file.txt", size: 7, url: undefined}]);

    state.multiple = true;
    await controller.uploadFiles([new File([], "new.txt")]);
    assert.match(state.fileRejection, /Enable the x-temp module/);
    assert.equal(state.value, value);
    assert.notEqual(state.fileUploading, true);
});

test("A replaced picker domain ignores the earlier lookup and keeps the selected item", async () => {
    const pending = Promise.withResolvers();
    const {controller, state} = createLifecycleController({type:"picker", value:false, domain:"dataset:test",
        loader:{load() { return pending.promise; }}});
    const previous = controller.refreshDomain();
    state.domain = {tables:[{name:"current", rows:[{label:"Current", value:false, icon:"x-check"}]}]};
    await controller.refreshDomain();
    pending.resolve({tables:[{name:"previous", rows:[{label:"Previous", value:false}]}]});
    await previous;
    assert.deepEqual(state.pickerItem, {value:false, label:"Current", icon:"x-check"});
    await controller.refreshDomain();
    assert.deepEqual(state.pickerItem, {value:false, label:"Current", icon:"x-check"});
});

function listEvent(items, index, detail = {}) {
    const children = items.map(() => ({}));
    const target = children[index];
    target.parentNode = { children };
    return {
        event: {
            target,
            detail,
            stopPropagation() {}
        }
    };
}

test("x-datafield declares itemDefault as a JSON-parsed state-backed attribute binding", () => {
    assert.deepEqual(contract.properties.itemDefault, {
        type: "any",
        default: null,
        attribute: true,
        attributeParser: "json",
        state: true,
        description: "Default value used to initialize newly added list items."
    });
});

test("x-datafield declares default as a JSON-parsed state-backed attribute binding", () => {
    assert.deepEqual(contract.properties.default, {
        type: "any",
        default: null,
        attribute: true,
        attributeParser: "json",
        state: true,
        description: "Value used to initialize the field when value is undefined."
    });
    assert.equal(contract.properties.value.default, undefined);
});

test("x-datafield default initializes only an undefined value", async () => {
    for (const explicitValue of [null, false, 0, "", [], {}]) {
        const field = createLifecycleController({ value: explicitValue, defaultValue: "fallback" });

        await field.controller.load();

        assert.equal(field.state.value, explicitValue);
    }

    const field = createLifecycleController({ value: undefined, defaultValue: "fallback" });
    await field.controller.load();
    assert.equal(field.state.value, "fallback");
});

test("x-datafield deeply clones object and array defaults", async () => {
    const objectDefault = { nested: { values: [1, 2] } };
    const objectField = createLifecycleController({ defaultValue: objectDefault });
    const secondObjectField = createLifecycleController({ defaultValue: objectDefault });
    await objectField.controller.load();
    await secondObjectField.controller.load();

    assert.deepEqual(objectField.state.value, objectDefault);
    assert.notEqual(objectField.state.value, objectDefault);
    assert.notEqual(objectField.state.value, secondObjectField.state.value);
    assert.notEqual(objectField.state.value.nested, objectDefault.nested);
    assert.notEqual(objectField.state.value.nested, secondObjectField.state.value.nested);
    assert.notEqual(objectField.state.value.nested.values, objectDefault.nested.values);

    const arrayDefault = [{ enabled: true }];
    const arrayField = createLifecycleController({ defaultValue: arrayDefault });
    await arrayField.controller.load();

    assert.deepEqual(arrayField.state.value, arrayDefault);
    assert.notEqual(arrayField.state.value, arrayDefault);
    assert.notEqual(arrayField.state.value[0], arrayDefault[0]);
});

test("x-datafield applies an attribute-bound default at mount without emitting change events", async () => {
    const field = createLifecycleController();
    await field.controller.load();
    field.state.default = { enabled: true };
    field.host.isConnected = true;

    await field.controller.mount({});

    assert.deepEqual(field.state.value, { enabled: true });
    assert.equal(field.dispatched.filter(event => event.type === "change").length, 0);
    assert.equal(field.dispatched.filter(event => event.type === "datafield:change").length, 0);
});

test("x-datafield does not reapply default after initialization", async () => {
    const field = createLifecycleController({ defaultValue: "initial" });
    await field.controller.load();
    field.host.isConnected = true;
    await field.controller.mount({});

    field.state.value = "changed";
    field.state.value = undefined;

    assert.equal(field.state.value, undefined);
    assert.equal(field.dispatched.length, 4);
    assert.deepEqual(field.dispatched.map(event => event.type), ["change", "datafield:change", "change", "datafield:change"]);
});

test("x-datafield normalizes typed and pasted slug input before emitting change events", async () => {
    const { controller, dispatched, host, state } = createLifecycleController({ value: "" });
    state.type = "slug";
    await controller.load();
    host.isConnected = true;

    for (const [value, expected, inputType] of [
        ["MySecret", "mysecret", "insertText"],
        ["API-KEY-123", "api-key-123", "insertFromPaste"],
        ["my_secret", "mysecret", "insertText"],
        ["my secret", "my-secret", "insertFromPaste"],
        ["café", "caf", "insertFromPaste"],
        ["abc--123", "abc-123", "insertText"],
        [" -Kİ😀-A- ", "a", "insertFromPaste"],
        ["-API  KEY--123-", "api-key-123", "insertFromPaste"]
    ]) {
        const oldValue = state.value;
        const input = {
            value, selectionStart: value.length, selectionEnd: value.length, selectionDirection: "none",
            setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
        };

        controller.slugInput({ event: { target: input, inputType } });

        assert.equal(input.value, expected);
        assert.equal(input.selectionStart, expected.length);
        assert.equal(state.value, expected);
        assert.deepEqual(state.errors, []);
        const changes = dispatched.splice(0);
        assert.deepEqual(changes.map(event => event.type), oldValue === expected ? [] : ["change", "datafield:change"]);
        for (const event of changes) assert.deepEqual(event.detail, { oldValue, newValue: expected });
    }
});

test("x-datafield preserves the selection relative to retained slug characters", () => {
    const state = { value: "ab-cd" };
    const controller = datafieldDefinition.controller({ state });
    const input = {
        value: "-A_B --_cD-", selectionStart: 4, selectionEnd: 9, selectionDirection: "backward",
        setSelectionRange(...range) { this.range = range; }
    };

    controller.slugInput({ event: { target: input } });

    assert.equal(input.value, "ab-cd");
    assert.deepEqual(input.range, [2, 4, "backward"]);
});

test("x-datafield holds a typed separator in the input until the next word or blur", async () => {
    const { controller, dispatched, host, state } = createLifecycleController({ value: "my" });
    state.type = "slug";
    await controller.load();
    host.isConnected = true;
    const input = { value: "", setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; } };
    const edit = text => {
        input.value += text;
        input.selectionStart = input.selectionEnd = input.value.length;
        controller.slugInput({ event: { target: input, inputType: "insertText" } });
    };

    input.value = state.value;
    edit(" ");
    edit("-");
    assert.equal(input.value, "my-");
    assert.equal(input.selectionStart, 3);
    assert.equal(state.value, "my");
    assert.equal(dispatched.length, 0);

    edit("Key");
    assert.equal(state.value, "my-key");
    assert.equal(state.slugDraft, null);
    edit(" ");
    controller.commitSlug({ event: { target: input } });
    assert.equal(input.value, "my-key");
    assert.equal(state.slugDraft, null);
    assert.deepEqual(dispatched.map(event => event.detail.newValue), ["my-key", "my-key"]);

    edit(" ");
    state.value = "Assigned-";
    assert.equal(state.slugDraft, null);
    assert.equal(state.value, "Assigned-");
});

test("x-datafield validates assigned slug values and applies text constraints", async () => {
    const { controller, host, state } = createLifecycleController();
    state.type = "slug";
    await controller.load();
    host.isConnected = true;

    for (const value of ["API-KEY", "my_secret", "café", "valid\n", 123, "-abc", "abc--123", "abc-", "-"]) {
        state.value = value;
        assert.equal(state.errors[0].message, "Invalid slug");
        assert.equal(state.value, value);
    }
    state.value = "abc-123";
    assert.deepEqual(controller.validate(), []);
    state.value = "";
    assert.deepEqual(controller.validate(), []);
    state.required = true;
    assert.equal(controller.validate()[0].message, "Required");

    Object.assign(state, { minlength: 3, maxlength: 6, pattern: "^a" });
    for (const [value, messages] of [
        ["a", ["Too short"]], ["abcdefg", ["Too long"]], ["bcd", ["Invalid format"]], ["abc", []]
    ]) {
        state.value = value;
        assert.deepEqual(controller.validate().map(error => error.message), messages);
    }
});

test("x-datafield list Add appends an empty object when itemDefault is omitted", async () => {
    const list = createListController({ value: null });

    await list.controller.listAdd({});

    assert.deepEqual(list.state.value, [{}]);
    assert.equal(list.valueAssignments(), 1);
});

test("x-datafield list Add deeply clones itemDefault for every new item", async () => {
    const itemDefault = {
        street: "",
        city: "",
        location: { country: "ES" },
        tags: [{ label: "home" }]
    };
    const list = createListController({ itemDefault });

    await list.controller.listAdd({});
    await list.controller.listAdd({});

    assert.deepEqual(list.state.value, [itemDefault, itemDefault]);
    assert.notEqual(list.state.value[0], list.state.value[1]);
    assert.notEqual(list.state.value[0].location, list.state.value[1].location);
    assert.notEqual(list.state.value[0].tags, list.state.value[1].tags);
    assert.notEqual(list.state.value[0].tags[0], list.state.value[1].tags[0]);

    assert.doesNotThrow(() => {
        XTemplateRuntimeUtils.expr.assign(list.state.value[0], [{ kind: "member", name: "street" }], "First");
        XTemplateRuntimeUtils.expr.assign(list.state.value[0], [{ kind: "member", name: "city" }], "Paris");
    });
    list.state.value[0].location.country = "FR";
    list.state.value[0].tags[0].label = "office";

    assert.equal(list.state.value[1].street, "");
    assert.equal(list.state.value[1].city, "");
    assert.equal(list.state.value[1].location.country, "ES");
    assert.equal(list.state.value[1].tags[0].label, "home");
    assert.deepEqual(itemDefault, {
        street: "",
        city: "",
        location: { country: "ES" },
        tags: [{ label: "home" }]
    });
    assert.equal(list.valueAssignments(), 2);
});

test("x-datafield list Add accepts a JSON-style reactive Proxy itemDefault", async () => {
    const original = {
        street: "",
        city: "",
        nested: { values: [1, 2] }
    };
    const itemDefault = new Proxy(original, {});
    const list = createListController({ itemDefault });

    await list.controller.listAdd({});

    assert.deepEqual(list.state.value, [original]);
    assert.notEqual(list.state.value[0], itemDefault);
    assert.notEqual(list.state.value[0].nested, original.nested);
    assert.notEqual(list.state.value[0].nested.values, original.nested.values);
    assert.deepEqual(original, {
        street: "",
        city: "",
        nested: { values: [1, 2] }
    });
});

test("x-datafield list controls keep immutable list updates after adding a default item", async () => {
    const list = createListController({
        value: [{ street: "First", city: "Madrid" }],
        itemDefault: { street: "", city: "" }
    });

    await list.controller.listAdd({});
    assert.deepEqual(list.state.value[1], { street: "", city: "" });

    list.state.value[1].street = "Second";
    await list.controller.listMove(listEvent(list.state.value, 1, { direction: "up" }));
    assert.deepEqual(list.state.value.map(item => item.street), ["Second", "First"]);

    await list.controller.listRemove(listEvent(list.state.value, 1));
    assert.deepEqual(list.state.value, [{ street: "Second", city: "" }]);
    assert.equal(list.valueAssignments(), 3);
});
