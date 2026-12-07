import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import Services from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services.js";
import Logger from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/logger.js";
import Shortcuts from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/shortcuts/shortcuts.js";
import shortcutsContract from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/contracts/shortcuts.json" with { type: "json" };

const framework = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/", import.meta.url);

for (const enabled of [false, true]) test(`XShell initializes native x-page with ${enabled ? "an active" : "no"} logging provider`, async t => {
    const factoryUrl = new URL("x-page.js", framework).href;
    const rootUrl = new URL("xshell.js", framework).href;
    const hooks = registerHooks({
        resolve(specifier, context, nextResolve) {
            const result = nextResolve(specifier, context);
            if (context.parentURL === factoryUrl) assert.notEqual(result.url, rootUrl);
            return result;
        }
    });
    t.after(() => hooks.deregister());

    // Import the factory before the custom element registry exists.
    globalThis.HTMLElement = class extends EventTarget {
        attachShadow() { this.shadowRoot = { adoptedStyleSheets: [] }; }
    };
    globalThis.CSSStyleSheet ??= class { replaceSync() {} };
    const { createXPageClass } = await import(factoryUrl);
    const StandaloneXPage = createXPageClass({});
    const [localSheet] = new StandaloneXPage().shadowRoot.adoptedStyleSheets;
    assert.ok(localSheet instanceof CSSStyleSheet);

    // Capture the registered class and mimic the synchronous upgrade of an existing element.
    const definitions = new Map();
    globalThis.customElements = {
        define(name, implementation) {
            assert.equal(definitions.has(name), false);
            definitions.set(name, implementation);
        },
        get(name) { return definitions.get(name); }
    };
    globalThis.window = { document: new EventTarget(), customElements };
    const { default: XShell } = await import(rootUrl);
    assert.equal(typeof XShell, "function");
    const xshell = new XShell();
    t.after(() => {
        xshell._bus?._channel.port1.close();
        xshell._bus?._channel.port2.close();
    });
    assert.equal(customElements.get("x-page"), undefined);

    // Register test implementations at the Services boundary for the production initialization path.
    const sharedSheet = new CSSStyleSheet();
    const startup = [];
    const calls = [];
    class StartupLogger extends Logger {
        constructor(dependencies) {
            assert.equal(dependencies.profiles.current.id, "work");
            super(dependencies, enabled ? {provider: "sample", providers: {sample: {implementation: "/startup-logger.js"}}} : {});
        }
    }
    class BootstrapProbe {
        static optionsSchema = {type: "object", additionalProperties: false};
        constructor({logger, profiles}) {
            assert.equal(profiles.current.id, "work");
            logger.info("Module startup");
        }
    }
    const initShortcuts = Shortcuts.prototype.init;
    t.mock.method(Shortcuts.prototype, "init", function () {
        startup.push("shortcuts");
        return initShortcuts.call(this);
    });
    t.mock.method(xshell, "validateConfig", async () => {});
    const initLogger = Logger.prototype.init;
    t.mock.method(Logger.prototype, "init", async function () {
        await initLogger.call(this);
        startup.push("logger");
    });
    t.mock.method(Services.prototype, "init", async function () {
        this.register("profiles", {
            async init() {
                await Promise.resolve();
                this.current = Object.freeze({id:"work"});
                startup.push("profiles");
            }
        });
        this.register("areas", { init() {}, getCurrentArea: () => null });
        this.register("menus", { init() {}, getMenus: () => [] });
        this.register("logger", null, { implementationItem: { class: StartupLogger } });
        this.register("bootstrapProbe", null, { implementationItem: { class: BootstrapProbe } });
        const loader = this.resolve("loader");
        const load = loader.load;
        t.mock.method(loader, "load", function (name, ...args) {
            if (name !== "esm:/startup-logger.js") return load.call(this, name, ...args);
            startup.push("provider load");
            return class { log(level, category, ...values) { calls.push([level, category, ...values]); } };
        });
        this.register("navigation", { init() { startup.push("navigation"); } });
        // Construct the real service through the runtime's options and contract validation.
        this.register("shortcuts", null, {
            implementationItem: { class: Shortcuts },
            contractItem: { contract: shortcutsContract }
        });
        const services = this;
        this.register("modules", { init() { startup.push("modules"); services.resolve("bootstrapProbe"); }, shadowStyleSheets: [sharedSheet] });
        assert.equal(customElements.get("x-page"), undefined);
    });
    const manifestSource = await readFile(new URL("manifest.jsonc", framework), "utf8");
    const { xshell: { resolver } } = JSON.parse(manifestSource.replace(/^\s*\/\/[^\r\n]*/gm, ""));
    await xshell.init({
        app: { basePath: "", baseUrl: framework.href },
        modules: {},
        xshell: { assets: { path: framework.href.slice(0, -1) }, resolver, ui: { components: {} } }
    }, {});

    const XPage = definitions.get("x-page");
    assert.ok(XPage.prototype instanceof HTMLElement);
    assert.equal(customElements.get("x-page"), XPage);
    const [shared, local] = new XPage().shadowRoot.adoptedStyleSheets;
    assert.equal(shared, sharedSheet);
    assert.equal(local, localSheet);

    // Resolve the manifest entry without loading the factory as a Component definition.
    assert.equal(await xshell._loader.load("component:x-page"), XPage);
    assert.deepEqual(xshell._loader.registry, []);
    assert.deepEqual(startup, ["profiles", ...(enabled ? ["provider load"] : []), "logger", "modules", "navigation", "shortcuts"]);
    assert.deepEqual(calls, enabled ? [["info", "bootstrapProbe", "Module startup"]] : []);
    assert.equal(getEventListeners(window.document, "keydown").length, 1);
    await xshell._services.dispose();
    assert.equal(getEventListeners(window.document, "keydown").length, 0);
});
