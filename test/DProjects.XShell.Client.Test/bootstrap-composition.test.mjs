import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { composeModuleIndexes, normalizeConfiguration } from "./helpers/module-index-composition.mjs";
import Areas from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/areas.js";

const plain = value => JSON.parse(JSON.stringify(value));

test("manifest arrays merge by ID in bootstrap precedence order", () => {
    // Supply normalized manifests in a different order from their merge precedence.
    const framework = {
        name: "xshell", manifest: {
            xshell: {
                resolver: { esm: { xshell: { src: "/xshell.js" } } },
                services: {
                    filesystems: { options: { editors: {
                        text: { page: "/text.js", label: "Open", extensions: ["txt"] }
                    } } },
                    stores: { options: { providers: {
                        mem: { implementation: "/providers/store-mem.js" }
                    } } }
                }
            ,
            menu: {
                items: [{ id: "open", obsolete: true }, "separator", { id: "save" }, { label: "Help" }, { id: "" }, { id: 1 }],
                other: [{ id: "open", label: "Other" }]
            } }
        }
    };
    const dependency = {
        name: "dep", manifest: {
            xshell: { services: {
                filesystems: { options: { editors: {
                    archive: { page: "/archive.js", label: "Open", extensions: ["zip"] }
                } } },
                stores: { options: { providers: {
                    remote: { implementation: "/providers/store-remote.js", options: { endpoint: "https://example.test/api" } }
                } } }
            },
            menu: { items: [{ id: "save", label: "Dependency" }, { id: "open", label: "Dependency", obsolete: true }] } }
        }
    };
    const app = {
        name: "app", dependencies: { dep: "1.0.0" }, manifest: {
            xshell: { menu: {
                items: ["separator", { id: "rename", label: "First" }, { id: "open", label: "Root" }, { label: "Help" },
                    { id: "rename", label: "Last" }, { id: "" }, { id: 1 }],
                rootOnly: [{ id: "new", label: "First" }, null, { id: "new", label: "Last" }]
            } }
        }
    };
    const modules = [app, dependency, framework];
    const original = structuredClone(modules);

    // Exercise the active bootstrap's scoped merge and verify the source manifests remain independent.
    const config = composeModuleIndexes(modules, app);
    assert.deepEqual(plain(config.xshell.menu), {
        items: [{ id: "open", obsolete: true, label: "Root" }, "separator", { id: "save", label: "Dependency" }, { label: "Help" }, { id: "" }, { id: 1 },
            "separator", { id: "rename", label: "Last" }, { label: "Help" }, { id: "" }, { id: 1 }],
        other: [{ id: "open", label: "Other" }],
        rootOnly: [{ id: "new", label: "Last" }, null]
    });
    assert.deepEqual(plain(config.xshell.services.filesystems.options.editors), {
        text: { page: "/text.js", label: "Open", extensions: ["txt"] },
        archive: { page: "/archive.js", label: "Open", extensions: ["zip"] }
    });
    assert.deepEqual(plain(config.xshell.services.stores.options.providers), {
        mem: { implementation: "/providers/store-mem.js" },
        remote: { implementation: "/providers/store-remote.js", options: { endpoint: "https://example.test/api" } }
    });
    config.xshell.menu.items[0].label = "Changed";
    config.xshell.menu.other[0].label = "Changed";
    config.xshell.menu.items.pop();
    assert.deepEqual(modules, original);
});

