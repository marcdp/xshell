import assert from "node:assert/strict";
import test from "node:test";

import listViewDefinition from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/components/x-listview.js";
import columnDefinition from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/components/x-listview-column.js";
import itemDefinition from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/components/x-listview-item.js";

const contract = listViewDefinition.contract;
const itemContract = itemDefinition.contract;

class TestCustomEvent {
    constructor(type, options = {}) {
        this.type = type;
        Object.assign(this, options);
    }
}

class TestMutationObserver {
    static instances = [];

    constructor(callback) {
        this.callback = callback;
        TestMutationObserver.instances.push(this);
    }

    observe(target, options) {
        this.target = target;
        this.options = options;
    }

}

globalThis.CustomEvent ??= TestCustomEvent;
globalThis.MutationObserver = TestMutationObserver;
globalThis.document ??= {activeElement:{localName:"x-listview"}};

function createAttributeHost(localName, attributes = {}) {
    const values = new Map(Object.entries(attributes).map(([name, value]) => [name, String(value)]));
    return {
        localName,
        getAttribute(name) { return values.has(name) ? values.get(name) : null; },
        setAttribute(name, value) { values.set(name, String(value)); },
        removeAttribute(name) { values.delete(name); },
        toggleAttribute(name, force) {
            if (force) values.set(name, "");
            else values.delete(name);
        },
        hasAttribute(name) { return values.has(name); }
    };
}

function createItem(label, attributes = {}) {
    const item = createAttributeHost("x-listview-item", attributes);
    item.label = label;
    item.category = attributes.category || "";
    item.href = attributes.href || "";
    item.path = attributes.path || "";
    item.value = attributes.value ?? null;
    item.selected = Boolean(attributes.selected);
    item.events = [];
    item.dispatchEvent = event => { item.events.push(event); return true; };
    item.closest = selector => selector === "x-listview-item" ? item : null;
    item.focus = () => { item.focused = true; };
    item.scrollIntoView = options => { item.scrolled = options; };
    item.activate = () => { item.activated = true; };
    item.shadowRoot = {
        querySelector() { return null; }
    };
    return item;
}

function createColumn(width) {
    return createAttributeHost("x-listview-column", width === undefined ? {} : {width});
}

function createListView(options = {}) {
    const items = options.items || [];
    const columns = options.columns || [];
    const head = createAttributeHost("x-listview-head");
    const body = createAttributeHost("x-listview-body");
    const listeners = new Map();
    const styles = new Map();
    const collection = {focus() { this.focused = true; }};
    const host = {
        style: {
            setProperty(name, value) { styles.set(name, value); },
            removeProperty(name) { styles.delete(name); }
        },
        shadowRoot: {
            querySelector(selector) { return selector === '[ref="items"]' ? collection : null; }
        },
        addEventListener(name, listener) { listeners.set(name, listener); },
        querySelectorAll(selector) {
            if (selector === ":scope > x-listview-head > x-listview-column") return columns;
            if (selector === ":scope > x-listview-body > x-listview-item") return items;
            if (selector === "x-listview-item") return items;
            return [];
        },
        checkVisibility() { return true; }
    };
    const state = {
        view: options.view ?? contract.properties.view.default,
        views: options.views ?? contract.properties.views.default,
        multiple: options.multiple ?? contract.properties.multiple.default,
        activateOnClick: options.activateOnClick ?? contract.properties.activateOnClick.default,
        autoScroll: options.autoScroll ?? contract.properties.autoScroll.default,
        availableViews: []
    };
    const events = {on() {}};
    const timer = {setTimeout(callback) { callback(); }};
    const controller = listViewDefinition.controller({state, events, host, timer});
    return {controller, host, listeners, state, styles};
}

function pointerEvent(path) {
    return {
        target: path[0],
        composedPath() { return path; },
        preventDefault() { this.defaultPrevented = true; }
    };
}

test("x-listview defaults to list and preserves each supported explicit view", () => {
    assert.equal(contract.properties.view.default, "list");
    for (const view of ["list", "details", "icons", "tiles"]) {
        const {controller, state} = createListView({view});
        controller.refreshViews();
        assert.equal(state.view, view);
    }
});

test("x-listview normalizes, validates, and deduplicates selectable views", () => {
    const {controller, state} = createListView({view:"tiles", views:" LIST, details, list, nope, icons "});
    controller.refreshViews();
    assert.deepEqual(state.availableViews, ["list", "details", "icons"]);
    assert.equal(state.view, "list");
});

test("x-listview renders the selector only for two or more normalized views", () => {
    assert.match(listViewDefinition.template, /state\.availableViews\.length > 1/);
    assert.match(listViewDefinition.template, /<x-dropdown/);
    assert.match(listViewDefinition.template, /<x-menuitem/);
});

