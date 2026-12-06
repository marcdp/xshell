import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import ThemeContract from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/contracts/theme.json" with { type: "json" };
import XModule from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/module.js";
import appearanceDefinition from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/appearance.js";
import languageDefinition from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/i18n.js";
import Theme from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/services/theme-default.js";
import Services from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import ServiceSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/service.schema.json" with { type: "json" };
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with { type: "json" };
import { chromiumOnly, runInChromium } from "./helpers/chromium.mjs";

const stylesDirectory = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x/styles/", import.meta.url);
const css = readFileSync(new URL("index.css", stylesDirectory), "utf8");
const xDirectory = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x/", import.meta.url);
const xshellDirectory = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/", import.meta.url);

async function withThemeEnvironment(saved, callback) {
    const attributes = new Map([["data-theme", "stale"], ["data-accent", "stale"]]);
    const storage = new Map();
    const emitted = [];
    const preferences = {
        async get(name, defaultValue) { return storage.has(name) ? storage.get(name) : defaultValue; },
        async set(name, value) { storage.set(name, value); }
    };
    if (saved !== undefined) storage.set("xshell.theme", saved);

    const originalDocument = globalThis.document;

    globalThis.document = {
        documentElement: {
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
            bus: { emit(type, detail) { emitted.push({ type, detail }); } }
        });
    } finally {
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
        await withThemeEnvironment(saved, async ({ attributes, bus, emitted, preferences }) => {
            const theme = new Theme({ bus, preferences });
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
        await withThemeEnvironment(saved, async ({ attributes, bus, emitted, preferences }) => {
            const theme = new Theme({ bus, preferences });
            await settle();

            assert.equal(theme.mode, saved);
            assert.equal(attributes.get("data-theme"), saved);
            assert.deepEqual(emitted, [{ type: "x:theme:changed", detail: { mode: saved, accent: "blue" } }]);
        });
    }
});

test("setMode applies and announces changes immediately, then persists them in order", async () => {
    await withThemeEnvironment("system", async ({ attributes, storage, bus, emitted, preferences }) => {
        const theme = new Theme({ bus, preferences });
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
            { type: "x:theme:changed", detail: { mode: "light", accent: "blue" } },
            { type: "x:theme:changed", detail: { mode: "dark", accent: "blue" } },
            { type: "x:theme:changed", detail: { mode: "system", accent: "blue" } }
        ]);
        assert.deepEqual(snapshots.map(item => [item.mode, item.attribute]), [["light", "light"], ["dark", "dark"], ["system", undefined]]);
        assert.equal(emitted.some(event => event.type === "xshell:theme:change"), false);
    });
});

test("toggleMode cycles system, light, dark, and system with one event per change", async () => {
    await withThemeEnvironment("system", async ({ storage, bus, emitted, preferences }) => {
        const theme = new Theme({ bus, preferences });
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
            { type: "x:theme:changed", detail: { mode: "light", accent: "blue" } },
            { type: "x:theme:changed", detail: { mode: "dark", accent: "blue" } },
            { type: "x:theme:changed", detail: { mode: "system", accent: "blue" } }
        ]);
    });
});

test("invalid and repeated modes do not apply or emit notifications", async () => {
    await withThemeEnvironment("light", async ({ attributes, storage, bus, emitted, preferences }) => {
        const theme = new Theme({ bus, preferences });
        await settle();

        theme.setMode("sepia");
        theme.setMode("light");
        assert.equal(theme.mode, "light");
        assert.equal(attributes.get("data-theme"), "light");
        assert.equal(storage.get("xshell.theme"), "light");
        assert.deepEqual(emitted, [{ type: "x:theme:changed", detail: { mode: "light", accent: "blue" } }]);

        theme.setMode("dark");
        theme.setMode("dark");
        assert.deepEqual(emitted.slice(1), [
            { type: "x:theme:changed", detail: { mode: "dark", accent: "blue" } }
        ]);
    });
});