test("bootstrap preserves selected framework metadata without merging module contributions", () => {
    const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
    const authored = JSON.parse(readFileSync(new URL("xshell/index.jsonc", resources), "utf8").replace(/^\s*\/\/[^\r\n]*/gm, ""));
    const metadata = { label: "XShell", description: "Core application framework and runtime.", tags: ["framework", "runtime", "infrastructure"], icon: "x-xshell" };
    const framework = { name: "xshell", assetsPath: "/_assets/xshell/0.9.0.release", assetsUrl: "https://repo.example/xshell/xshell.zip",
        indexUrl: "https://repo.example/xshell/index.json" };
    const dependency = { name: "dep", manifest: { label: "Dependency" } };
    const app = { name: "app", dependencies: { dep: "1.0.0" }, manifest: { label: "Application" } };

    // Verify the icon exists in the core UI module used by diagnostics.
    assert.match(readFileSync(new URL(`x/icons/${metadata.icon}.svg`, resources), "utf8"), /<svg\b/);
    framework.manifest = { ...normalizeConfiguration(authored, framework), configUrl: framework.indexUrl,
        assets: { path: framework.assetsPath, url: framework.assetsUrl } };
    const config = composeModuleIndexes([app, dependency, framework], app);
    for (const [key, value] of Object.entries(metadata)) assert.deepEqual(config.xshell[key], value);
    assert.equal(config.xshell.configUrl, framework.indexUrl);
    assert.equal(config.xshell.assets.path, framework.assetsPath);
    assert.equal(config.xshell.assets.url, framework.assetsUrl);
    assert.deepEqual(Object.keys(config.modules), ["dep", "app"]);
    assert.equal(config.modules.app.label, "Application");

    // Preserve URL-like display text and leave missing legacy fields absent.
    authored.label = "/XShell";
    authored.description = "app: configuration and runtime";
    const normalized = normalizeConfiguration(authored, framework);
    assert.equal(normalized.label, authored.label);
    assert.equal(normalized.description, authored.description);
    for (const key of Object.keys(metadata)) delete authored[key];
    framework.manifest = { ...normalizeConfiguration(authored, framework), configUrl: framework.indexUrl,
        assets: { path: framework.assetsPath, url: framework.assetsUrl } };
    const legacy = composeModuleIndexes([framework, dependency, app], app);
    for (const key of Object.keys(metadata)) assert.equal(Object.hasOwn(legacy.xshell, key), false, key);
});

test("manifests merge normalized Area route targets in ordinary configuration order", () => {
    const framework = { name: "xshell", manifest: { xshell: { resolver: { esm: { xshell: { src: "/xshell.js" } } } } } };
    const customers = { name: "customers", assetsPath: "/_assets/customers/1.0.0.dev" };
    const app = { name: "app", assetsPath: "/_assets/app/1.0.0.dev", dependencies: { customers: "1.0.0" } };
    for (const [module, routes] of [
        [customers, { "/customers": "/pages/customers.js", "/customers/{id}": "./pages/customer.js" }],
        [app, { "/orders": "/pages/orders.js", "/customers": "/pages/directory.js", "/orders/{id}": "./pages/order.js" }]
    ]) {
        module.manifest = normalizeConfiguration({
            xshell: { services: { areas: { options: { default: "shop", definitions: { shop: { prefix: "shop", routes } } } } } }
        }, module);
        module.manifest.assets = { path: module.assetsPath };
    }

    // The later contribution replaces the route in place, and each target keeps its declaring manifest's asset path.
    const config = composeModuleIndexes([app, customers, framework], app);
    const options = config.xshell.services.areas.options;
    assert.deepEqual(Object.entries(options.definitions.shop.routes), [
        ["/customers", app.assetsPath + "/pages/directory.js"],
        ["/customers/{id}", customers.assetsPath + "/pages/customer.js"],
        ["/orders", app.assetsPath + "/pages/orders.js"],
        ["/orders/{id}", app.assetsPath + "/pages/order.js"]
    ]);
    config.xshell.assets = { basePath: "/_assets" };
    const areas = new Areas({ config, bus: new EventTarget() }, options);
    assert.deepEqual(areas.getArea("shop").routes.map(route => route.module), ["app", "customers", "app", "app"]);
});

test("menu configuration follows generic value-driven path semantics", () => {
    const definition = { xshell: { services: { menus: { options: { definitions: {
        navigation: { sources: [{ source: "/pages/navigation", path: "literal:/friendly/navigation/", default: false }] },
        tools: { sources: [{ source: "/pages/tools" }] },
        arbitraryMenu123: { sources: [{ source: "/pages/custom" }] },
        registered: { sources: [{ source: "customer-pages" }] },
        reports: { label: "Reports", icon: "/icons/reports.svg", items: [{
            label: "Reports", path: "/reports", href: "/pages/report.js", tooltip: "/literal-tooltip",
            children: [{ label: "Detail", path: "/reports/detail", href: "./pages/detail.js", class: "/literal-class" }]
        }] }
    } } } } }, params: { metadata: { path: "/metadata" }, sample: { href: "/sample", url: "ordinary-url" } } };
    const owner = { assetsPath: "/_assets/x/1.0.0.dev", indexUrl: "https://example.test/modules/x/index.json" };
    const module = plain(normalizeConfiguration(definition, owner, "https://example.test/app/"));

    const menus = module.xshell.services.menus.options.definitions;
    assert.deepEqual(menus.navigation.sources[0], {
        source: "/_assets/x/1.0.0.dev/pages/navigation", path: "/friendly/navigation/", default: false
    });
    assert.equal(menus.tools.sources[0].source, "/_assets/x/1.0.0.dev/pages/tools");
    assert.equal(menus.arbitraryMenu123.sources[0].source, "/_assets/x/1.0.0.dev/pages/custom");
    assert.equal(menus.registered.sources[0].source, "customer-pages");
    assert.equal(menus.reports.label, "Reports");
    assert.equal(menus.reports.icon, "/_assets/x/1.0.0.dev/icons/reports.svg");
    const [report] = menus.reports.items;
    assert.equal(report.path, "/_assets/x/1.0.0.dev/reports");
    assert.equal(report.href, "/_assets/x/1.0.0.dev/pages/report.js");
    assert.equal(report.tooltip, "/_assets/x/1.0.0.dev/literal-tooltip");
    assert.equal(report.children[0].path, "/_assets/x/1.0.0.dev/reports/detail");
    assert.equal(report.children[0].href, "/_assets/x/1.0.0.dev/pages/detail.js");
    assert.equal(report.children[0].class, "/_assets/x/1.0.0.dev/literal-class");
    assert.deepEqual(module.params, {
        metadata: { path: "/_assets/x/1.0.0.dev/metadata" },
        sample: { href: "/_assets/x/1.0.0.dev/sample", url: "ordinary-url" }
    });
});

