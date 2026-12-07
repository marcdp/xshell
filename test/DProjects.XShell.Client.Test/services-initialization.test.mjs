import assert from "node:assert/strict";
import test from "node:test";

import Services from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services.js";

function createServices(definitions = {}, load = () => { throw new Error("Unexpected load."); }) {
    return new Services({
        config: { app: { baseUrl: "https://example.test/" }, modules: {}, xshell: { services: definitions } },
        loader: { load },
        contracts: { getContractItemById: id => ({ id, contract: {} }) },
        resolver: { resolve: () => ({ definition: { moduleId: "xshell" } }) }
    });
}

function configuredService(name) {
    return { contract: name, implementation: `/${name}.js`, lifetime: "singleton" };
}

test("registry treats prototype property names as ordinary case-sensitive service names", () => {
    const services = createServices();
    const scope = services.beginScope();
    const names = ["constructor", "toString", "hasOwnProperty", "__proto__"];

    // Check lookup before registration, then verify every name has its own record.
    for (const name of ["missing", ...names]) {
        assert.equal(scope.has(name), false);
        assert.equal(scope.getServiceInfo(name), undefined);
        assert.throws(() => scope.resolve(name), { message: `Service not found: ${name}` });
        assert.throws(() => scope.initialize(name), { message: `Service not found: ${name}` });
    }
    for (const name of names) {
        const instance = { name };
        services.register(name, instance);
        assert.equal(scope.has(name), true);
        assert.strictEqual(scope.resolve(name), instance);
        assert.equal(scope.getServiceInfo(name).id, name);
        assert.throws(() => services.register(name, {}), { message: `Service already exists: ${name}` });
    }
    assert.deepEqual(scope.registry.map(item => item.id), names);
    assert.equal(scope.has("Constructor"), false);
    const capitalized = {};
    services.register("Constructor", capitalized);
    assert.strictEqual(scope.resolve("Constructor"), capitalized);
    assert.notStrictEqual(scope.resolve("constructor"), capitalized);
});

test("configured prototype property names retain their contract and options", async () => {
    // class
    class ExampleService {
        // options schema
        static optionsSchema = { type: "object", properties: { name: { type: "string" } }, required: ["name"] };

        // ctor
        constructor(dependencies, { name }) { this.name = name; }
    }
    const names = ["constructor", "toString", "hasOwnProperty", "__proto__"];
    const definitions = Object.fromEntries(names.map(name => [name, { ...configuredService("example"), options: { name } }]));
    const services = createServices(definitions, () => ExampleService);

    await services.init();

    // The projected metadata stays frozen and independent of later construction.
    const snapshot = services.registry;
    assert.deepEqual(snapshot.map(({ id, contractId }) => [id, contractId]), names.map(name => [name, "example"]));
    for (const name of names) assert.equal(services.resolve(name).name, name);
    assert.ok(Object.isFrozen(snapshot));
    assert.ok(snapshot.every(item => Object.isFrozen(item) && Object.isFrozen(item.tags)));
    assert.ok(snapshot.every(item => !Object.hasOwn(item, "options") && !Object.hasOwn(item, "instance")));
    assert.throws(() => { snapshot[0].state = "changed"; }, TypeError);
    assert.throws(() => { snapshot.pop(); }, TypeError);
    assert.equal(snapshot[0].state, "");
    assert.equal(services.getServiceInfo(names[0]).state, "created");
});

test("initialize awaits one shared asynchronous initialization and returns the resolved singleton", async () => {
    const services = createServices();
    let initCalls = 0;
    let release;
    const ready = new Promise(resolve => { release = resolve; });
    const service = {
        async init() {
            initCalls++;
            await ready;
            this.ready = true;
        }
    };
    services.register("example", service);

    const first = services.initialize("example");
    const second = services.initialize("example");

    assert.strictEqual(first, second);
    assert.equal(initCalls, 0);
    assert.equal(services.getServiceInfo("example").state, "created");
    assert.equal(services.getServiceInfo("example").initializationState, "initializing");
    await Promise.resolve();
    assert.equal(initCalls, 1);
    release();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    assert.strictEqual(firstResult, service);
    assert.strictEqual(secondResult, service);
    assert.strictEqual(services.resolve("example"), service);
    assert.equal(service.ready, true);
    assert.equal(services.getServiceInfo("example").initializationState, "initialized");
    assert.strictEqual(await services.initialize("example"), service);
    assert.equal(initCalls, 1);
});

