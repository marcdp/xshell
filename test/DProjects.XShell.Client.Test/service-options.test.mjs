import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import Services from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services.js";
import Areas from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/areas.js";
import Contracts from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/contracts.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import Loader from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/loader.js";
import Resolver from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/resolver.js";
import Navigation from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/navigation.js";
import { fillResolverRules, composeModuleIndexes, normalizeConfiguration } from "./helpers/module-index-composition.mjs";

function createServiceResolver(config) {
    const resolver = new Resolver({config: {...config, xshell: {resolver: {}}}});
    for (const {implementation} of Object.values(config.xshell.services)) {
        resolver.addDefinition("esm:" + implementation, {src: implementation, moduleId: "test"});
    }
    return resolver;
}

function createServices(implementation, options, name = "example", lifetime = "singleton") {
    const bus = { emit() {} };
    const definition = { contract: name, implementation: `/services/${name}.js`, lifetime };
    if (options !== undefined) definition.options = options;
    const config = {
        app: { baseUrl: "https://example.test/" },
        modules: { test: { files: [{ path: definition.implementation, size: 1 }] } },
        xshell: { services: { [name]: definition }, files: [] }
    };
    const services = new Services({
        config,
        loader: { async load() { return implementation; } },
        contracts: {
            getContractItemById() {
                return { id: name, contract: { methods: {}, properties: {} } };
            }
        },
        resolver: createServiceResolver(config)
    });
    return { bus, config, services };
}

const timeoutSchema = {
    type: "object",
    properties: { timeout: { type: "integer", minimum: 0 } },
    required: ["timeout"],
    additionalProperties: false
};

test("the Cookbook with optional Login validates every repository-authored configured service implementation", async () => {
    const resources = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
    const moduleIds = readdirSync(resources, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
    const appBaseUrl = "https://example.test/";
    const modules = [], authored = new Set(), checked = new Set();
    for (const id of moduleIds) {
        const directory = new URL(id + "/", resources);
        const file = readdirSync(directory).find(name => name === "index.jsonc" || name === "index.json");
        if (!file) continue;
        const source = readFileSync(new URL(file, directory), "utf8").replace(/^\s*\/\/[^\r\n]*/gm, "").replace(/,(?=\s*[}\]])/g, "");
        const manifest = JSON.parse(source);
        const module = { name: id, assetsPath: `/_assets/${id}/audit`, indexUrl: `${appBaseUrl}${id}/index.json`,
            dependencies: manifest.dependencies ?? {} };
        modules.push({ ...module, manifest: normalizeConfiguration(manifest, module, appBaseUrl) });
        for (const service of Object.values((id === "xshell" ? manifest : manifest.xshell)?.services ?? {})) {
            if (service.implementation) authored.add(module.assetsPath + service.implementation);
        }
    }
    // Include the optional service in the audit without adding it to the shipped Cookbook.
    const cookbook = modules.find(module => module.name === "x-demo");
    const auditRoot = {...cookbook, dependencies:{...cookbook.dependencies, "x-login":"module:x-login:latest"}};
    const config = composeModuleIndexes(modules, auditRoot);
    config.app = { baseUrl: appBaseUrl };
    config.xshell.assets.basePath = "/_assets";
    fillResolverRules(config);
    const resolver = new Resolver({ config });
    const services = new Services({
        config, resolver,
        loader: { async load(resource) {
            const path = resource.slice("esm:".length);
            const [, , id, , ...segments] = path.split("/");
            const { default: implementation } = await import(new URL([id, ...segments].join("/"), resources));
            assert.equal(Object.hasOwn(implementation, "optionsSchema"), true, path);
            checked.add(path);
            return implementation;
        } },
        contracts: { getContractItemById: id => ({ id, contract: {} }) }
    });

    await services.init();
    assert.deepEqual(checked, authored);
    assert.ok(services.registry.every(item => ["", "registered"].includes(item.state)));
});