test("manifest values normalize identically under unrelated services and arbitrary providers", () => {
    const owner = { assetsPath: "/_assets/orders/1.0.0.dev", indexUrl: "https://repo.test/orders/index.json" };
    const provider = {
        implementation: "/providers/custom.js", label: "literal:/Orders", description: "literal: \t{orders} %7B%2f\n ",
        prefixes: ["literal:/", "literal:./", "literal:../", "literal:app:", "literal:url:", "literal:literal:/example", "literal:", "page:"],
        options: { links: ["/root.js", "./next.js", "../parent.js", "app:/api/orders", "url:./icons/order.svg", "https://other.test/x", null, 3] }
    };
    const manifest = { xshell: { services: {
        ledger: { contract: "ledger-api", options: { providers: { entries: provider } } },
        calendar: { contract: "calendar-api", options: { providers: { dates: provider } } }
    } } };
    const { ledger, calendar } = normalizeConfiguration(manifest, owner, "https://example.test/app/", "/nested/index.json").xshell.services;
    const expected = {
        implementation: owner.assetsPath + "/providers/custom.js", label: "/Orders", description: " \t{orders} %7B%2f\n ",
        prefixes: ["/", "./", "../", "app:", "url:", "literal:/example", "", "page:"],
        options: { links: [owner.assetsPath + "/root.js", owner.assetsPath + "/nested/next.js", owner.assetsPath + "/parent.js",
            "https://example.test/app/api/orders", "https://repo.test/orders/icons/order.svg", "https://other.test/x", null, 3] }
    };
    assert.deepEqual(ledger.options.providers.entries, expected);
    assert.deepEqual(calendar.options.providers.dates, expected);
});

test("inventory paths normalize while generated resource metadata remains verbatim", () => {
    const metadata = { type: "page", title: "/Getting Started", description: "literal:app: configuration guide", icon: "x-settings" };
    const definition = {
        files: [{ path: "/pages/index.js", size: 123, hash: "module", resource: metadata }],
        unrelated: { path: "/ordinary.js", size: 1, hash: "ordinary", resource: { title: "/Normalize me" }, prefixes: ["/ordinary.js"] }
    };
    const module = normalizeConfiguration(definition, { assetsPath: "/_assets/x/1.0.0.dev" });

    assert.deepEqual(module.files[0], { ...definition.files[0], path: "/_assets/x/1.0.0.dev/pages/index.js" });
    assert.equal(module.unrelated.resource.title, "/_assets/x/1.0.0.dev/Normalize%20me");
    assert.deepEqual(module.unrelated.prefixes, ["/_assets/x/1.0.0.dev/ordinary.js"]);
});

test("application contributions merge objects, preserve JSON values, and add service options", () => {
    const framework = { name: "xshell", manifest: { xshell: {
        resolver: { esm: { xshell: { src: "/xshell.js" } } },
        services: { commands: { contract: "commands", implementation: "/commands.js" } }
    } } };
    const app = { name: "shop", manifest: { xshell: { services: {
        navigation: { options: { mode: "path", keep: true, clear: "old" } },
        areas: { options: { definitions: { shop: { routes: { "/old": "/_assets/shop/1.0.0.dev/pages/old.js" } } } } }
    } } } };
    const routes = { "/orders/{id}": "/_assets/shop/1.0.0.dev/pages/order.js" };
    const values = { enabled: true, count: 123, empty: null, object: { key: "value" }, items: [1, "two", false],
        strings: ["true", "123", "null", '{"key":"value"}', "[1,2]", "/temp"] };

    const config = composeModuleIndexes([app, framework], app, { services: {
        navigation: { options: { mode: "hash", clear: null } },
        areas: { options: { definitions: { shop: { routes } } } },
        commands: { options: { timeout: 30, values } }
    } });
    assert.deepEqual(plain(config.xshell.services.navigation.options), { mode: "hash", keep: true, clear: null });
    assert.deepEqual(plain(config.xshell.services.commands.options), { timeout: 30, values });
    assert.deepEqual(plain(config.xshell.services.areas.options.definitions.shop.routes),
        { "/old": "/_assets/shop/1.0.0.dev/pages/old.js", ...routes });
});