test("initialize supports synchronous init methods and binds this to the singleton", async () => {
    const services = createServices();
    const service = {
        init() {
            assert.strictEqual(this, service);
            this.ready = true;
        }
    };
    services.register("example", service);

    assert.strictEqual(await services.initialize("example"), service);
    assert.equal(service.ready, true);
    assert.equal(services.getServiceInfo("example").initializationState, "initialized");
});

test("resolve remains synchronous and does not initialize a lazily constructed service", () => {
    const services = createServices();
    let initCalls = 0;
    class ExampleService {
        static optionsSchema = { type: "object", additionalProperties: false };
        init() { initCalls++; }
    }
    services.register("example", null, {
        implementationItem: { class: ExampleService },
        contractItem: { contract: { methods: { init: {} } } }
    });

    const service = services.resolve("example");

    assert.ok(service instanceof ExampleService);
    assert.equal(service instanceof Promise, false);
    assert.equal(initCalls, 0);
    assert.equal(services.getServiceInfo("example").state, "created");
    assert.equal(services.getServiceInfo("example").initializationState, "not-initialized");
});

test("Services.init finalizes the registry once without initializing registered instances", async () => {
    const pending = Promise.withResolvers();
    const loads = [];
    const services = createServices({ configured: configuredService("configured") }, resource => {
        loads.push(resource);
        return pending.promise;
    });
    let initCalls = 0;
    const service = { init() { initCalls++; } };
    services.register("example", service);

    // An overlapping call rejects while the original load remains in progress.
    const first = services.init();
    const overlapping = assert.rejects(services.init(), /Cannot initialize service registry while initializing/);
    assert.equal(services.has("configured"), false);
    pending.resolve(class ConfiguredService {});
    await Promise.all([first, overlapping]);

    // Registry completion leaves construction and instance initialization to their callers.
    assert.equal(services.has("configured"), true);
    assert.equal(services.getServiceInfo("configured").state, "");
    assert.equal(initCalls, 0);
    assert.strictEqual(services.resolve("example"), service);
    assert.equal(services.getServiceInfo("example").initializationState, "not-initialized");
    assert.throws(() => services.register("late", {}), /Service registry is immutable after initialization/);
    await assert.rejects(services.init(), /Cannot initialize service registry while initialized/);
    assert.deepEqual(loads, ["esm:/configured.js"]);
});

test("registry loading failure is terminal and blocks late implementation registrations", { timeout: 5000 }, async () => {
    const names = ["early", "broken", "late"];
    const definitions = Object.fromEntries(names.map(name => [name, configuredService(name)]));
    const pending = new Map(names.map(name => [`esm:/${name}.js`, Promise.withResolvers()]));
    const loads = [];
    const services = createServices(definitions, resource => {
        loads.push(resource);
        return pending.get(resource).promise;
    });
    const early = pending.get("esm:/early.js");
    const broken = pending.get("esm:/broken.js");
    const late = pending.get("esm:/late.js");
    const failure = new Error("Implementation load failed.");
    services.register("core", {});

    // All loads start together, and successful loads can register before the others settle.
    const startup = services.init();
    assert.deepEqual(loads, [...pending.keys()]);
    early.resolve(class EarlyService {});
    await early.promise;
    assert.deepEqual(services.registry.map(item => item.id), ["core", "early"]);

    // The original failure reaches startup while the late load is still pending.
    broken.reject(failure);
    await assert.rejects(startup, error => error === failure);
    assert.throws(() => services.register("manual", {}), /Service registry is immutable after failed initialization/);
    await assert.rejects(services.init(), /Cannot initialize service registry while failed/);
    assert.deepEqual(loads, [...pending.keys()]);

    late.resolve(class LateService {});
    await late.promise;
    assert.deepEqual(services.registry.map(item => item.id), ["core", "early"]);
});