test("a selection during restoration wins over the saved theme", async () => {
    await withThemeEnvironment("dark", async ({ attributes, storage, bus, emitted, preferences }) => {
        let finishRead;
        preferences.get = (name, fallback) => name === "xshell.theme" ? new Promise(resolve => { finishRead = resolve; }) : fallback;
        const theme = new Theme({ bus, preferences });
        theme.setMode("light");
        finishRead("dark");
        await settle();
        assert.equal(theme.mode, "light");
        assert.equal(attributes.get("data-theme"), "light");
        assert.equal(storage.get("xshell.theme"), "light");
        assert.deepEqual(emitted, [{type:"x:theme:changed", detail:{mode:"light", accent:"blue"}}]);
    });
});

test("theme read and write failures leave the UI responsive", async () => {
    await withThemeEnvironment(undefined, async ({ attributes, bus, preferences }) => {
        preferences.get = async () => { throw new Error("read failed"); };
        let writes = 0;
        preferences.set = async () => { writes++; throw new Error("write failed"); };
        const theme = new Theme({ bus, preferences });
        await settle();
        theme.setMode("dark");
        theme.toggleMode();
        await settle();
        assert.equal(theme.mode, "system");
        assert.equal(attributes.has("data-theme"), false);
        assert.equal(writes, 2);
    });
});