test("valid service options are validated at registration before lazy singleton construction", async () => {
    const order = [];
    const options = { timeout: 30 };
    const originalOptions = structuredClone(options);
    const originalSchema = structuredClone(timeoutSchema);
    class Example {
        static get optionsSchema() {
            order.push("schema");
            return timeoutSchema;
        }
        constructor(services, configuredOptions) {
            order.push("constructor");
            this.options = configuredOptions;
        }
    }
    const { services } = createServices(Example, options);

    await services.init();
    assert.deepEqual(order, ["schema"]);
    const first = services.resolve("example");
    const second = services.resolve("example");

    assert.strictEqual(first, second);
    assert.strictEqual(first.options, options);
    assert.deepEqual(order, ["schema", "constructor"]);
    assert.deepEqual(options, originalOptions);
    assert.deepEqual(timeoutSchema, originalSchema);
});

test("a service without options receives a validated empty object", async () => {
    class Example {
        static optionsSchema = { type: "object", additionalProperties: false };
        constructor(services, options) { this.options = options; }
    }
    const { services } = createServices(Example);

    await services.init();

    assert.deepEqual(services.resolve("example").options, {});
});

test("missing or non-object optionsSchema declarations fail registration", async () => {
    const cause = new Error("schema failed");
    for (const [implementation, expected] of [
        [class Missing {}, /must define a static optionsSchema object/],
        [class InvalidObject { static optionsSchema = []; }, /invalid static optionsSchema.*expected a JSON Schema object/],
        [class ThrowingSchema { static get optionsSchema() { throw cause; } }, /invalid static optionsSchema: schema failed/]
    ]) {
        const { services } = createServices(implementation);
        await assert.rejects(services.init(), expected);
        assert.equal(services.has("example"), false);
    }
    class ThrowingSchema { static get optionsSchema() { throw cause; } }
    await assert.rejects(createServices(ThrowingSchema).services.init(), { cause });
});