test("changing views preserves item selection and propagates presentation state", () => {
    const selected = createItem("Selected", {selected:true});
    const other = createItem("Other");
    const {controller, state, styles} = createListView({items:[selected, other], view:"list", views:"list,details"});
    controller.refreshViews();
    state.view = "details";
    controller.refreshView();
    assert.equal(selected.selected, true);
    assert.equal(styles.get("--x-listview-view"), "'details'");
    assert.match(itemDefinition.style, /@container style\(--x-listview-view: 'details'\)/);
});

test("details grid tracks use declarative widths and the default track", () => {
    const {controller, styles} = createListView({columns:[
        createColumn("minmax(12em, 2fr)"),
        createColumn(),
        createColumn("8em")
    ]});
    controller.refresh();
    assert.equal(styles.get("--x-listview-grid-template-columns"), "minmax(12em, 2fr) minmax(0, 1fr) 8em");
});

test("column headers accept arbitrary default-slot content with a label fallback", () => {
    assert.match(columnDefinition.template, /<slot>[\s\S]*state\.label[\s\S]*<\/slot>/);
    assert.match(columnDefinition.style, /::slotted\(\*\)/);
    assert.match(columnDefinition.style, /\.content span \{padding-left:/);
});

test("x-listview-item exposes an attribute-enabled, state-backed generic value", () => {
    assert.deepEqual(itemContract.properties.value, {
        type:"any",
        default:null,
        attribute:true,
        state:true,
        description:"Application-defined value identifying this list item."
    });
});

test("selection detail preserves exact values, order, and existing paths", () => {
    const firstValue = {id:42};
    const secondValue = 20;
    const first = createItem("First", {path:"/first", value:firstValue});
    const second = createItem("Second", {path:"/second", value:secondValue});
    const {controller} = createListView({items:[first, second], multiple:true});
    const detail = controller.getEventDetail(second, [first, second]);
    assert.strictEqual(detail.value, secondValue);
    assert.strictEqual(detail.values[0], firstValue);
    assert.deepEqual(detail.values, [firstValue, secondValue]);
    assert.equal(detail.path, "/second");
    assert.deepEqual(detail.paths, ["/first", "/second"]);
});

test("pointer and keyboard selection expose generic values without requiring paths", async () => {
    const firstValue = {id:1};
    const secondValue = {id:2};
    const first = createItem("First", {selected:true, value:firstValue});
    const second = createItem("Second", {value:secondValue});
    const {controller, host} = createListView({items:[first, second]});
    await controller.click({event:pointerEvent([second, host])});
    assert.strictEqual(second.events.at(-1).detail.value, secondValue);
    assert.strictEqual(second.events.at(-1).detail.values[0], secondValue);
    const up = pointerEvent([]);
    up.key = "ArrowUp";
    controller.keydown({event:up});
    assert.strictEqual(first.events.at(-1).detail.value, firstValue);
    assert.strictEqual(first.events.at(-1).detail.values[0], firstValue);
});

test("double-click and Enter activation expose value collections with unchanged path collections", () => {
    const firstValue = {id:1};
    const secondValue = {id:2};
    const first = createItem("First", {path:"/first", value:firstValue, selected:true});
    const second = createItem("Second", {path:"/second", value:secondValue, selected:true});
    const {controller} = createListView({items:[first, second], multiple:true});
    controller.dblClick({event:{target:{closest() { return second; }}}});
    const doubleClickDetail = second.events.at(-1).detail;
    assert.strictEqual(doubleClickDetail.value, secondValue);
    assert.deepEqual(doubleClickDetail.values, [secondValue]);
    assert.deepEqual(doubleClickDetail.paths, ["/second"]);
    const enter = pointerEvent([]);
    enter.key = "Enter";
    controller.keydown({event:enter});
    const enterDetail = first.events.at(-1).detail;
    assert.strictEqual(enterDetail.value, firstValue);
    assert.deepEqual(enterDetail.values, [firstValue, secondValue]);
    assert.deepEqual(enterDetail.paths, ["/first", "/second"]);
});

test("single pointer selection replaces the previous item and emits useful detail", async () => {
    const first = createItem("First", {selected:true, path:"/first"});
    const second = createItem("Second", {path:"/second", value:2});
    const {controller, host} = createListView({items:[first, second]});
    await controller.click({event:pointerEvent([second, host])});
    assert.equal(first.selected, false);
    assert.equal(second.selected, true);
    assert.equal(second.events.at(-1).type, "select");
    assert.deepEqual(second.events.at(-1).detail, {path:"/second", paths:["/second"], value:2, values:[2]});
});

test("Ctrl toggles individual items and Shift selects a range", async () => {
    const items = [createItem("First"), createItem("Second"), createItem("Third")];
    const {controller, host} = createListView({items, multiple:true});
    const click = (item, modifiers) => controller.click({event:{...pointerEvent([item, host]), ...modifiers}});
    await click(items[0], {ctrlKey:true});
    await click(items[1], {ctrlKey:true});
    assert.deepEqual(items.map(item => item.selected), [true, true, false]);
    await click(items[0], {ctrlKey:true});
    assert.deepEqual(items.map(item => item.selected), [false, true, false]);
    await click(items[2], {shiftKey:true});
    assert.deepEqual(items.map(item => item.selected), [true, true, true]);
});

test("keyboard navigation supports arrows, PageUp, PageDown, and Enter activation", async () => {
    const items = Array.from({length: 15}, (_, index) => createItem("Item " + index, {selected:index === 0, href:"page.js"}));
    const {controller} = createListView({items});
    const press = async key => {
        const event = {...pointerEvent([]), key};
        await controller.keydown({event});
        assert.equal(event.defaultPrevented, true);
    };

    for (const [key, index] of [["ArrowDown", 1], ["PageDown", 11], ["ArrowUp", 10], ["PageUp", 0]]) {
        await press(key);
        assert.deepEqual(items.filter(item => item.selected), [items[index]]);
    }
    await press("Enter");
    assert.equal(items[0].activated, true);
});

test("clicking the empty list surface preserves selection", async () => {
    const item = createItem("Item", {selected:true});
    const surface = {closest() { return null; }};
    const {controller, host} = createListView({items:[item]});
    await controller.click({event:pointerEvent([surface, host])});
    assert.equal(item.selected, true);
    assert.equal(item.events.length, 0);
});

test("listbox selection skips disabled options and supports activation from an external control", async () => {
    const first = createItem("First", {role:"option", path:"first", value:{id:1}});
    const disabled = createItem("Disabled", {role:"option", path:"disabled", "aria-disabled":"true"});
    const last = createItem("Last", {role:"option", path:"last", value:{id:3}});
    const {controller, host} = createListView({items:[first, disabled, last], activateOnClick:true});
    controller.select("first");
    controller.moveSelection(1);
    assert.equal(first.getAttribute("aria-selected"), "false");
    assert.equal(last.getAttribute("aria-selected"), "true");
    assert.equal(last.events[0].type, "select");
    controller.activateSelection();
    assert.strictEqual(last.events.at(-1).detail.value, last.value);
    await controller.click({event:pointerEvent([disabled, host])});
    assert.equal(disabled.events.length, 0);
    assert.equal(last.selected, true);
    await controller.click({event:pointerEvent([first, host])});
    assert.deepEqual(first.events.map(event => event.type), ["select", "activate"]);
    assert.equal(first.getAttribute("aria-selected"), "true");
    controller.clear();
    controller.activateSelection();
    assert.equal(first.events.length, 2);
});

test("details items expose the default slot for additional cells without duplicating templates", () => {
    assert.equal(itemContract.slots[""].description.length > 0, true);
    assert.equal((itemDefinition.template.match(/<slot><\/slot>/g) || []).length, 1);
    assert.equal((itemDefinition.template.match(/class="row"/g) || []).length, 1);
    assert.match(itemDefinition.style, /grid-template-columns: var\(--x-listview-grid-template-columns\)/);
});

test("dynamic insertions and removals refresh indexes and grouping without overwriting category", async () => {
    const first = createItem("First", {category:"Documents"});
    const items = [first];
    const {controller} = createListView({items, view:"details"});
    await controller.load();
    const observer = TestMutationObserver.instances.at(-1);

    const second = createItem("Second", {category:"Documents"});
    items.push(second);
    observer.callback([{type:"childList"}]);
    await Promise.resolve();
    assert.equal(first.index, 0);
    assert.equal(second.index, 1);
    assert.equal(first.category, "Documents");
    assert.equal(second.category, "Documents");
    assert.equal(first.hasAttribute("data-category-visible"), true);
    assert.equal(second.hasAttribute("data-category-visible"), false);

    items.shift();
    observer.callback([{type:"childList"}]);
    await Promise.resolve();
    assert.equal(second.index, 0);
});

test("load observes item mutations and routes focus and keyboard events", () => {
    const item = createItem("Item", {path:"/item"});
    const {controller, host, listeners} = createListView({items:[item]});
    controller.load();
    const observer = TestMutationObserver.instances.at(-1);
    assert.equal(observer.target, host);
    assert.equal(observer.options.subtree, true);
    assert.deepEqual(observer.options.attributeFilter, ["width", "category", "selected"]);
    assert.deepEqual([...listeners.keys()].sort(), ["focusin", "keydown"]);
    assert.match(listViewDefinition.template, /x-on:click="click" x-on:dblClick="dblClick"/);
    listeners.get("focusin")();
    assert.equal(item.focused, true);
    assert.deepEqual(item.events[0].detail.paths, ["/item"]);
});

test("auto-scroll runs only when the item collection grows", async () => {
    const first = createItem("First");
    const items = [first];
    const {controller} = createListView({items, autoScroll:true});
    await controller.load();
    controller.refreshView();
    assert.equal(first.scrolled, undefined);

    const second = createItem("Second");
    items.push(second);
    TestMutationObserver.instances.at(-1).callback([{type:"childList"}]);
    await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 35));
    assert.deepEqual(second.scrolled, {block:"end", behavior:"smooth"});
});