test("the deployment may extend Identity Provider options while module registrations retain ownership", () => {
    const framework = { name: "xshell", manifest: { xshell: { resolver: { esm: { xshell: { src: "/xshell.js" } } } } } };
    const app = { name: "shop", manifest: { xshell: { services: { identities: { options: { providers: {
        local: { implementation: "/module-provider.js", options: { keep: true } }
    } } } } } } };
    const identities = providers => ({ services: { identities: { options: { providers } } } });
    const contribution = identities({
        local: { options: { enabled: false } }, deployment: { implementation: "/host-provider.js" }
    });
    const config = composeModuleIndexes([app, framework], app, contribution);
    assert.deepEqual(plain(config.xshell.services.identities.options.providers), {
        local: { implementation: "/module-provider.js", options: { keep: true, enabled: false } },
        deployment: { implementation: "/host-provider.js" }
    });
    for (const invalid of [identities({ local: { implementation: "/host.js" } }), identities({ local: null }), identities(null), { services: null }]) {
        assert.throws(() => composeModuleIndexes([app, framework], app, invalid), /owned Identity Provider registration/);
    }
});

test("manifest merging recursively applies value precedence inside matching array elements", () => {
    const framework = { name: "xshell", manifest: { xshell: { resolver: { esm: { xshell: { src: "/xshell.js" } } } } } };
    const base = { name: "base", manifest: { xshell: { options: {
        items: [{ id: "settings", label: "Settings", details: { keep: true, override: "old", cleared: [1] },
            children: [{ id: "about", label: "About", flags: ["old"] }, { label: "Caption" }] }, ["untagged"]],
        switchType: { old: true }, primitive: ["one", 1, null]
    } } } };
    const app = { name: "app", dependencies: { base: "1.0.0" }, manifest: { xshell: { options: {
        items: [{ id: "settings", details: { override: 2, cleared: null }, children: [
            { id: "about", flags: ["new"] }, { id: "diagnostics", label: "Diagnostics", children: [{ label: "Status" }] }
        ] }, ["untagged"]],
        switchType: ["new"], primitive: ["one", false]
    } } } };
    const modules = [app, base, framework];
    const original = structuredClone(modules);
    const config = composeModuleIndexes(modules, app);
    assert.deepEqual(plain(config.xshell.options), {
        items: [{ id: "settings", label: "Settings", details: { keep: true, override: 2, cleared: null },
            children: [{ id: "about", label: "About", flags: ["old", "new"] }, { label: "Caption" },
                { id: "diagnostics", label: "Diagnostics", children: [{ label: "Status" }] }] }, ["untagged"], ["untagged"]],
        switchType: ["new"], primitive: ["one", 1, null, "one", false]
    });
    config.xshell.options.items[0].children[0].flags.push("changed");
    config.xshell.options.items[0].children[2].children[0].label = "Changed";
    assert.deepEqual(modules, original);
});

test("application menu items merge by ID and append entries in declaration order", () => {
    const framework = { name: "xshell", manifest: { xshell: { resolver: { esm: { xshell: { src: "/xshell.js" } } } } } };
    const app = { name: "shop", manifest: { xshell: { services: { menus: { options: { definitions: {
        global: { scope: "global", label: "Before", items: [{ id: "original", label: "Original", icon: "home" }, { label: "Before" }] }
    } } } } } } };
    const xshell = { services: { menus: { options: { definitions: {
        global: { label: "After", items: [{ id: "original", label: "Updated" }, { id: "new", label: "New" }, { label: "After" }] }
    } } } } };
    const config = composeModuleIndexes([app, framework], app, xshell);
    assert.deepEqual(plain(config.xshell.services.menus.options.definitions.global), {
        scope: "global", label: "After", items: [
            { id: "original", label: "Updated", icon: "home" }, { label: "Before" }, { id: "new", label: "New" }, { label: "After" }
        ]
    });
});
