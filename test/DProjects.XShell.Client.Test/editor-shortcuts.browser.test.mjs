import test from "node:test";
import { chromiumOnly, runInChromium } from "./helpers/chromium.mjs";

async function verifyEditorShortcuts() {
    // Load the shipped editor, controls, layouts, and keyboard service through the runtime.
    const load = path => import("/resources/" + path);
    const [
        {default: Areas}, {default: Menus}, {default: Navigation}, {default: Shortcuts}, {default: Events}, {default: Logger},
        {default: Services}, {createXPageClass}, {createPageClassFromJsDefinition}, {createComponentClassFromJsDefinition},
        {default: renderEngine}, {default: noRender}, {default: stateEngine}, {default: editor}, {EditorView}, {EntryType}, {default: SchemaLoader}
    ] = await Promise.all([
        "xshell/services/areas.js", "xshell/services/menus.js", "xshell/services/navigation.js", "xshell/services/shortcuts/shortcuts.js",
        "xshell/services/events.js", "xshell/services/logger.js", "xshell/services.js", "xshell/x-page.js",
        "xshell/loaders/page-js.js", "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js", "xshell/render-engines/none.js",
        "xshell/state-engines/proxy.js", "x-filesystem/pages/editor-text.js", "codemirror/vendor/codemirror/6.0.2/codemirror.js",
        "x-filesystem/providers/filesystem.js", "xshell/loaders/schema-json.js"
    ].map(load));
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const waitFor = async (read, message) => {
        for (let attempt = 0; attempt < 100; attempt++) {
            const result = read();
            if (result) return result;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error(message);
    };
    const press = (target, key, modifiers = {ctrlKey: true}) => !target.dispatchEvent(new KeyboardEvent("keydown", {
        key, bubbles: true, composed: true, cancelable: true, ...modifiers
    }));

    // Use real Page instances and EditorSessions backed by a deterministic in-memory provider.
    const defaults = {renderEngine: "x-client", stateEngine: "proxy"};
    const config = {
        app: {basePath: "/app", baseUrl: location.origin + "/app/", label: "Test"},
        xshell: {
            assets: {basePath: "/_assets"}, services: {filesystems: {}},
            ui: {layouts: {main: "test-layout", embed: "test-layout", stack: "x-layout-stack", dialog: "x-layout-dialog"}}
        },
        modules: {x: {defaults: {component: defaults, page: defaults}}}
    };
    const bus = new EventTarget();
    bus.emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, {detail}));
    const logger = new Logger({});
    const areas = new Areas({config, bus}, {default: null, definitions: {}});
    const menus = new Menus({config, bus, areas}, {definitions: {}});
    menus.init();
    areas.init({menus});
    const resolver = {};
    const navigation = new Navigation({logger, areas, menus, config, bus, resolver}, {mode: "path"});
    const pages = new Map();
    const schemaLoader = new SchemaLoader();
    const loader = {async load(resource) {
        // Validate the real definitions, including the shared contract schema.
        if (resource === "schema:component" || resource === "schema:page") {
            return schemaLoader.load("/resources/xshell/schemas/" + resource.slice(7) + ".schema.json");
        }
        if (resource === "state-engine:proxy") return stateEngine;
        if (resource === "render-engine:x-client") return renderEngine;
        if (resource === "render-engine:none") return noRender;
        if (resource.startsWith?.("page:")) return pages.get(new URL(resource.slice(5), location.origin).pathname);
        if (resource.startsWith?.("layout:")) return customElements.get(resource.slice(7));
        return {};
    }};
    const files = new Map([["/first.txt", "first"], ["/second.txt", "second"]]);
    const writes = [];
    let writing = null;
    const provider = {
        getEntry: path => ({name: path.slice(1), type: EntryType.File}),
        loadReadStream: path => new Blob([files.get(path)]).stream(),
        async saveFile(path, blob) {
            const content = await blob.text();
            writes.push([path, content]);
            await writing?.promise;
            files.set(path, content);
            return this.getEntry(path);
        }
    };
    const root = new Services({bus, config, loader, resolver, contracts: {}});
    for (const [name, value] of Object.entries({
        bus, config, loader, resolver, logger, areas, menus, navigation, services: root,
        shortcuts: new Shortcuts({bus, document, logger, menus, navigation}),
        modules: {resolveModuleId: () => "x", getModuleById: () => ({config: config.modules.x})},
        filesystems: {open: async () => provider}, i18n: {}, markdown: {}, dialog: {}, runtime: {uptimeMs: 0},
        timer: {setTimeout: window.setTimeout.bind(window)}
    })) root.register(name, value);
    root.register("events", null, {lifetime: "transient", implementationItem: {class: Events}});
    const services = new Proxy({}, {get: (_, name) => root.resolve(name)});
    const context = {resourceDefinition: {moduleId: "x"}, appBasePath: "/app", services};
    customElements.define("test-layout", class extends HTMLElement {
        constructor() {
            super();
            this.attachShadow({mode: "open"}).innerHTML = '<header><slot name="header-actions"></slot></header><main><slot></slot></main>';
        }
    });
    customElements.define("x-page", createXPageClass(services));
    for (const path of [
        "x/components/x-button.js", "x/components/x-toolbar.js", "x/components/x-code-editor.js", "codemirror/components/codemirror-editor.js",
        "x/layouts/x-layout-stack.js", "x/layouts/x-layout-dialog.js"
    ]) {
        const {default: definition} = await load(path);
        const id = path.split("/").at(-1).slice(0, -3);
        const renderEngine = definition.meta?.renderEngine === "none" ? "none" : "x-client";
        await createComponentClassFromJsDefinition("/" + path, context, {...definition, meta: {...definition.meta, id, renderEngine}});
    }
    for (const [path, definition] of [
        ["/editor.js", editor],
        ["/embedded.js", {template: '<x-page id="inner" src="/inner.js"></x-page>'}],
        ["/inner.js", {template: '<input id="focus"><x-button label="Save child" command="save" shortcut="Ctrl+S" data-file="child"></x-button>'}],
        ["/dialog.js", {template: '<input autofocus><x-button label="Dialog save" command="save" shortcut="Ctrl+S"></x-button>'}]
    ]) pages.set(path, await createPageClassFromJsDefinition(path, context, definition));
    const src = file => "/editor.js?src=memory&path=" + encodeURIComponent(file);
    history.replaceState(null, "", "/app" + src("/first.txt"));
    await navigation.init();
    const first = navigation.getXPage();
    const buttonFor = (page, command) => page.querySelector(`x-button[command="${command}"]`);
    const mirror = page => page?.querySelector("x-code-editor")?.shadowRoot?.querySelector("codemirror-editor")?.shadowRoot?.querySelector(".cm-content");
    const firstContent = await waitFor(() => mirror(first), "The first CodeMirror did not render");
    const firstSave = buttonFor(first, "save");
    const native = button => button.shadowRoot.querySelector("button");
    check(firstSave.shortcut.join(" ") === "Ctrl+S Meta+S", "Save did not receive the shortcut alternatives");
    check(native(firstSave).querySelector("kbd").textContent === "Ctrl+S" && native(firstSave).title === "Ctrl+S" &&
        native(firstSave).getAttribute("aria-keyshortcuts") === "Control+S Meta+S", "Save shortcut hint, tooltip, or accessible metadata is wrong");
    const shortcuts = await root.initialize("shortcuts");

    // Both Save bindings work in CodeMirror and the slotted toolbar, and honor the saving state.
    const setText = (content, value) => {
        const view = EditorView.findFromDOM(content.closest(".cm-editor"));
        view.dispatch({changes: {from: 0, to: view.state.doc.length, insert: value}});
    };
    const commandEvents = [];
    first.addEventListener("command", event => commandEvents.push(event.detail.command));
    const expectWrites = async (count, path, value) => {
        await waitFor(() => writes.length >= count, "Save did not reach the provider");
        check(writes.length === count && writes.at(-1).join() === [path, value].join(), "Save wrote the wrong file, value, or number of times");
    };
    firstContent.focus();
    check(firstContent.matches(":focus"), "CodeMirror did not receive focus");
    setText(firstContent, "control-save");
    writing = Promise.withResolvers();
    check(press(firstContent, "s"), "Ctrl+S was not handled from CodeMirror");
    await expectWrites(1, "/first.txt", "control-save");
    await waitFor(() => firstSave.disabled && native(firstSave).disabled, "Save did not disable during persistence");
    check(!press(firstContent, "s") && commandEvents.length === 1, "The disabled Save button issued another command");
    writing.resolve();
    writing = null;
    await waitFor(() => !native(firstSave).disabled, "Save remained disabled after persistence");
    setText(firstContent, "meta-save");
    check(press(firstContent, "s", {metaKey: true}), "Meta+S was not handled from CodeMirror");
    await expectWrites(2, "/first.txt", "meta-save");
    await waitFor(() => !native(firstSave).disabled, "Save remained disabled after Meta+S");
    const preview = buttonFor(first, "preview");
    preview.focus();
    check(native(preview).matches(":focus"), "The slotted Preview button did not receive focus");
    setText(firstContent, "toolbar-save");
    check(press(native(preview), "s"), "Ctrl+S was not handled from the toolbar slot");
    await expectWrites(3, "/first.txt", "toolbar-save");
    check(commandEvents.join() === "save,save,save", "Save commands were duplicated");

    // Print reads CodeMirror for both modifiers and a click, even when Page state has yet to receive the edit.
    const printed = [];
    window.open = () => {
        const output = document.implementation.createHTMLDocument();
        return {document: output, addEventListener() {}, focus() {}, print() { printed.push(output.querySelector("pre").textContent); }};
    };
    const mirrorHost = firstContent.getRootNode().host;
    mirrorHost.addEventListener("change", event => event.stopPropagation(), true);
    const print = buttonFor(first, "print");
    check(native(print).title === "Print" && native(print).querySelector("kbd").textContent === "Ctrl+P", "Print lost its explicit tooltip or hint");
    firstContent.focus();
    setText(firstContent, "control-print");
    check(press(firstContent, "p"), "Ctrl+P did not prevent the browser action");
    setText(firstContent, "meta-print");
    check(press(firstContent, "p", {metaKey: true}), "Meta+P did not prevent the browser action");
    setText(firstContent, "click-print");
    native(print).click();
    check(printed.join() === "control-print,meta-print,click-print", "Print did not use the current document exactly once per activation");

    // Foreground stack and dialog Pages take precedence over a mounted background editor.
    await navigation.navigate({href: src("/second.txt"), open: "stack"});
    const second = navigation.getXPages().at(-1);
    const secondContent = await waitFor(() => mirror(second), "The stacked CodeMirror did not render");
    secondContent.focus();
    setText(secondContent, "stack-save");
    check(press(secondContent, "s"), "Save was not handled in the foreground editor");
    await expectWrites(4, "/second.txt", "stack-save");
    check(files.get("/first.txt") === "toolbar-save", "The background editor saved unexpectedly");
    await waitFor(() => !native(buttonFor(second, "save")).disabled, "Stack Save remained disabled");

    // Resolve nested embedded Pages through their Page context and use the enclosing stack when needed.
    const embedded = document.createElement("x-page");
    embedded.setAttribute("src", "/embedded.js");
    second.append(embedded);
    const inner = await waitFor(() => {
        const host = embedded.querySelector("#inner");
        return host?.querySelector("#focus") && host;
    }, "Nested Page did not render");
    const input = inner.querySelector("input");
    const childButton = buttonFor(inner, "save");
    await waitFor(() => native(childButton)?.querySelector("kbd"), "Nested Page shortcut button did not render");
    const childEvents = [];
    inner.addEventListener("command", event => childEvents.push(event.detail));
    input.focus();
    check(input.matches(":focus") && press(input, "s"), "The focused nested Page did not handle Ctrl+S");
    check(childEvents.length === 1 && childEvents[0].data.file === "child" && writes.length === 4,
        "The nested Page did not exclusively receive its button's normal command event");
    childButton.shortcut = ["Ctrl+J", "Meta+J"];
    check(press(input, "j", {metaKey: true}) && childEvents.length === 2, "Changing the shortcut property did not replace its binding");
    childButton.style.visibility = "hidden";
    check(!press(input, "j") && childEvents.length === 2, "A hidden button was activated");
    childButton.style.visibility = "";
    childButton.remove();
    check(!press(input, "j"), "An unmounted button retained its shortcut");
    inner.append(childButton);
    await waitFor(() => native(childButton), "The child button did not render on remount");
    check(press(input, "j") && childEvents.length === 3, "The remounted button did not reactivate exactly once");
    setText(secondContent, "enclosing-save");
    check(press(input, "s"), "The enclosing editor did not receive the unclaimed shortcut");
    await expectWrites(5, "/second.txt", "enclosing-save");

    const dialogPromise = navigation.navigate({href: "/dialog.js", open: "dialog"});
    const dialog = await waitFor(() => {
        const host = navigation.getActiveXPage();
        return host?.layout === "dialog" && host.shadowRoot.querySelector("x-layout-dialog")?.shadowRoot.querySelector("dialog")?.open && host;
    }, "The modal dialog did not open");
    const dialogButton = buttonFor(dialog, "save");
    await waitFor(() => native(dialogButton)?.querySelector("kbd"), "Dialog Save did not render");
    let dialogCommands = 0;
    dialog.addEventListener("command", () => dialogCommands++);
    const dialogInput = dialog.querySelector("input");
    dialogInput.focus();
    check(dialogInput.matches(":focus") && press(dialogInput, "s"), "The focused dialog did not handle Ctrl+S");
    check(dialogCommands === 1 && writes.length === 5, "Dialog Save did not stay within the dialog");
    await dialog.close();
    await dialogPromise;
    await waitFor(() => !native(buttonFor(second, "save")).disabled, "Stack Save remained disabled after the dialog closed");
    setText(secondContent, "foreground-save");
    check(press(document.body, "s"), "Save at document focus did not reach the foreground editor");
    await expectWrites(6, "/second.txt", "foreground-save");
    shortcuts.dispose();
    check(!press(input, "s"), "The disposed service handled a Page shortcut");

    // Close the real Stack layout and restore it with no transition, a finished transition, and a cancelled one.
    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = "/resources/x/styles/index.css";
    await new Promise((resolve, reject) => {
        stylesheet.onload = resolve;
        stylesheet.onerror = reject;
        document.head.append(stylesheet);
    });
    const panelFor = host => host.shadowRoot.querySelector("x-layout-stack")?.shadowRoot.querySelector(".panel");
    const hasNav = () => new URLSearchParams(location.search).has("nav");
    let stacked = second;
    for (const animations of ["reduced", "default", "cancelled"]) {
        if (animations === "reduced") document.documentElement.setAttribute("data-animations", "reduced");
        else document.documentElement.removeAttribute("data-animations");
        const panel = await waitFor(() => {
            const panel = panelFor(stacked);
            return panel?.classList.contains("expanded") && panel;
        }, "The Stack panel did not expand");
        check(getComputedStyle(panel).transitionDuration === (animations === "reduced" ? "0s, 0s" : "0.25s, 0.25s"),
            "The Stack panel did not use the requested transition duration");
        await stacked.close();
        await waitFor(() => !hasNav(), "Closing the Stack did not clear nav from the URL");
        if (animations !== "reduced") {
            const closing = await waitFor(() => !panel.classList.contains("expanded") &&
                panel.getAnimations().find(animation => animation.transitionProperty === "transform"),
                "The Stack was removed before its closing transition");
            if (animations === "cancelled") {
                const cancelled = closing.finished.then(() => false, () => true);
                panel.style.transitionProperty = "none";
                check(await cancelled, "The Stack transition did not cancel");
            }
        }
        history.back();
        await waitFor(hasNav, "Browser Back did not restore nav in the URL");
        const closed = stacked;
        stacked = await waitFor(() => {
            const active = navigation.getActiveXPage();
            return !closed.isConnected && active?.layout === "stack" && panelFor(active)?.classList.contains("expanded") && active;
        }, "Browser Back restored the URL without reopening the " + animations + " Stack");
    }
}

test("Editor shortcuts follow Page ownership and Stack Pages reopen on browser Back", chromiumOnly,
    () => runInChromium(verifyEditorShortcuts, ["editor-shortcuts"], {realTime: true}));