test("invalid options, including omitted required options, prevent registration without constructing", async () => {
    let constructions = 0;
    class Example {
        static optionsSchema = timeoutSchema;
        constructor() { constructions++; }
    }

    for (const [options, expected] of [
        [undefined, /required property "timeout"/],
        [{}, /required property "timeout"/],
        [{ timeout: "30" }, /#\/timeout.*type "string" is invalid/],
        [{ timeout: 30, unknown: true }, /additional properties schema/]
    ]) {
        const { services } = createServices(Example, options);
        await assert.rejects(services.init(), error => expected.test(error.message) && Array.isArray(error.cause));
        assert.equal(services.has("example"), false);
        assert.throws(() => services.register("late", {}), /immutable after failed initialization/);
    }
    assert.equal(constructions, 0);
});

test("immutable configured options use one validation and a private Draft 2020-12 schema snapshot", async t => {
    const options = Object.freeze({ timeouts: Object.freeze([30, "retry"]) });
    const schema = {
        type: "object",
        properties: { timeouts: { type: "array", prefixItems: [{ type: "integer" }, { type: "string" }], items: false } }
    };
    class Example {
        static optionsSchema = schema;
        constructor(services, configuredOptions) { this.options = configuredOptions; }
    }
    const validate = t.mock.method(JsonValidator.prototype, "validate");
    const { services } = createServices(Example, options, "example", "transient");

    await services.init();
    assert.equal(validate.mock.calls.length, 1);
    assert.strictEqual(validate.mock.calls[0].arguments[0], options);
    schema.properties.timeouts.prefixItems[0].type = "boolean";
    const first = services.resolve("example");
    const second = services.resolve("example");
    assert.notStrictEqual(first, second);
    assert.strictEqual(first.options, options);
    assert.strictEqual(second.options, options);
    assert.equal(validate.mock.calls.length, 1);
});

test("programmatic implementations validate options lazily on each construction attempt", async () => {
    const schema = { type: "object" };
    class Example { static optionsSchema = schema; }
    const { services } = createServices(undefined, undefined, "unused");
    services.register("manual", null, { lifetime: "transient", implementationItem: { class: Example } });
    assert.ok(services.resolve("manual") instanceof Example);

    schema.required = ["timeout"];
    assert.throws(() => services.resolve("manual"), /Invalid options for service 'manual'.*required property "timeout"/);
    delete schema.required;
    assert.ok(services.resolve("manual") instanceof Example);
});

test("XShell rejects invalid options for an unused service before starting any services", async t => {
    const definition = { contract: "unused", implementation: "/unused.js", lifetime: "singleton", options: { timeout: "invalid" } };
    const config = {
        app: { baseUrl: "https://example.test/", basePath: "" },
        modules: {},
        xshell: {
            services: { unused: definition }, resolver: { esm: { "/unused.js": { src: "/unused.js", moduleId: "xshell" } } },
            ui: { components: {} }, assets: {}
        }
    };
    class Unused {
        static optionsSchema = timeoutSchema;
        constructor() { assert.fail("Registration must not construct unused services."); }
    }
    globalThis.window = { document: {} };
    globalThis.CSSStyleSheet = class { replaceSync() {} };
    t.after(() => {
        delete globalThis.window;
        delete globalThis.CSSStyleSheet;
    });
    const { default: XShell } = await import("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/xshell.js");
    const xshell = new XShell();
    t.after(() => {
        xshell._bus?._channel.port1.close();
        xshell._bus?._channel.port2.close();
    });
    t.mock.method(xshell, "validateConfig", async () => {});
    t.mock.method(Contracts.prototype, "getContractItemById", id => id === "unused" ? { id, contract: {} } : undefined);
    t.mock.method(Loader.prototype, "load", async resource => resource === "esm:/unused.js" ? Unused : assert.fail(resource));

    await assert.rejects(xshell.init(config, {}), /Invalid options for service 'unused' at '#\/timeout'/);
    assert.equal(xshell._servicesInitialized, false);
    assert.equal(xshell._services.has("unused"), false);
});

test("validated constructor injection preserves lazy dependency resolution", async () => {
    class Dependency {
        static optionsSchema = { type: "object", additionalProperties: false };
        value() { return 42; }
    }
    class Consumer {
        static optionsSchema = { type: "object", additionalProperties: false };
        constructor({ dependency }) { this.dependency = dependency; }
    }
    const definitions = {
        dependency: { contract: "dependency", implementation: "/services/dependency.js", lifetime: "singleton" },
        consumer: { contract: "consumer", implementation: "/services/consumer.js", lifetime: "singleton" }
    };
    const implementations = {
        "esm:/services/dependency.js": Dependency,
        "esm:/services/consumer.js": Consumer
    };
    const config = {
        app: { baseUrl: "https://example.test/" },
        modules: { test: { files: [] } },
        xshell: { services: definitions, files: [] }
    };
    const services = new Services({
        config,
        loader: { async load(resource) { return implementations[resource]; } },
        contracts: { getContractItemById(id) { return { id, contract: { methods: {}, properties: {} } }; } },
        resolver: createServiceResolver(config)
    });

    await services.init();
    const consumer = services.resolve("consumer");

    assert.equal(consumer.dependency.value(), 42);
    assert.strictEqual(services.resolve("consumer"), consumer);
    assert.equal(services.getServiceInfo("dependency").state, "created");
});

test("Navigation validates service options before lazy singleton construction", async () => {
    for (const mode of ["hash", "path"]) {
        const body = { querySelectorAll() { return []; } };
        const originalDocument = globalThis.document;
        globalThis.document = { body };
        try {
            const { bus, config, services } = createServices(Navigation, { mode }, "navigation");
            const areas = { getDefaultArea() { return null; } };
            const resolver = {};
            config.app.basePath = "";
            config.xshell.assets = { basePath: "/_assets" };
            services.register("areas", areas);
            services.register("bus", bus);
            services.register("config", config);
            services.register("resolver", resolver);
            services.register("menus", {});
            services.register("logger", {});

            await services.init();

            assert.equal(services.getServiceInfo("navigation").state, "");
            const first = services.resolve("navigation");
            assert.strictEqual(services.resolve("navigation"), first);
            assert.equal(first.mode, mode);
            assert.ok(["_areas", "_bus", "_config", "_resolver", "_container"].every(name => !(name in first)));
        } finally {
            globalThis.document = originalDocument;
        }
    }
});

test("Areas validates options and injects config and bus before lazy singleton construction", async () => {
    const options = { default: "main", definitions: { main: { prefix: "/main", routes: { "/test": "/_assets/test/pages/index.js" } } } };
    const { bus, config, services } = createServices(Areas, options, "areas");
    bus.addEventListener = () => {};
    config.xshell.assets = { basePath: "/_assets" };
    services.register("bus", bus);
    services.register("config", config);

    await services.init();

    assert.equal(services.getServiceInfo("areas").state, "");
    const first = services.resolve("areas");
    assert.strictEqual(services.resolve("areas"), first);
    assert.equal(first.getDefaultArea().id, "main");
    assert.ok(["_bus", "_config", "_areas", "_sources"].every(name => !(name in first)));
});

test("Areas rejects missing, invalid, and unknown service options without constructing", async () => {
    for (const [options, expected] of [
        [{ definitions: {} }, /required property "default"/],
        [{ default: "", definitions: {} }, /#\/default/],
        [{ default: null, definitions: {}, unknown: true }, /additional properties schema/],
        [{ default: null, definitions: { main: { unknown: true } } }, /additional properties schema/]
    ]) {
        const { config, services } = createServices(Areas, options, "areas");
        config.xshell.assets = { basePath: "/_assets" };
        services.register("bus", { addEventListener() {} });
        services.register("config", config);
        await assert.rejects(services.init(), expected);
        assert.equal(services.has("areas"), false);
    }
});

test("Navigation receives the configured Areas singleton through service injection", async () => {
    const definitions = {
        areas: { contract: "areas", implementation: "/services/areas.js", lifetime: "singleton", options: { default: "main", definitions: { main: { prefix: "/main" } } } },
        navigation: { contract: "navigation", implementation: "/services/navigation.js", lifetime: "singleton", options: { mode: "path" } }
    };
    const implementations = {
        "esm:/services/areas.js": Areas,
        "esm:/services/navigation.js": Navigation
    };
    const config = {
        app: { basePath: "", baseUrl: "https://example.test/" },
        modules: { test: { files: [] } },
        xshell: { assets: { basePath: "/_assets" }, services: definitions, files: [] }
    };
    const bus = { addEventListener() {}, emit() {} };
    const resolver = createServiceResolver(config);
    const services = new Services({
        config,
        loader: { async load(resource) { return implementations[resource]; } },
        contracts: { getContractItemById(id) { return { id, contract: { methods: {}, properties: {} } }; } },
        resolver,
        bus
    });
    services.register("bus", bus);
    services.register("config", config);
    services.register("resolver", resolver);
    services.register("menus", {});
    services.register("logger", {});
    const originalDocument = globalThis.document;
    globalThis.document = { body: { querySelectorAll() { return []; } } };
    try {
        await services.init();
        const navigation = services.resolve("navigation");
        assert.equal(navigation.mode, "path");
        assert.equal(services.resolve("areas").getDefaultArea().id, "main");
    } finally {
        globalThis.document = originalDocument;
    }
});

test("Navigation rejects missing, invalid, and unknown service options without constructing", async () => {
    for (const [options, expected] of [
        [{}, /required property "mode"/],
        [{ mode: "query" }, /#\/mode.*does not match any/],
        [{ mode: "path", unknown: true }, /additional properties schema/]
    ]) {
        const { services } = createServices(Navigation, options, "navigation");
        await assert.rejects(services.init(), expected);
        assert.equal(services.has("navigation"), false);
    }
});