test("the accent palette defaults to Blue and rejects unsupported selections", async () => {
    await withThemeEnvironment(undefined, async ({ attributes, storage, bus, emitted, preferences }) => {
        storage.set("xshell.theme.accent", "unsupported");
        const theme = new Theme({ bus, preferences });
        assert.equal(theme.accent, "blue");
        assert.equal(attributes.has("data-accent"), false);
        await settle();

        const accents = theme.getAccents();
        assert.deepEqual(accents.map(option => option.id), ["blue", "slate", "cyan", "green", "purple", "orange", "red", "yellow"]);
        assert.deepEqual(ThemeContract.properties.accent.enum, accents.map(option => option.id));
        for (const {color, label} of accents) {
            assert.match(color, /^#[0-9a-f]{6}$/i);
            assert.ok(label);
        }
        accents[0].id = "unsupported";
        for (const invalid of ["unsupported", "#9333ea", "Purple", null, "blue"]) theme.setAccent(invalid);
        await settle();

        assert.equal(theme.accent, "blue");
        assert.equal(attributes.has("data-accent"), false);
        assert.deepEqual(emitted, []);
        assert.equal(storage.get("xshell.theme.accent"), "unsupported");
    });
});

test("accent changes apply immediately and restore independently of theme mode", async () => {
    await withThemeEnvironment("dark", async ({ attributes, storage, bus, emitted, preferences }) => {
        let theme = new Theme({ bus, preferences });
        await settle();
        assert.equal(theme.accent, "blue");
        assert.equal(storage.has("xshell.theme.accent"), false);

        theme.setAccent("purple");
        assert.equal(theme.accent, "purple");
        assert.equal(attributes.get("data-accent"), "purple");
        assert.equal(attributes.get("data-theme"), "dark");
        assert.deepEqual(emitted.at(-1), {type: "x:theme:changed", detail: {mode: "dark", accent: "purple"}});
        assert.equal(storage.has("xshell.theme.accent"), false);
        theme.setMode("light");
        assert.equal(theme.accent, "purple");
        await settle();
        assert.equal(storage.get("xshell.theme.accent"), "purple");
        assert.equal(storage.get("xshell.theme"), "light");

        theme = new Theme({ bus, preferences });
        await settle();
        assert.equal(attributes.get("data-accent"), "purple");
        assert.equal(attributes.get("data-theme"), "light");
        assert.deepEqual(emitted.at(-1), {type: "x:theme:changed", detail: {mode: "light", accent: "purple"}});

        theme.setAccent("blue");
        assert.equal(theme.accent, "blue");
        assert.equal(attributes.has("data-accent"), false);
        assert.equal(attributes.get("data-theme"), "light");
        await settle();
        assert.equal(storage.get("xshell.theme.accent"), "blue");
    });
});

test("rapid accent changes beat a delayed restore and persist in selection order", async () => {
    await withThemeEnvironment("dark", async ({ attributes, storage, bus, preferences }) => {
        const read = Promise.withResolvers(), firstWrite = Promise.withResolvers();
        const writes = [];
        const accentKey = "xshell.theme.accent";
        const {get, set} = preferences;
        preferences.get = (name, fallback) => name === accentKey ? read.promise : get(name, fallback);
        preferences.set = async (name, value) => {
            if (name === accentKey) {
                writes.push(value);
                if (writes.length === 1) await firstWrite.promise;
            }
            await set(name, value);
        };
        const theme = new Theme({bus, preferences});
        theme.setAccent("cyan");
        theme.setAccent("red");
        theme.setAccent("red");
        read.resolve("green");
        await settle();
        assert.deepEqual(writes, ["cyan"]);
        assert.equal(theme.mode, "dark");
        assert.equal(theme.accent, "red");
        assert.equal(attributes.get("data-accent"), "red");

        theme.setMode("light");
        await settle();
        assert.equal(storage.get("xshell.theme"), "light");
        firstWrite.resolve();
        await settle();
        assert.deepEqual(writes, ["cyan", "red"]);
        assert.equal(storage.get(accentKey), "red");
    });
});

test("restoring Blue during initialization beats a delayed saved accent", async () => {
    await withThemeEnvironment(undefined, async ({ attributes, storage, bus, emitted, preferences }) => {
        const read = Promise.withResolvers();
        preferences.get = name => name === "xshell.theme.accent" ? read.promise : "system";
        const theme = new Theme({bus, preferences});
        theme.setAccent("blue");
        read.resolve("purple");
        await settle();
        assert.equal(theme.accent, "blue");
        assert.equal(attributes.has("data-accent"), false);
        assert.equal(storage.get("xshell.theme.accent"), "blue");
        assert.deepEqual(emitted, []);
    });
});

test("theme contract validates and the configured service resolves as a singleton", async () => {
    assert.equal(new JsonValidator().validate(ThemeContract, ServiceSchema, {"./contract.schema.json":ContractSchema}).valid, true);
    const {mode, accent} = ThemeContract.events["x:theme:changed"].detail;
    assert.ok(mode.required && accent.required);
    assert.equal(mode.type, "string");
    assert.equal(accent.type, "string");
    assert.equal(Object.hasOwn(ThemeContract.events, "xshell:theme:change"), false);

    await withThemeEnvironment("dark", async ({ bus, preferences }) => {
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
    const moduleConfig = readFileSync(new URL("manifest.jsonc", xDirectory), "utf8");
    let resolutions = 0;

    assert.match(moduleConfig, /"theme"\s*:\s*\{\s*"contract"\s*:\s*"theme"\s*,\s*"implementation"\s*:\s*"\/services\/theme-default\.js"/);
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
        accent: "purple",
        getModes() { return ["system", "light", "dark"]; },
        getAccents() { return [{id: "blue", label: "Blue", color: "#2563eb"}, {id: "purple", label: "Purple", color: "#9333ea"}]; },
        setMode(mode) { selected.push(["mode", mode]); },
        setAccent(accent) { selected.push(["accent", accent]); }
    };
    const controller = appearanceDefinition.controller({
        state, theme, bus: {}, events: { on(target, name, handler) { listeners.set(name, handler); } }
    });

    controller.load();
    assert.equal(state.theme, "dark");
    assert.equal(state.accent, "#9333ea");
    assert.deepEqual(state.themes, [
        { value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }
    ]);
    theme.mode = "light";
    theme.accent = "blue";
    listeners.get("x:theme:changed")();
    assert.equal(state.theme, "light");
    assert.equal(state.accent, "#2563eb");
    listeners.get("change:theme")();
    listeners.get("change:accent")();
    assert.deepEqual(selected, []);

    state.theme = "dark";
    state.accent = "#9333ea";
    listeners.get("change:theme")();
    listeners.get("change:accent")();
    controller.restoreAccent();
    assert.deepEqual(selected, [["mode", "dark"], ["accent", "purple"], ["accent", "blue"]]);
});

test("Chromium renders and applies the Appearance palette in light, dark and system modes", chromiumOnly, () => runInChromium(async () => {
    // Load the Appearance Page and its Components through the actual definition loaders.
    const load = path => import("/resources/" + path);
    const [{createPageClassFromJsDefinition}, {createComponentClassFromJsDefinition}, {default: renderer}, {default: proxy},
        {default: Events}, {default: Theme}, {default: appearance}, {default: Bus}] = await Promise.all([
        "xshell/loaders/page-js.js", "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js", "xshell/state-engines/proxy.js",
        "xshell/services/events.js", "x/services/theme-default.js", "x/pages/preferences/appearance.js", "xshell/services/bus.js"
    ].map(load));
    const assetPath = "/resources/x";
    const style = document.head.appendChild(document.createElement("link"));
    style.rel = "stylesheet";
    style.href = assetPath + "/styles/index.css";
    await new Promise((resolve, reject) => { style.onload = resolve; style.onerror = reject; });

    // Hold the accent read until the Page has rendered its initial selection.
    const savedAccent = Promise.withResolvers();
    const writes = [];
    const bus = new Bus({});
    const preferences = {
        get(key) { return key === "xshell.theme" ? "light" : savedAccent.promise; },
        async set(key, value) { writes.push([key, value]); }
    };
    const theme = new Theme({bus, preferences});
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
    for (const name of ["x-datafields", "x-datafield", "x-button"]) {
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
    const swatches = () => radios("Accent color");
    const probe = document.body.appendChild(document.createElement("span"));
    probe.style.color = "var(--x-color-primary)";
    const color = () => getComputedStyle(probe).color;
    await until(() => swatches()?.length === 8 && swatches()[0].checked && modes()?.[1]?.checked, "Initial light/Blue selection did not render");
    if (color() !== "rgb(0, 108, 224)") throw new Error("Light Blue changed");
    const purple = swatches()[4].labels[0];
    if (getComputedStyle(purple).backgroundColor !== "rgb(147, 51, 234)" || purple.parentElement.title !== "Purple") {
        throw new Error("Purple did not render as a named color swatch");
    }

    savedAccent.resolve("purple");
    await until(() => swatches()[4].checked && color() === "rgb(126, 34, 206)", "Restored Purple did not render in light mode");
    if (writes.length) throw new Error("Restoring a preference wrote it back");
    modes()[2].click();
    await until(() => theme.mode === "dark" && swatches()[4].checked && color() === "rgb(202, 154, 255)", "Dark mode did not retain Purple");
    swatches()[7].click();
    await until(() => theme.accent === "yellow" && modes()[2].checked && swatches()[7].checked && color() === "rgb(250, 204, 21)",
        "Selecting Yellow did not update the dark theme");
    const reset = () => host.querySelector('x-button[command="restoreAccent"]')?.shadowRoot?.querySelector("button");
    await until(reset, "Reset button did not render");
    reset().click();
    await until(() => theme.accent === "blue" && swatches()[0].checked && color() === "rgb(74, 158, 255)", "Reset did not restore dark Blue");
    if (JSON.stringify(writes) !== JSON.stringify([["xshell.theme", "dark"], ["xshell.theme.accent", "yellow"], ["xshell.theme.accent", "blue"]])) {
        throw new Error("Appearance wrote unexpected preferences: " + JSON.stringify(writes));
    }
    theme.setMode("system");
    theme.setAccent("purple");
    const systemColor = matchMedia("(prefers-color-scheme: dark)").matches ? "rgb(202, 154, 255)" : "rgb(126, 34, 206)";
    await until(() => modes()[0].checked && swatches()[4].checked && color() === systemColor, "System mode did not follow the browser color scheme");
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
