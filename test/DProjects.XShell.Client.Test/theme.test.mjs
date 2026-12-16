import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import ThemeContract from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/contracts/theme.json" with { type: "json" };
import XModule from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/module.js";
import appearanceDefinition from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/appearance.js";
import languageDefinition from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/i18n.js";
import Theme from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/services/theme.js";
import Events from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/events.js";
import Services from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import ServiceSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/service.schema.json" with { type: "json" };
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with { type: "json" };
import { chromiumOnly, runInChromium } from "./helpers/chromium.mjs";

const stylesDirectory = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x/styles/", import.meta.url);
const css = readFileSync(new URL("index.css", stylesDirectory), "utf8");
const xDirectory = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x/", import.meta.url);
const xshellDirectory = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/", import.meta.url);
const animationsKey = "xshell.theme.animations";

async function withThemeEnvironment(saved, callback) {
    const attributes = new Map([["data-theme", "stale"], ["data-animations", "stale"]]);
    const storage = new Map();
    const emitted = [];
    const properties = new Map(), mutations = [];
    const profiles = { current: {} };
    const events = new Events();
    const bus = new EventTarget();
    bus.emit = (type, detail) => {
        if (type !== "profiles:changed") emitted.push({ type, detail });
        bus.dispatchEvent(new CustomEvent(type, { detail }));
    };
    const preferences = {
        async get(name, defaultValue) { return storage.has(name) ? storage.get(name) : defaultValue; },
        async set(name, value) { storage.set(name, value); }
    };
    if (saved !== undefined) storage.set("xshell.theme", saved);

    const originalDocument = globalThis.document;

    globalThis.document = {
        documentElement: {
            style: {
                getPropertyValue(name) { return properties.get(name) ?? ""; },
                setProperty(name, value) { mutations.push([name, value]); properties.set(name, value); },
                removeProperty(name) { mutations.push([name]); properties.delete(name); }
            },
            removeAttribute(name) { attributes.delete(name); },
            setAttribute(name, value) { attributes.set(name, value); }
        }
    };
    try {
        await callback({
            attributes,
            storage,
            preferences,
            emitted,
            bus, profiles, events, properties, mutations
        });
    } finally {
        events.dispose();
        if (originalDocument === undefined) delete globalThis.document;
        else globalThis.document = originalDocument;
    }
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test("X theme variables use one native light-dark definition", () => {
    assert.match(css, /:root\s*\{[\s\S]*?color-scheme:\s*light dark;/);
    assert.match(css, /:root\[data-theme="light"\]\s*\{\s*color-scheme:\s*light;/);
    assert.match(css, /:root\[data-theme="dark"\]\s*\{\s*color-scheme:\s*dark;/);

    const expectedDeclarations = [
        "--x-color-background-page: light-dark(#FFFFFF, #121314);",
        "--x-color-text: light-dark(#303030, #DDDDDD);",
        "--x-layout-main-border: 1px light-dark(#B4B4BB, #313236) solid;",
        "--x-button-background: light-dark(var(--x-color-background), transparent);",
        "--x-datafield-border-focus: light-dark(#444444, #888899);",
        "--x-tooltip-color: light-dark(#666666, #999999);"
    ];
    for (const declaration of expectedDeclarations) assert.ok(css.includes(declaration), declaration);

    for (const name of [
        "--x-color-text", "--x-color-background-page",
        "--x-layout-main-border", "--x-markdown-code-color", "--x-button-background",
        "--x-datafield-border", "--x-dropdown-background", "--x-notice-background-info",
        "--x-object-string", "--x-skeleton-background", "--x-tooltip-background"
    ]) {
        assert.equal(css.match(new RegExp(`${name.replaceAll("-", "\\-")}:`, "g"))?.length, 1, `${name} is declared once`);
    }

    assert.equal(existsSync(new URL("light.css", stylesDirectory)), false);
    assert.equal(existsSync(new URL("dark.css", stylesDirectory)), false);
    assert.doesNotMatch(css, /@import\s+url\(["'](?:light|dark)\.css["']\)/);
});

test("the datafield border retains its theme-specific width", () => {
    assert.match(css, /--x-datafield-border-width:\s*\.1em;/);
    assert.match(css, /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root:not\(\[data-theme\]\)\s*\{\s*--x-datafield-border-width:\s*\.05em;/);
    assert.match(css, /:root\[data-theme="dark"\]\s*\{\s*--x-datafield-border-width:\s*\.05em;/);
});

test("theme initializes missing and invalid preferences to system", async () => {
    for (const saved of [undefined, "sepia"]) {
        await withThemeEnvironment(saved, async ({ attributes, bus, emitted, preferences, profiles, events }) => {
            const theme = new Theme({ bus, preferences, profiles, events });
            await settle();

            assert.equal(theme.mode, "system");
            assert.deepEqual(theme.getModes(), ["system", "light", "dark"]);
            assert.equal(attributes.has("data-theme"), false);
            assert.deepEqual(emitted, []);
        });
    }
});

test("theme restores saved light and dark preferences", async () => {
    for (const saved of ["light", "dark"]) {
        await withThemeEnvironment(saved, async ({ attributes, bus, emitted, preferences, profiles, events }) => {
            const theme = new Theme({ bus, preferences, profiles, events });
            await settle();

            assert.equal(theme.mode, saved);
            assert.equal(attributes.get("data-theme"), saved);
            assert.deepEqual(emitted, [{ type: "x:theme:changed", detail: { mode: saved, animations: "default" } }]);
        });
    }
});

test("setMode applies and announces changes immediately, then persists them in order", async () => {
    await withThemeEnvironment("system", async ({ attributes, storage, bus, emitted, preferences, profiles, events }) => {
        const theme = new Theme({ bus, preferences, profiles, events });
        await settle();
        const snapshots = [];
        bus.emit = (type, detail) => {
            snapshots.push({ mode: theme.mode, attribute: attributes.get("data-theme"), stored: storage.get("xshell.theme") });
            emitted.push({ type, detail });
        };

        theme.setMode("light");
        assert.equal(theme.mode, "light");
        assert.equal(attributes.get("data-theme"), "light");
        assert.equal(storage.get("xshell.theme"), "system");

        theme.setMode("dark");
        assert.equal(attributes.get("data-theme"), "dark");

        theme.setMode("system");
        await settle();
        assert.equal(attributes.has("data-theme"), false);
        assert.equal(storage.get("xshell.theme"), "system");
        assert.deepEqual(emitted, [
            { type: "x:theme:changed", detail: { mode: "light", animations: "default" } },
            { type: "x:theme:changed", detail: { mode: "dark", animations: "default" } },
            { type: "x:theme:changed", detail: { mode: "system", animations: "default" } }
        ]);
        assert.deepEqual(snapshots.map(item => [item.mode, item.attribute]), [["light", "light"], ["dark", "dark"], ["system", undefined]]);
        assert.equal(emitted.some(event => event.type === "xshell:theme:change"), false);
    });
});

test("toggleMode cycles system, light, dark, and system with one event per change", async () => {
    await withThemeEnvironment("system", async ({ storage, bus, emitted, preferences, profiles, events }) => {
        const theme = new Theme({ bus, preferences, profiles, events });
        await settle();

        theme.toggleMode();
        assert.equal(theme.mode, "light");
        assert.equal(emitted.length, 1);
        theme.toggleMode();
        assert.equal(theme.mode, "dark");
        assert.equal(emitted.length, 2);
        theme.toggleMode();
        await settle();
        assert.equal(theme.mode, "system");
        assert.equal(emitted.length, 3);
        assert.equal(storage.get("xshell.theme"), "system");
        assert.deepEqual(emitted, [
            { type: "x:theme:changed", detail: { mode: "light", animations: "default" } },
            { type: "x:theme:changed", detail: { mode: "dark", animations: "default" } },
            { type: "x:theme:changed", detail: { mode: "system", animations: "default" } }
        ]);
    });
});

test("invalid and repeated modes do not apply or emit notifications", async () => {
    await withThemeEnvironment("light", async ({ attributes, storage, bus, emitted, preferences, profiles, events }) => {
        const theme = new Theme({ bus, preferences, profiles, events });
        await settle();

        theme.setMode("sepia");
        theme.setMode("light");
        assert.equal(theme.mode, "light");
        assert.equal(attributes.get("data-theme"), "light");
        assert.equal(storage.get("xshell.theme"), "light");
        assert.deepEqual(emitted, [{ type: "x:theme:changed", detail: { mode: "light", animations: "default" } }]);

        theme.setMode("dark");
        theme.setMode("dark");
        assert.deepEqual(emitted.slice(1), [
            { type: "x:theme:changed", detail: { mode: "dark", animations: "default" } }
        ]);
    });
});

test("a selection during restoration wins over the saved theme", async () => {
    await withThemeEnvironment("dark", async ({ attributes, storage, bus, emitted, preferences, profiles, events }) => {
        let finishRead;
        preferences.get = (name, fallback) => name === "xshell.theme" ? new Promise(resolve => { finishRead = resolve; }) : fallback;
        const theme = new Theme({ bus, preferences, profiles, events });
        theme.setMode("light");
        finishRead("dark");
        await settle();
        assert.equal(theme.mode, "light");
        assert.equal(attributes.get("data-theme"), "light");
        assert.equal(storage.get("xshell.theme"), "light");
        assert.deepEqual(emitted, [{type:"x:theme:changed", detail:{mode:"light", animations: "default"}}]);
    });
});

test("theme read and write failures leave the UI responsive", async () => {
    await withThemeEnvironment(undefined, async ({ attributes, bus, preferences, profiles, events }) => {
        preferences.get = async () => { throw new Error("read failed"); };
        let writes = 0;
        preferences.set = async () => { writes++; throw new Error("write failed"); };
        const theme = new Theme({ bus, preferences, profiles, events });
        await settle();
        theme.setMode("dark");
        theme.toggleMode();
        await settle();
        assert.equal(theme.mode, "system");
        assert.equal(attributes.has("data-theme"), false);
        assert.equal(writes, 2);
    });
});

test("Theme initializes from valid Profile color and ignores the retired preference", async () => {
    for (const [current, expected] of [[undefined, undefined], [{}, undefined], [{color:"#abc"}, undefined],
        [{color:"#123456\n"}, undefined], [{color:"var(--arbitrary)"}, undefined], [{color:"#DC2626"}, "#dc2626"]]) {
        await withThemeEnvironment(undefined, async ({bus, preferences, profiles, events, storage, properties, emitted}) => {
            profiles.current = current;
            const oldKey = "xshell.theme.accent";
            storage.set(oldKey, "purple");
            const reads = [];
            const get = preferences.get;
            preferences.get = (name, fallback) => { reads.push(name); return get(name, fallback); };
            new Theme({bus, preferences, profiles, events});
            assert.equal(properties.get("--x-profile-color"), expected);
            await settle();
            assert.deepEqual(reads, ["xshell.theme", animationsKey]);
            assert.deepEqual([...storage], [[oldKey, "purple"]]);
            assert.deepEqual(emitted, []);
        });
    }
});

test("Profile notifications update only the effective color and respect service event disposal", async () => {
    await withThemeEnvironment("dark", async ({bus, preferences, profiles, events, storage, mutations, properties, emitted}) => {
        storage.set(animationsKey, "reduced");
        profiles.current = {id:"default", color:"#000080"};
        new Theme({bus, preferences, profiles, events});
        await settle();
        emitted.length = 0;

        // A notification can also be raised for an inactive Profile or a label edit.
        bus.emit("profiles:changed");
        profiles.current = {...profiles.current, label:"Renamed", color:"#000080"};
        bus.emit("profiles:changed");
        assert.deepEqual(mutations, [["--x-profile-color", "#000080"]]);
        assert.deepEqual(emitted, []);

        profiles.current = {...profiles.current, color:"#DC2626"};
        bus.emit("profiles:changed");
        assert.equal(properties.get("--x-profile-color"), "#dc2626");
        profiles.current = {...profiles.current, color:"#dc2626"};
        bus.emit("profiles:changed");
        assert.equal(mutations.length, 2);

        profiles.current = {id:"default"};
        bus.emit("profiles:changed");
        assert.deepEqual(mutations.at(-1), ["--x-profile-color"]);
        assert.equal(properties.has("--x-profile-color"), false);
        assert.deepEqual(emitted, Array(2).fill({type:"x:theme:changed", detail:{mode:"dark", animations:"reduced"}}));
        assert.deepEqual([...storage], [["xshell.theme", "dark"], [animationsKey, "reduced"]]);

        events.dispose();
        profiles.current = {color:"#ffffff"};
        bus.emit("profiles:changed");
        assert.equal(mutations.length, 3);
    });
});

test("animations default to 250ms and reject unsupported preferences", async () => {
    assert.match(css, /:root\s*\{[^}]*--x-transition-duration:\s*250ms;/);
    assert.match(css, /:root\[data-animations="reduced"\]\s*\{\s*--x-transition-duration:\s*0ms;/);
    for (const saved of [undefined, "unsupported"]) {
        await withThemeEnvironment(undefined, async ({ attributes, storage, bus, emitted, preferences, profiles, events }) => {
            if (saved !== undefined) storage.set(animationsKey, saved);
            const theme = new Theme({ bus, preferences, profiles, events });
            assert.equal(theme.animations, "default");
            assert.equal(attributes.has("data-animations"), false);
            await settle();
            for (const invalid of ["unsupported", "Reduced", null, true, "default"]) theme.setAnimations(invalid);
            await settle();
            assert.equal(theme.animations, "default");
            assert.equal(attributes.has("data-animations"), false);
            assert.equal(storage.get(animationsKey), saved);
            assert.deepEqual(emitted, []);
        });
    }
});

test("animation changes apply immediately and restore independently of theme mode", async () => {
    await withThemeEnvironment("dark", async ({ attributes, storage, bus, emitted, preferences, profiles, events }) => {
        let theme = new Theme({ bus, preferences, profiles, events });
        await settle();

        theme.setAnimations("reduced");
        assert.equal(theme.animations, "reduced");
        assert.equal(attributes.get("data-animations"), "reduced");
        assert.equal(attributes.get("data-theme"), "dark");
        assert.deepEqual(emitted.at(-1), { type: "x:theme:changed", detail: { mode: "dark", animations: "reduced" } });
        assert.equal(storage.has(animationsKey), false);

        theme.setMode("light");
        assert.equal(theme.animations, "reduced");
        assert.equal(attributes.get("data-animations"), "reduced");
        await settle();
        assert.equal(storage.get(animationsKey), "reduced");

        theme = new Theme({ bus, preferences, profiles, events });
        await settle();
        assert.equal(theme.animations, "reduced");
        assert.equal(attributes.get("data-animations"), "reduced");
        assert.deepEqual(emitted.at(-1), { type: "x:theme:changed", detail: { mode: "light", animations: "reduced" } });

        theme.setAnimations("default");
        assert.equal(theme.animations, "default");
        assert.equal(attributes.has("data-animations"), false);
        assert.equal(attributes.get("data-theme"), "light");
        await settle();
        assert.equal(storage.get(animationsKey), "default");
    });
});

test("rapid animation selections beat a delayed restore and persist in selection order", async () => {
    await withThemeEnvironment(undefined, async ({ attributes, storage, bus, preferences, profiles, events }) => {
        const read = Promise.withResolvers(), firstWrite = Promise.withResolvers();
        const writes = [];
        const { get, set } = preferences;
        preferences.get = (name, fallback) => name === animationsKey ? read.promise : get(name, fallback);
        preferences.set = async (name, value) => {
            if (name === animationsKey) {
                writes.push(value);
                if (writes.length === 1) await firstWrite.promise;
            }
            await set(name, value);
        };
        const theme = new Theme({ bus, preferences, profiles, events });
        theme.setAnimations("reduced");
        theme.setAnimations("default");
        theme.setAnimations("default");
        read.resolve("reduced");
        await settle();
        assert.deepEqual(writes, ["reduced"]);
        assert.equal(theme.animations, "default");
        assert.equal(attributes.has("data-animations"), false);

        theme.setMode("dark");
        await settle();
        assert.equal(storage.get("xshell.theme"), "dark");
        firstWrite.resolve();
        await settle();
        assert.deepEqual(writes, ["reduced", "default"]);
        assert.equal(storage.get(animationsKey), "default");
    });
});

test("explicitly selecting Default during initialization beats a delayed saved animations preference", async () => {
    await withThemeEnvironment(undefined, async ({ attributes, storage, bus, emitted, preferences, profiles, events }) => {
        const read = Promise.withResolvers();
        const { get } = preferences;
        preferences.get = (name, fallback) => name === animationsKey ? read.promise : get(name, fallback);
        const theme = new Theme({ bus, preferences, profiles, events });
        theme.setAnimations("default");
        read.resolve("reduced");
        await settle();
        assert.equal(theme.animations, "default");
        assert.equal(attributes.has("data-animations"), false);
        assert.equal(storage.get(animationsKey), "default");
        assert.deepEqual(emitted, []);
    });
});

test("theme contract validates and the configured service resolves as a singleton", async () => {
    assert.equal(new JsonValidator().validate(ThemeContract, ServiceSchema, {"./contract.schema.json":ContractSchema}).valid, true);
    const {mode, animations} = ThemeContract.events["x:theme:changed"].detail;
    assert.ok(mode.required && animations.required);
    assert.equal(mode.type, "string");
    assert.deepEqual(Object.keys(ThemeContract.events["x:theme:changed"].detail), ["mode", "animations"]);
    assert.equal(animations.type, "string");
    assert.deepEqual(ThemeContract.properties.animations.enum, ["default", "reduced"]);
    assert.deepEqual(ThemeContract.methods.setAnimations.parameters[0].enum, ThemeContract.properties.animations.enum);
    assert.equal(Object.hasOwn(ThemeContract.events, "xshell:theme:change"), false);

    await withThemeEnvironment("dark", async ({ bus, preferences, profiles, events }) => {
        const contractItem = {
            id: "theme",
            url: "https://example.test/contracts/theme.json",
            moduleId: "x",
            contract: ThemeContract,
            size: 1,
            status: "loaded",
            time: 0
        };
        const config = {
            app: { baseUrl: "https://example.test/" },
            modules: { x: { files: [{ path: "/services/theme.js", size: 1 }] } },
            xshell: { services: { theme: { contract: "theme", implementation: "/services/theme.js", lifetime: "singleton" } } }
        };
        const services = new Services({
            config,
            loader: { async load() { return Theme; } },
            contracts: { getContractItemById() { return contractItem; } },
            resolver: { resolve() { return { definition: { moduleId: "x" } }; } }
        });

        services.register("bus", bus);
        services.register("preferences", preferences);
        services.register("profiles", profiles);
        services.register("events", events);
        await services.init();
        assert.equal(services.getServiceInfo("theme").state, "");
        const theme = services.resolve("theme");
        await settle();
        assert.strictEqual(services.resolve("theme"), theme);
        assert.equal(theme.mode, "dark");
        assert.equal(services.getServiceInfo("theme").state, "created");
    });
});

test("XShell initializes services before modules and navigation", () => {
    const source = readFileSync(new URL("xshell.js", xshellDirectory), "utf8");
    const servicesInit = source.indexOf("await this._services.init()");
    const modulesResolve = source.indexOf('await this._services.initialize("modules")');
    const areasResolve = source.indexOf('const areas = this._services.resolve("areas")');
    const areasInit = source.indexOf("areas.init({ menus })");
    const navigationInit = source.indexOf('await this._services.initialize("navigation")');

    assert.ok(servicesInit >= 0);
    assert.ok(areasResolve > servicesInit);
    assert.ok(modulesResolve > areasResolve);
    assert.ok(areasInit > modulesResolve);
    assert.ok(navigationInit > areasInit);
});

test("the x module registers and resolves theme through controller injection", () => {
    const moduleConfig = readFileSync(new URL("index.jsonc", xDirectory), "utf8");
    let resolutions = 0;

    assert.match(moduleConfig, /"theme"\s*:\s*\{\s*"contract"\s*:\s*"theme"\s*,\s*"implementation"\s*:\s*"\/services\/theme\.js"/);
    assert.equal(existsSync(new URL("module.js", xDirectory)), true);
    new XModule({ get theme() { resolutions++; return {}; } });
    assert.equal(resolutions, 1);

    const source = readFileSync(new URL("module.js", xDirectory), "utf8");
    assert.doesNotMatch(source, /localStorage|setTheme|toggleTheme|xshell:theme:change|x:theme:changed/);
});

test("Appearance follows service changes and forwards only new selections", () => {
    const listeners = new Map(), selected = [];
    const state = structuredClone(appearanceDefinition.state);
    const theme = {
        mode: "dark",
        animations: "reduced",
        getModes() { return ["system", "light", "dark"]; },
        setMode(mode) { this.mode = mode; selected.push(["mode", mode]); },
        setAnimations(animations) { this.animations = animations; selected.push(["animations", animations]); }
    };
    const controller = appearanceDefinition.controller({
        state, theme, bus: {}, page: {host: null}, events: { on(target, name, handler) { listeners.set(name, handler); } }
    });

    controller.load();
    assert.equal(state.theme, "dark");
    assert.equal(state.animations, "reduced");
    assert.deepEqual(state.themes, [
        { value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }
    ]);
    theme.mode = "light";
    theme.animations = "default";
    listeners.get("x:theme:changed")();
    assert.equal(state.theme, "light");
    assert.equal(state.animations, "default");
    listeners.get("change:theme")();
    listeners.get("change:animations")();
    assert.deepEqual(selected, []);

    state.theme = "dark";
    state.animations = "reduced";
    listeners.get("change:theme")();
    listeners.get("change:animations")();
    assert.deepEqual(selected, [["mode", "dark"], ["animations", "reduced"]]);
});

test("Chromium renders and applies the Appearance preferences and Profile palettes", chromiumOnly, () => runInChromium(async () => {
    // Load the Appearance Page and its Components through the actual definition loaders.
    const load = path => import("/resources/" + path);
    const [{createPageClassFromJsDefinition}, {createComponentClassFromJsDefinition}, {default: renderer}, {default: proxy},
        {default: Events}, {default: Theme}, {default: appearance}, {default: Bus}] = await Promise.all([
        "xshell/loaders/page-js.js", "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js", "xshell/state-engines/proxy.js",
        "xshell/services/events.js", "x/services/theme.js", "x/pages/preferences/appearance.js", "xshell/services/bus.js"
    ].map(load));
    const assetPath = "/resources/x";
    const style = document.head.appendChild(document.createElement("link"));
    style.rel = "stylesheet";
    style.href = assetPath + "/styles/index.css";
    await new Promise((resolve, reject) => { style.onload = resolve; style.onerror = reject; });

    // Hold the animations read until the Page renders the defaults.
    const savedAnimations = Promise.withResolvers();
    const writes = [];
    const bus = new Bus({});
    const preferences = {
        get(key) {
            if (key === "xshell.theme") return "light";
            return savedAnimations.promise;
        },
        async set(key, value) { writes.push([key, value]); }
    };
    const profiles = { current: {} };
    const theme = new Theme({bus, preferences, profiles, events:new Events()});
    const defaults = {page: {renderEngine: "x-client", stateEngine: "proxy"}, component: {renderEngine: "x-client", stateEngine: "proxy"}};
    const services = {
        config: {app: {basePath: "", baseUrl: location.origin + "/"}, xshell: {}, modules: {x: {defaults}}},
        theme, bus, logger: console, modules: {}, navigation: {}, timer: window,
        loader: {async load(resource) {
            if (resource === "state-engine:proxy") return proxy;
            if (resource === "render-engine:x-client") return renderer;
            if (typeof resource === "string" && resource.startsWith("schema:")) {
                const schema = await (await fetch("/resources/xshell/schemas/" + resource.slice(7) + ".schema.json")).json();
                const contract = await (await fetch("/resources/xshell/schemas/contract.schema.json")).json();
                return {...schema, $defs: {...schema.$defs, [contract.$id]: contract}};
            }
            return {};
        }}
    };
    services.services = {beginScope({context}) {
        const events = new Events({scopeContext: context});
        return {resolve: name => name === "events" ? events : name === "services" ? services.services : services[name],
            async dispose() { events.dispose(); }};
    }};
    const context = (resourceName, resourcePath) => ({
        resourceName, resourcePath, resourceDefinition: {moduleId: "x", modulePath: assetPath}, services, appBasePath: ""
    });
    for (const name of ["x-datafields", "x-datafield", "x-button", "x-anchor"]) {
        const path = "/components/" + name + ".js";
        const {default: definition} = await load("x" + path);
        await createComponentClassFromJsDefinition(assetPath + path, context(name, assetPath + path), {...definition, meta: {...definition.meta, id: name}});
    }
    const src = assetPath + "/pages/preferences/appearance.js";
    const Appearance = await createPageClassFromJsDefinition(src, context("appearance", src), appearance);
    const page = new Appearance({src, bus, navigation: services.navigation});
    const host = document.body.appendChild(document.createElement("x-page"));
    host.setAttribute("src", src);
    host.addEventListener("command", event => page.onCommand(event.detail.command, event.detail.data));
    await page.load();
    await page.mount({host});

    // Check native radios, live service synchronization and inherited CSS at each scheme.
    const until = async (probe, message) => {
        for (let attempt = 0; attempt < 120; attempt++) {
            if (probe()) return;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error(message);
    };
    const radios = label => host.querySelector(`x-datafield[label="${label}"]`)?.shadowRoot?.querySelectorAll('input[type="radio"]');
    const modes = () => radios("Theme");
    const animations = () => radios("Animations");
    const button = document.body.appendChild(document.createElement("x-button"));
    button.label = "Accent button";
    const anchor = document.body.appendChild(document.createElement("x-anchor"));
    anchor.className = "plain selected";
    anchor.textContent = "Accent link";
    const buttonControl = () => button.shadowRoot?.querySelector("button");
    const anchorControl = () => anchor.shadowRoot?.querySelector("a");
    await until(() => buttonControl() && anchorControl(), "Accent controls did not render");
    const probe = document.body.appendChild(document.createElement("span"));
    const context2d = document.createElement("canvas").getContext("2d", {willReadFrequently:true});
    const rgbValue = computed => {
        context2d.clearRect(0, 0, 1, 1);
        context2d.fillStyle = "transparent";
        context2d.fillStyle = computed;
        context2d.fillRect(0, 0, 1, 1);
        const [r, g, b, alpha] = context2d.getImageData(0, 0, 1, 1).data;
        if (alpha !== 255) throw new Error("Expected an opaque color: " + computed);
        return [r, g, b];
    };
    const rgb = (variable, property = "color") => {
        probe.style[property] = "var(--x-" + variable + ")";
        return rgbValue(getComputedStyle(probe)[property]);
    };
    const luminance = rgb => rgb.map(value => value / 255).reduce((sum, value, index) =>
        sum + [.2126, .7152, .0722][index] * (value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4), 0);
    const checkContrast = (foreground, background, minimum, label) => {
        const [low, high] = [luminance(foreground), luminance(background)].sort((a, b) => a - b);
        const ratio = (high + .05) / (low + .05);
        if (ratio < minimum) throw new Error(label + " contrast " + ratio.toFixed(2) + " is below " + minimum);
    };
    const variants = ["primary", "primary-dark", "primary-x-dark", "primary-light", "primary-x-light"].map(name => "color-" + name);
    const palette = () => JSON.stringify(variants.map(name => rgb(name)));
    const duration = () => getComputedStyle(probe).getPropertyValue("--x-transition-duration").trim();
    const blue = {
        light: JSON.stringify([[0,108,224], [0,92,208], [0,60,224], [4,115,206], [4,129,224]]),
        dark: JSON.stringify([[74,158,255], [47,142,245], [20,118,212], [111,174,255], [145,193,255]])
    };
    await until(() => modes()?.[1]?.checked && animations()?.[0]?.checked && duration() === "250ms", "Appearance defaults did not render");
    const labels = [...host.querySelectorAll("x-datafield")].map(field => field.label);
    if (JSON.stringify(labels) !== '["Theme","Animations"]') throw new Error("Unexpected Appearance fields: " + labels);

    savedAnimations.resolve("reduced");
    await until(() => animations()[1].checked && duration() === "0ms", "Restored Reduced animations did not render");
    if (writes.length) throw new Error("Restoring a preference wrote it back");

    // Exercise the same colors on page and menu surfaces, filled labels, and focus/track indicators.
    const semantic = ["color-error", ...["info", "warning", "error", "success"].map(name => "notice-background-" + name)];
    for (const [index, mode] of ["light", "dark"].entries()) {
        modes()[index + 1].click();
        await until(() => theme.mode === mode && modes()[index + 1].checked, "Mode did not apply");
        if (palette() !== blue[mode]) throw new Error("Default Blue changed in " + mode);
        if (rgbValue(getComputedStyle(buttonControl()).color).join() !== rgb("color-primary").join()) {
            throw new Error("Default button Blue changed in " + mode);
        }
        const statusColors = JSON.stringify(semantic.map(name => rgb(name)));
        for (const color of ["#000000", "#FFFFFF", "#FFFF00", "#000080", "#DC2626", "#16A34A", "#9333EA", "#2563EB", "#0891B2", "#00FF00", "#00FFFF", "#FF00FF"]) {
            profiles.current = {color};
            bus.emit("profiles:changed");
            await until(() => document.documentElement.style.getPropertyValue("--x-profile-color") === color.toLowerCase(), "Profile color did not apply");
            if (new Set(variants.map(name => rgb(name).join())).size !== variants.length) throw new Error("Variants collapsed for " + color);
            for (const variant of variants) {
                for (const surface of ["color-background-page", "datafield-background", "menuitem-background-selected"]) {
                    checkContrast(rgb(variant), rgb(surface, "backgroundColor"), 4.5, mode + " " + color + " " + variant + " on " + surface);
                }
            }
            const accent = rgb("color-primary");
            if (color === "#2563EB") {
                const [r, g, b] = accent;
                if (b - r < 100 || b <= g) throw new Error(mode + " Profile blue lost its saturation: " + accent);
            }
            const buttonStyle = getComputedStyle(buttonControl());
            const anchorStyle = getComputedStyle(anchorControl());
            const buttonColor = rgbValue(buttonStyle.color);
            if (rgbValue(buttonStyle.borderTopColor).join() !== buttonColor.join()) throw new Error("Button border and label colors differ");
            if (rgbValue(anchorStyle.color).join() !== accent.join()) throw new Error("Plain selected link lost the Profile accent");
            if (mode === "light" && buttonColor.join() !== accent.join()) throw new Error("Light-mode button color changed");
            if (mode === "dark" && color === "#2563EB") {
                const [r, g, b] = buttonColor;
                if (r > 100 || g > 170 || b < 240) throw new Error("Dark-mode button blue became washed out: " + buttonColor);
            }
            for (const surface of ["color-background-page", "datafield-background"]) {
                const background = rgb(surface, "backgroundColor");
                checkContrast(buttonColor, background, 4.5, mode + " " + color + " button label on " + surface);
                checkContrast(rgbValue(buttonStyle.borderTopColor), background, 3, mode + " " + color + " button border on " + surface);
            }
            checkContrast(rgb("color-on-primary"), rgb("color-primary", "backgroundColor"), 4.5, "Filled primary text");
            checkContrast(rgb("color-primary", "outlineColor"), rgb("datafield-background", "backgroundColor"), 3, "Focus indicator");
            checkContrast(rgb("loading-color"), rgb("loading-background", "backgroundColor"), 3, "Loading indicator");
            if (JSON.stringify(semantic.map(name => rgb(name))) !== statusColors) throw new Error("Semantic colors changed");
        }
        profiles.current = {};
        bus.emit("profiles:changed");
        await until(() => palette() === blue[mode], "Clearing the color did not restore Blue");
    }

    // Reverse the click through the service before the next render.
    animations()[0].click();
    if (theme.animations !== "default" || duration() !== "250ms") throw new Error("Selecting Default did not immediately restore 250ms");
    theme.setAnimations("reduced");
    await until(() => animations()[1].checked && duration() === "0ms" && writes.length === 3, "Animation change did not render and persist");
    theme.setMode("system");
    const scheme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    await until(() => modes()[0].checked && palette() === blue[scheme] && writes.length === 4, "System mode did not follow the browser color scheme");
    const expected = [["xshell.theme","dark"], ["xshell.theme.animations","default"],
        ["xshell.theme.animations","reduced"], ["xshell.theme","system"]];
    if (JSON.stringify(writes) !== JSON.stringify(expected)) throw new Error("Unexpected Appearance writes: " + JSON.stringify(writes));
}, [""], {realTime: true}));

test("Internationalization preferences use the configured language list and selection", () => {
    const listeners = new Map(), selected = [];
    const state = structuredClone(languageDefinition.state);
    const i18n = {
        config: { langs: [{ id: "en", label: "EN" }, { id: "es", label: "ES" }] },
        getDefaultLang() { return "es"; },
        setLanguage(language) { selected.push(language); }
    };
    const controller = languageDefinition.controller({
        state, i18n, events: { on(target, name, handler) { listeners.set(name, handler); } }
    });

    controller.load();
    assert.equal(state.language, "es");
    assert.deepEqual(state.languages, [{ value: "en", label: "EN" }, { value: "es", label: "ES" }]);
    state.language = "en";
    listeners.get("change:language")();
    assert.deepEqual(selected, ["en"]);
});