test("configured registration collisions fail startup and close the registry", async () => {
    const services = createServices({ core: configuredService("core") }, () => class ConfiguredService {});
    const core = {};
    services.register("core", core);

    // Keep the first provider and propagate the registration error.
    await assert.rejects(services.init(), { message: "Service already exists: core" });
    assert.strictEqual(services.resolve("core"), core);
    assert.throws(() => services.register("late", {}), /Service registry is immutable after failed initialization/);
    await assert.rejects(services.init(), /Cannot initialize service registry while failed/);
});

test("configuration validation failure closes the registry before implementation loading", async () => {
    const services = createServices({
        valid: configuredService("valid"),
        invalid: { ...configuredService("invalid"), lifetime: "application" }
    }, () => assert.fail("Implementations should load only after validation."));

    await assert.rejects(services.init(), { message: "Invalid lifetime 'application' for configured service 'invalid'." });
    assert.deepEqual(services.registry, []);
    assert.throws(() => services.register("late", {}), /Service registry is immutable after failed initialization/);
    await assert.rejects(services.init(), /Cannot initialize service registry while failed/);
});

test("initialize retains a missing-init failure without retrying", async () => {
    const services = createServices();
    const service = {};
    services.register("example", service);

    const first = services.initialize("example");
    await assert.rejects(first, /Service 'example' does not implement init\(\)\./);
    const second = services.initialize("example");

    assert.strictEqual(second, first);
    await assert.rejects(second, /Service 'example' does not implement init\(\)\./);
    assert.strictEqual(services.resolve("example"), service);
    assert.equal(services.getServiceInfo("example").state, "created");
    assert.equal(services.getServiceInfo("example").initializationState, "failed");
});

test("initialize propagates and retains the original failure without automatic retry", async () => {
    const services = createServices();
    const failure = new Error("Initialization failed.");
    let initCalls = 0;
    const service = { init() { initCalls++; throw failure; } };
    services.register("example", service);

    const first = services.initialize("example");
    await assert.rejects(first, error => error === failure);
    const second = services.initialize("example");

    assert.strictEqual(second, first);
    await assert.rejects(second, error => error === failure);
    assert.equal(initCalls, 1);
    assert.strictEqual(services.resolve("example"), service);
    assert.equal(services.getServiceInfo("example").state, "created");
    assert.equal(services.getServiceInfo("example").initializationState, "failed");
});

test("initialize preserves construction contract validation and dependency cycle handling", () => {
    const invalidServices = createServices();
    class InvalidService {
        static optionsSchema = { type: "object", additionalProperties: false };
        init() {}
    }
    invalidServices.register("invalid", null, {
        implementationItem: { class: InvalidService },
        contractItem: { contract: { methods: { execute: {} } } }
    });

    assert.throws(() => invalidServices.initialize("invalid"), /does not implement required method 'execute'/);
    assert.equal(invalidServices.getServiceInfo("invalid").state, "registered");
    assert.equal(invalidServices.getServiceInfo("invalid").initializationState, "not-initialized");

    const cyclicServices = createServices();
    class FirstService {
        static optionsSchema = { type: "object", additionalProperties: false };
        constructor({ second }) { this.second = second; }
        init() {}
    }
    class SecondService {
        static optionsSchema = { type: "object", additionalProperties: false };
        constructor({ first }) { this.first = first; }
        init() {}
    }
    cyclicServices.register("first", null, { implementationItem: { class: FirstService } });
    cyclicServices.register("second", null, { implementationItem: { class: SecondService } });

    assert.throws(() => cyclicServices.initialize("first"), /Circular service dependency detected: first -> second -> first/);
    assert.equal(cyclicServices.getServiceInfo("first").state, "registered");
    assert.equal(cyclicServices.getServiceInfo("second").state, "registered");
});
