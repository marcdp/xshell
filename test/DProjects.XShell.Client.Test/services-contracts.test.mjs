import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import TempContract from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/contracts/temp.json" with { type: "json" };
import AuthenticatedFetchContract from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/contracts/authenticated-fetch.json" with { type: "json" };
import AuthenticatedFetch from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/authenticated-fetch.js";
import ToastContract from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/contracts/toast.json" with { type: "json" };
import ConfigSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/config.schema.json" with { type: "json" };
import Temp from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/temp.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import Toast from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/services/toast.js";
import Contracts from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/contracts.js";
import Resolver from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/resolver.js";
import Services from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services.js";
import { Validator } from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/vendor/json-schema/4.1.1/json-schema.js";
import RawServiceSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/service.schema.json" with { type: "json" };
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with { type: "json" };

const ServiceSchema = { ...RawServiceSchema, $defs: { ...RawServiceSchema.$defs, [ContractSchema.$id]: ContractSchema } };

async function validateContract(file, contract) {
    // Feed the real Contracts service one generated framework inventory entry.
    const path = "/_assets/xshell/contracts/" + file;
    const contracts = new Contracts({
        config: { app: { baseUrl: "https://example.test/" }, modules: {} },
        loader: { async load(resource) {
            assert.ok(resource === "schema:service" || resource === "contract:" + file.slice(0, -5), resource);
            return resource === "schema:service" ? ServiceSchema : contract;
        } }
    }, { xshellAssetsPath: "/_assets/xshell", xshellFiles: [{ path }] });
    await contracts.init();
}

function createContractItem(id, methods = {}, properties = {}) {
    return {
        id,
        url: `/_assets/contracts/${id}.json`,
        moduleId: "contracts",
        contract: { label: id, description: `${id} contract`, methods, properties },
        size: 1,
        status: "loaded",
        time: 0
    };
}

function createServices(definitions, implementations, contractItems, { moduleId = "test", frameworkFiles = [], moduleFiles, esm = {} } = {}) {
    const loads = [];
    const config = {
        app: { basePath: "/app", baseUrl: "https://example.test/app/" },
        modules: {
            test: {
                files: moduleFiles ?? Object.values(definitions).map((service, index) => ({ path: service.implementation, size: index + 1 }))
            }
        },
        xshell: {
            services: Object.fromEntries(Object.entries(definitions).map(([id, definition]) => [id, { lifetime: "singleton", ...definition }])),
            resolver: {esm: {
                ...Object.fromEntries(Object.values(definitions).map(({implementation}) => [implementation, {src: implementation, moduleId}])),
                ...esm
            }},
            files: frameworkFiles
        }
    };
    const services = new Services({
        config,
        loader: {
            async load(resource) {
                loads.push(resource);
                return implementations[resource];
            }
        },
        contracts: {
            getContractItemById(id) {
                return contractItems[id];
            }
        },
        resolver: new Resolver({config})
    });
    return { config, loads, services };
}

// build each value descriptor in its contract location
const valueDescriptorContracts = {
    property: descriptor => ({ label: "Example", properties: { value: descriptor } }),
    eventDetailProperty: descriptor => ({ label: "Example", events: { changed: { detail: { value: descriptor } } } }),
    methodParameter: descriptor => ({ label: "Example", methods: { update: { parameters: [{ name: "value", ...descriptor }] } } }),
    returnValue: descriptor => ({ label: "Example", methods: { read: { returns: descriptor } } }),
    objectMethodParameter: descriptor => ({
        types: { collection: { type: "object", methods: { remove: { parameters: [{ name: "value", ...descriptor }] } } } }
    }),
    objectMethodReturn: descriptor => ({
        types: { collection: { type: "object", methods: { get: { returns: descriptor } } } }
    })
};

test("service value descriptors retain direct types and accept optional JSON Schema constraints", async () => {
    const nestedSchema = {
        type: "object",
        properties: {
            items: {
                type: "array",
                items: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }
            }
        }
    };

    for (const [name, createContract] of Object.entries(valueDescriptorContracts)) {
        await validateContract(`${name}-compact.json`, createContract({ type: "string" }));
        await validateContract(`${name}-structured.json`, createContract({ type: "object", schema: nestedSchema }));
    }

    await validateContract("boolean-true.json", valueDescriptorContracts.property({ type: "any", schema: true }));
    await validateContract("boolean-false.json", valueDescriptorContracts.returnValue({ type: "any", schema: false }));
});

test("service value descriptors reject schema without type or ref and unsupported value types", async () => {
    for (const [name, createContract] of Object.entries(valueDescriptorContracts)) {
        await assert.rejects(validateContract(`${name}-missing-type.json`, createContract({ schema: { type: "object" } })), /Invalid contract/);
        await assert.rejects(validateContract(`${name}-invalid-type.json`, createContract({ type: "record" })), /Invalid contract/);
    }

    await assert.rejects(validateContract("invalid-schema.json", valueDescriptorContracts.methodParameter({ type: "object", schema: "object" })), /Invalid contract/);
});

test("service contracts accept contract-local named type references in every descriptor location", async () => {
    await validateContract("named-types.json", {
        label: "Tasks",
        types: {
            task: { type: "object", description: "A task record", schema: { required: ["id"] } }
        },
        properties: {
            selected: { ref: "task" },
            fallback: { ref: "task", readonly: true }
        },
        methods: {
            save: {
                parameters: [{ name: "task", ref: "task", required: true }],
                returns: { ref: "task" }
            }
        },
        events: {
            changed: { detail: { task: { ref: "task", required: true } } }
        }
    });
});

test("service contracts without named types remain valid", async () => {
    await validateContract("legacy.json", {
        label: "Legacy",
        properties: { value: { type: "string" } },
        methods: { read: { returns: { type: "string" } } }
    });
});

test("service contracts accept named object methods on property values and method results", async () => {
    // Validate direct descriptors, local references, and a self-reference without traversing types.
    const contract = {
        types: {
            entry: { type: "object", description: "A stored entry.", schema: { required: ["name"] } },
            collection: {
                type: "object",
                methods: {
                    get: { parameters: [{ name: "name", type: "string", required: true }], returns: { ref: "entry" } },
                    add: { parameters: [{ name: "entry", ref: "entry" }], returns: { ref: "collection" } },
                    remove: { parameters: [{ name: "name", type: "string" }], returns: { type: "void" } }
                }
            },
            emptyCollection: { type: "object", methods: {} },
            status: { type: "string" }
        },
        properties: { entries: { ref: "collection", readonly: true } },
        methods: { getCollection: { returns: { ref: "collection" } } }
    };
    await validateContract("object-methods.json", contract);
    assert.ok(Object.isFrozen(contract.types.collection.methods.add.parameters[0]));
    assert.ok(Object.isFrozen(contract.types.collection.methods.get.returns));
});

test("service contract named type references must resolve locally with useful diagnostics", async () => {
    const owner = { label: "Owner", types: { task: { type: "object" } }, properties: { task: { ref: "task" } } };
    const consumer = { label: "Consumer", properties: { task: { ref: "task" } } };
    const unresolvedContracts = {
        property: [valueDescriptorContracts.property({ ref: "missing" }), "properties.value.ref"],
        parameter: [valueDescriptorContracts.methodParameter({ ref: "missing" }), "methods.update.parameters[0].ref"],
        returnValue: [valueDescriptorContracts.returnValue({ ref: "missing" }), "methods.read.returns.ref"],
        eventDetail: [valueDescriptorContracts.eventDetailProperty({ ref: "missing" }), "events.changed.detail.value.ref"],
        objectMethodParameter: [valueDescriptorContracts.objectMethodParameter({ ref: "missing" }), "types.collection.methods.remove.parameters[0].ref"],
        objectMethodReturn: [valueDescriptorContracts.objectMethodReturn({ ref: "missing" }), "types.collection.methods.get.returns.ref"]
    };

    await validateContract("owner.json", owner);
    for (const [name, [contract, location]] of Object.entries(unresolvedContracts)) {
        const original = structuredClone(contract);
        await assert.rejects(
            validateContract(`${name}.json`, contract),
            error => error.message.includes("'missing'") && error.message.includes(`'${location}'`)
        );
        assert.deepEqual(contract, original);
    }
    await assert.rejects(validateContract("consumer.json", consumer), /Undefined type reference 'task'/);
});

test("service contract named type references reject invalid descriptor combinations", async () => {
    for (const [name, descriptor] of Object.entries({
        empty: { ref: "" },
        both: { type: "object", ref: "task" },
        neither: { description: "Missing type metadata" },
        schema: { ref: "task", schema: { type: "object" } }
    })) {
        for (const location of ["property", "objectMethodParameter", "objectMethodReturn"]) {
            // Keep the referenced type in scope so only the malformed descriptor causes rejection.
            const contract = valueDescriptorContracts[location](descriptor);
            contract.types = { ...contract.types, task: { type: "object" } };
            await assert.rejects(validateContract(`${location}-${name}.json`, contract), error => Array.isArray(error.cause));
        }
    }
});

test("service contract named type definitions require a nonempty name and valid value type", async () => {
    for (const [name, types] of Object.entries({
        emptyName: { "": { type: "object" } },
        missingType: { task: { description: "Missing value type" } },
        invalidType: { task: { type: "record" } },
        invalidSchema: { task: { type: "object", schema: "object" } },
        additionalField: { task: { type: "object", required: true } },
        nestedProperties: { task: { type: "object", properties: {} } },
        nestedEvents: { task: { type: "object", events: {} } },
        nestedTypes: { task: { type: "object", types: {} } }
    })) {
        await assert.rejects(validateContract(`${name}.json`, { label: "Invalid", types }), /Invalid contract/);
    }
});

test("named type methods require an object value type and well-formed method descriptors", async () => {
    // Check both the methods map and the existing descriptor constraints.
    for (const type of ContractSchema.$defs.valueType.enum.filter(type => type !== "object")) {
        await assert.rejects(validateContract(`${type}-methods.json`, { types: { value: { type, methods: {} } } }), /Invalid contract/);
    }
    for (const [name, methods] of Object.entries({
        invalidMap: [],
        invalidMethod: { get: "lookup" },
        extraField: { get: { unknown: true } },
        invalidParameter: { get: { parameters: [{ type: "string" }] } },
        invalidReturn: { get: { returns: "string" } }
    })) {
        await assert.rejects(validateContract(`${name}.json`, { types: { value: { type: "object", methods } } }), /Invalid contract/);
    }
});

test("service value descriptors preserve compact API metadata", async () => {
    await validateContract("metadata.json", {
        label: "Example",
        properties: { mode: { type: "string", description: "Operation mode", default: "safe", readonly: true, enum: ["safe", "fast"] } },
        events: { changed: { detail: { mode: { type: "string", description: "Current mode", required: true } } } },
        methods: {
            setMode: {
                parameters: [{ name: "mode", type: "string", description: "New mode", required: true, default: "safe", enum: ["safe", "fast"] }],
                returns: { type: "boolean", description: "Whether the mode changed" }
            }
        }
    });
});

test("configured services load eagerly but instantiate lazily as singletons", async () => {
    let constructions = 0;
    class ExampleService {

        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };

        constructor() {
            constructions++;
        }

        execute() {}
    }
    const definitions = { example: { contract: "example", implementation: "/_assets/test/services/example.js", lifetime: "singleton" } };
    const implementations = { "esm:/_assets/test/services/example.js": ExampleService };
    const contractItems = { example: createContractItem("example", { execute: {} }) };
    const { loads, services } = createServices(definitions, implementations, contractItems);

    await services.init();

    assert.deepEqual(loads, ["esm:/_assets/test/services/example.js"]);
    assert.equal(constructions, 0);
    assert.equal(services.getServiceInfo("example").state, "");

    const first = services.resolve("example");
    const second = services.resolve("example");

    assert.equal(constructions, 1);
    assert.equal(first, second);
    assert.equal(services.getServiceInfo("example").state, "created");
});

test("configured services receive private implementation options alongside lazy dependency injection", async () => {
    let constructions = 0;
    const options = {
        path: "/data/",
        enabled: false,
        nested: { retries: 3 },
        modes: ["safe", { name: "fast" }]
    };
    const originalOptions = structuredClone(options);
    class DependencyService {

        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };

        getValue() {
            return 42;
        }
    }
    class ConsumerService {

        static optionsSchema = {
            type: "object",
            properties: {
                path: { type: "string" },
                enabled: { type: "boolean" },
                nested: {
                    type: "object",
                    properties: { retries: { type: "integer" } },
                    required: ["retries"],
                    additionalProperties: false
                },
                modes: { type: "array" }
            },
            required: ["path", "enabled", "nested", "modes"],
            additionalProperties: false
        };

        constructor({ dependency }, configuredOptions) {
            constructions++;
            this.dependency = dependency;
            this.options = configuredOptions;
        }
    }
    const definitions = {
        dependency: { contract: "dependency", implementation: "/_assets/test/services/dependency.js", lifetime: "singleton" },
        consumer: { contract: "consumer", implementation: "/_assets/test/services/consumer.js", lifetime: "singleton", options }
    };
    const implementations = {
        "esm:/_assets/test/services/dependency.js": DependencyService,
        "esm:/_assets/test/services/consumer.js": ConsumerService
    };
    const contractItems = {
        dependency: createContractItem("dependency", { getValue: {} }),
        consumer: createContractItem("consumer")
    };
    const { services } = createServices(definitions, implementations, contractItems);

    await services.init();

    assert.equal(constructions, 0);
    const first = services.resolve("consumer");
    const second = services.resolve("consumer");
    assert.strictEqual(first, second);
    assert.equal(constructions, 1);
    assert.equal(first.dependency.getValue(), 42);
    assert.strictEqual(first.options, options);
    assert.deepEqual(first.options, originalOptions);
    assert.deepEqual(options, originalOptions);
    assert.equal(services.getServiceInfo("dependency").state, "created");
    assert.equal("options" in services.getServiceInfo("consumer"), false);
    assert.equal("options" in services.registry.find(item => item.id === "consumer"), false);
});

test("services without configured options receive an empty object", async () => {
    class ExampleService {

        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };

        constructor(services, options) {
            this.options = options;
        }
    }
    const definitions = { example: { contract: "example", implementation: "/_assets/test/services/example.js", lifetime: "singleton" } };
    const implementations = { "esm:/_assets/test/services/example.js": ExampleService };
    const { services } = createServices(definitions, implementations, { example: createContractItem("example") });

    await services.init();

    assert.deepEqual(services.resolve("example").options, {});
});

test("service registrations sharing an implementation receive their own configured options", async () => {
    class SharedService {

        static optionsSchema = {
            type: "object",
            properties: { name: { type: "string" } },
            required: ["name"],
            additionalProperties: false
        };

        constructor(services, options) {
            this.options = options;
        }
    }
    const implementation = "/_assets/test/services/shared.js";
    const firstOptions = { name: "first" };
    const secondOptions = { name: "second" };
    const definitions = {
        first: { contract: "shared", implementation, options: firstOptions },
        second: { contract: "shared", implementation, options: secondOptions }
    };
    const implementations = { [`esm:${implementation}`]: SharedService };
    const { services } = createServices(definitions, implementations, { shared: createContractItem("shared") });

    await services.init();

    assert.strictEqual(services.resolve("first").options, firstOptions);
    assert.strictEqual(services.resolve("second").options, secondOptions);
    assert.notStrictEqual(services.resolve("first"), services.resolve("second"));
});

test("service configuration schema accepts object options and rejects other JSON types", () => {
    const validator = new Validator(ConfigSchema.$defs.xshellService, "2020-12");
    const service = { contract: "example", implementation: "/services/example.js", lifetime: "singleton" };

    assert.equal(validator.validate(service).valid, true);
    assert.equal(validator.validate({ ...service, options: { nested: { enabled: true }, values: [1, "two", null] } }).valid, true);
    assert.equal(validator.validate({ ...service, args: {} }).valid, false);
    for (const options of ["invalid", ["invalid"], null]) {
        assert.equal(validator.validate({ ...service, options }).valid, false, JSON.stringify(options));
    }
});

test("configured AuthenticatedFetch resolves lazily and injects one transparent callable facade", async () => {
    const source = readFileSync(new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/index.jsonc", import.meta.url), "utf8");
    const {services: registrations} = JSON.parse(source.replace(/^\s*\/\/[^\r\n]*/gm, "").replace(/,(?=\s*[}\]])/g, ""));
    const registration = registrations.authenticatedFetch;
    assert.deepEqual(registration, {contract:"authenticated-fetch", implementation:"/services/authenticated-fetch.js", lifetime:"singleton"});
    assert.equal(new Validator(ConfigSchema.$defs.xshellService, "2020-12").validate(registration).valid, true);
    await validateContract("authenticated-fetch.json", AuthenticatedFetchContract);

    // Load the authored registration and inject the facade into another Service through the container.
    class Consumer {
        static optionsSchema = {type:"object", additionalProperties:false};
        constructor({authenticatedFetch}) { this.fetch = authenticatedFetch; }
    }
    const configure = definition => createServices(
        {authenticatedFetch:definition, consumer:{contract:"consumer", implementation:"/services/consumer.js"}},
        {"esm:/services/authenticated-fetch.js":AuthenticatedFetch, "esm:/services/consumer.js":Consumer},
        {"authenticated-fetch":{...createContractItem("authenticated-fetch"), contract:AuthenticatedFetchContract}, consumer:createContractItem("consumer")}
    ).services;
    const services = configure({...registration, options:{}});
    const calls = [];
    const response = new Response("denied", {status:403});
    let result = Promise.resolve(response);
    services.register("vault", {connections:{fetch(input, init) { calls.push([input, init]); return result; }}});
    await services.init();
    assert.equal(services.getServiceInfo("authenticatedFetch").state, "");
    const instance = services.resolve("authenticatedFetch");
    const injected = services.resolve("consumer").fetch;
    assert.ok(instance instanceof AuthenticatedFetch);
    assert.equal(typeof injected, "function");
    assert.equal(services.beginScope().resolve("authenticatedFetch"), instance);
    for (const type of ["page", "component", "module", "command", "query"]) {
        assert.equal(services.resolve("authenticatedFetch", {type, id:"example"}), injected);
    }
    assert.equal(injected.identities, undefined);
    assert.equal(injected.fetch, undefined);

    // Preserve native input identity, unconsumed bodies, the AbortSignal, and the original Promise.
    const controller = new AbortController();
    const input = new Request("https://example.test/items", {method:"POST", body:"synthetic"});
    const init = {body:new Blob(["synthetic"]), signal:controller.signal, interactive:false, connection:"work:company-files"};
    assert.equal(injected(input, init), result);
    assert.equal(await result, response);
    assert.equal(calls[0][0], input);
    assert.equal(calls[0][1], init);
    assert.equal(input.bodyUsed, false);
    assert.equal(input.body.locked, false);
    assert.equal(instance.fetch(input), result);
    assert.equal(calls[1][1], undefined);
    const failure = new Error("Vault has no matching realm");
    result = Promise.reject(failure);
    await assert.rejects(injected(input), error => error === failure);
    result = new Promise((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason), {once:true}));
    const aborted = injected(input, init);
    controller.abort();
    await assert.rejects(aborted, error => error === controller.signal.reason);

    const invalid = configure({...registration, options:{retry:true}});
    await assert.rejects(invalid.init(), /authenticatedFetch.*invalid options|invalid options.*authenticatedFetch/i);
    assert.equal(invalid.has("authenticatedFetch"), false);
});

test("service options require a static JSON Schema object the validator can use", async () => {
    const invalidImplementations = [
        [class MissingSchema {}, /must define a static optionsSchema object/],
        [class NullSchema { static optionsSchema = null; }, /expected a JSON Schema object/],
        [class ArraySchema { static optionsSchema = []; }, /expected a JSON Schema object/],
        [class MalformedSchema {
            static optionsSchema = { type: "object", patternProperties: { "[": { type: "string" } } };
        }, /invalid static optionsSchema/]
    ];

    for (const [implementation, expected] of invalidImplementations) {
        const definitions = { example: { contract: "example", implementation: "/_assets/test/services/example.js", lifetime: "singleton" } };
        const implementations = { "esm:/_assets/test/services/example.js": implementation };
        const { services } = createServices(definitions, implementations, { example: createContractItem("example") });

        await assert.rejects(services.init(), expected);
        assert.equal(services.has("example"), false);
    }
});

test("service option validation rejects missing, incorrectly typed, and unknown options", async () => {
    let constructions = 0;
    class ExampleService {
        static optionsSchema = {
            type: "object",
            properties: { timeout: { type: "integer", minimum: 0 } },
            required: ["timeout"],
            additionalProperties: false
        };
        constructor() { constructions++; }
    }
    const invalidOptions = [
        [{}, /required property "timeout"/],
        [{ timeout: "30" }, /#\/timeout.*type "string" is invalid/],
        [{ timeout: 30, unknown: true }, /additional properties schema/]
    ];

    for (const [options, expected] of invalidOptions) {
        const definitions = {
            example: { contract: "example", implementation: "/_assets/test/services/example.js", lifetime: "singleton", options }
        };
        const implementations = { "esm:/_assets/test/services/example.js": ExampleService };
        const { services } = createServices(definitions, implementations, { example: createContractItem("example") });

        await assert.rejects(services.init(), expected);
        assert.equal(services.has("example"), false);
    }
    assert.equal(constructions, 0);
});

test("valid configured options are validated before registration without mutation", async () => {
    const order = [];
    const options = { timeout: 30 };
    const schema = {
        type: "object",
        properties: { timeout: { type: "integer", minimum: 0 } },
        required: ["timeout"],
        additionalProperties: false
    };
    const originalOptions = structuredClone(options);
    const originalSchema = structuredClone(schema);
    class ExampleService {
        static get optionsSchema() {
            order.push("validate");
            return schema;
        }
        constructor(services, configuredOptions) {
            order.push("construct");
            this.options = configuredOptions;
        }
    }
    const definitions = {
        example: { contract: "example", implementation: "/_assets/test/services/example.js", lifetime: "singleton", options }
    };
    const implementations = { "esm:/_assets/test/services/example.js": ExampleService };
    const { services } = createServices(definitions, implementations, { example: createContractItem("example") });

    await services.init();
    assert.deepEqual(order, ["validate"]);

    const instance = services.resolve("example");

    assert.strictEqual(instance.options, options);
    assert.deepEqual(order, ["validate", "construct"]);
    assert.deepEqual(options, originalOptions);
    assert.deepEqual(schema, originalSchema);
});

test("omitted service options validate as an empty object", async () => {
    class ExampleService {
        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };
        constructor(services, options) { this.options = options; }
    }
    const definitions = { example: { contract: "example", implementation: "/_assets/test/services/example.js", lifetime: "singleton" } };
    const implementations = { "esm:/_assets/test/services/example.js": ExampleService };
    const { services } = createServices(definitions, implementations, { example: createContractItem("example") });

    await services.init();

    assert.deepEqual(services.resolve("example").options, {});
});

test("option changes on mutable configured inputs are revalidated before construction", async () => {
    let constructions = 0;
    const options = { timeout: 30 };
    const schema = {
        type: "object",
        properties: { timeout: { type: "integer", minimum: 0 } },
        required: ["timeout"],
        additionalProperties: false
    };
    const originalOptions = structuredClone(options);
    const originalSchema = structuredClone(schema);
    class ExampleService {
        static optionsSchema = schema;
        constructor() { constructions++; }
    }
    const definitions = {
        example: { contract: "example", implementation: "/_assets/test/services/example.js", lifetime: "singleton", options }
    };
    const implementations = { "esm:/_assets/test/services/example.js": ExampleService };
    const { services } = createServices(definitions, implementations, { example: createContractItem("example") });

    await services.init();

    options.timeout = "30";
    assert.throws(() => services.resolve("example"), /#\/timeout.*type "string" is invalid/);
    assert.equal(constructions, 0);
    assert.equal(services.getServiceInfo("example").state, "registered");
    assert.deepEqual(options, { timeout: "30" });
    assert.deepEqual(schema, originalSchema);

    options.timeout = 30;
    assert.ok(services.resolve("example") instanceof ExampleService);
    assert.equal(constructions, 1);
    assert.deepEqual(options, originalOptions);
    assert.equal(services.getServiceInfo("example").state, "created");
});

test("failed lazy construction can be retried", async () => {
    let attempts = 0;
    class ExampleService {
        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };
        constructor() {
            if (++attempts === 1) throw new Error("construction failed");
        }
    }
    const definitions = { example: { contract: "example", implementation: "/_assets/test/services/example.js", lifetime: "singleton" } };
    const implementations = { "esm:/_assets/test/services/example.js": ExampleService };
    const contractItems = { example: createContractItem("example") };
    const { services } = createServices(definitions, implementations, contractItems);

    await services.init();
    assert.throws(() => services.resolve("example"), /construction failed/);
    assert.equal(services.getServiceInfo("example").state, "registered");
    assert.ok(services.resolve("example") instanceof ExampleService);
    assert.equal(attempts, 2);
    assert.equal(services.getServiceInfo("example").state, "created");
});

test("service inspection returns independent read-only metadata snapshots", async () => {
    class ExampleService {

        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };

        execute() {
            return 42;
        }
    }
    const definitions = { example: { contract: "example", implementation: "/_assets/test/services/example.js", lifetime: "singleton" } };
    const implementations = { "esm:/_assets/test/services/example.js": ExampleService };
    const contractItems = { example: createContractItem("example", { execute: {} }) };
    const runtime = { active: true };
    const { services } = createServices(definitions, implementations, contractItems);
    services.register("runtime", runtime);
    await services.init();

    const snapshot = services.registry;
    const example = snapshot.find(item => item.id === "example");
    assert.ok(Array.isArray(snapshot));
    assert.ok(Object.isFrozen(snapshot));
    assert.ok(Object.isFrozen(example));
    assert.deepEqual(example, {
        id: "example",
        lifetime: "singleton",
        state: "",
        initializationState: "not-initialized",
        contractId: "example",
        contractUrl: "/_assets/contracts/example.json",
        label: "example",
        tags: [],
        description: "example contract",
        icon: null,
        moduleId: "test",
        implementationName: "ExampleService",
        url: "https://example.test/app/_assets/test/services/example.js",
        size: 1,
        time: example.time
    });
    assert.equal(typeof example.time, "number");
    assert.equal("instance" in example, false);
    assert.equal("implementationItem" in example, false);
    assert.equal("contractItem" in example, false);
    assert.equal(Object.values(example).includes(ExampleService), false);
    assert.deepEqual(services.getServiceInfo("example"), example);
    assert.notStrictEqual(services.getServiceInfo("example"), example);
    assert.equal(services.getServiceInfo("missing"), undefined);
    assert.deepEqual(snapshot.find(item => item.id === "runtime"), {
        id: "runtime", lifetime: "singleton", state: "created", initializationState: "not-initialized", contractId: null, contractUrl: null, label: null, tags: [], description: null, icon: null,
        moduleId: null, implementationName: null, url: null, size: null, time: null
    });

    assert.throws(() => { example.state = "broken"; }, TypeError);
    assert.throws(() => { snapshot[0] = { id: "broken" }; }, TypeError);
    assert.throws(() => { snapshot.push({ id: "broken" }); }, TypeError);
    assert.equal(services.getServiceInfo("example").state, "");
    assert.equal(services.has("broken"), false);
    assert.strictEqual(services.resolve("runtime"), runtime);
    assert.equal(services.resolve("example").execute(), 42);
    assert.equal(example.state, "");
    assert.equal(services.registry.find(item => item.id === "example").state, "created");
});

test("configured implementation diagnostics use the resolved ESM alias location and its owner's inventory", async () => {
    class ExampleService {
        static optionsSchema = {type: "object", additionalProperties: false};
        execute() { return 42; }
    }
    const modulePath = "/_assets/test/1.2.0.hash/services/worker.js";
    const frameworkPath = "/_assets/xshell/0.9.0.dev/services/worker.js";
    const cases = [
        ["direct", modulePath, modulePath, "test", "https://example.test/app" + modulePath, 12],
        ["alias", "worker", modulePath, "test", "https://example.test/app" + modulePath, 12],
        ["framework", "framework-worker", frameworkPath, "xshell", "https://example.test/app" + frameworkPath, 34],
        ["external", "remote-worker", "https://cdn.example.test/worker.js?version=1", "test", "https://cdn.example.test/worker.js?version=1", 0],
        ["missing", "no-inventory", "/_assets/test/1.2.0.hash/services/unlisted.js", "test", "https://example.test/app/_assets/test/1.2.0.hash/services/unlisted.js", 0]
    ];
    const definitions = Object.fromEntries(cases.map(([id, implementation]) => [id, {contract: "example", implementation}]));
    const implementations = Object.fromEntries(cases.map(([, reference]) => ["esm:" + reference, ExampleService]));
    const esm = Object.fromEntries(cases.map(([, reference, src, moduleId]) => [reference, {src, moduleId}]));
    const {services, loads} = createServices(definitions, implementations, {example: createContractItem("example", {execute: {}})}, {
        esm,
        moduleFiles: [{path: modulePath, size: 12}, {path: "worker", size: 99}, {path: frameworkPath, size: 99}, {path: null, size: 99}],
        frameworkFiles: [{path: frameworkPath, size: 34}]
    });

    await services.init();
    assert.deepEqual(loads, cases.map(([, reference]) => "esm:" + reference));
    for (const [id, , , moduleId, url, size] of cases) {
        const info = services.getServiceInfo(id);
        assert.deepEqual({moduleId: info.moduleId, url: info.url, size: info.size}, {moduleId, url, size}, id);
        assert.equal(typeof info.time, "number");
        assert.equal(services.resolve(id).execute(), 42);
    }
});

test("has reports runtime and configured services without constructing lazy implementations", async () => {
    let constructions = 0;
    class ExampleService {

        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };

        constructor() {
            constructions++;
        }
    }
    const definitions = { example: { contract: "example", implementation: "/_assets/test/services/example.js", lifetime: "singleton" } };
    const implementations = { "esm:/_assets/test/services/example.js": ExampleService };
    const contractItems = { example: createContractItem("example") };
    const { services } = createServices(definitions, implementations, contractItems);
    services.register("runtime", { active: true });

    await services.init();

    assert.equal(services.has("runtime"), true);
    assert.equal(services.has("example"), true);
    assert.equal(services.has("missing"), false);
    assert.equal(constructions, 0);
});

test("service registration is rejected after initialization finalizes the registry", async () => {
    const { services } = createServices({}, {}, {});
    services.register("runtime", { active: true });

    await services.init();

    assert.equal(services.has("runtime"), true);
    assert.throws(() => services.register("late", {}), /Service registry is immutable after initialization\./);
    assert.equal(services.has("late"), false);
});

test("the framework Temp service loads lazily, validates its contract, and remains a singleton", async () => {
    const implementation = "/_assets/xshell/0.9.0.dev/temp.js";
    const contractItem = { ...createContractItem("temp"), moduleId: "xshell", contract: TempContract };
    const { config, loads, services } = createServices(
        { temp: { contract: "temp", implementation, options: { default: "default", providers: {
            default: {implementation: "/providers/temp-http.js", options: {url: "https://example.test/temp"}}
        } } } },
        { [`esm:${implementation}`]: Temp },
        { temp: contractItem },
        { moduleId: "xshell", frameworkFiles: [{ path: implementation, size: 321 }] }
    );

    services.register("config", config);
    services.register("jsonValidator", new JsonValidator());
    await services.init();
    assert.deepEqual(loads, [`esm:${implementation}`]);
    assert.equal(services.getServiceInfo("temp").state, "");

    const temp = services.resolve("temp");
    assert.deepEqual(loads, [`esm:${implementation}`]);

    assert.strictEqual(services.resolve("temp"), temp);
    assert.ok(temp instanceof Temp);
    assert.deepEqual(services.getServiceInfo("temp"), {
        id: "temp",
        lifetime: "singleton",
        state: "created",
        initializationState: "not-initialized",
        contractId: "temp",
        contractUrl: "/_assets/contracts/temp.json",
        label: TempContract.label,
        tags: TempContract.tags ?? [],
        description: TempContract.description,
        icon: null,
        moduleId: "xshell",
        implementationName: "Temp",
        url: "https://example.test/app/_assets/xshell/0.9.0.dev/temp.js",
        size: 321,
        time: services.getServiceInfo("temp").time
    });
});

test("an alternative configured Temp implementation replaces the framework default", async () => {
    class AlternativeTemp {
        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };
        async upload() { return []; }
        async getAbsoluteUrl(url) { return `alternative:${url}`; }
    }
    const implementation = "/_assets/app/services/temp.js";
    const { services } = createServices(
        { temp: { contract: "temp", implementation } },
        { [`esm:${implementation}`]: AlternativeTemp },
        { temp: { ...createContractItem("temp"), contract: TempContract } }
    );

    await services.init();

    assert.ok(services.resolve("temp") instanceof AlternativeTemp);
    assert.equal(await services.resolve("temp").getAbsoluteUrl("temp:/file.txt"), "alternative:temp:/file.txt");
});

test("the framework manifest registers Temp as a configured singleton", () => {
    const source = readFileSync(new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/index.jsonc", import.meta.url), "utf8");
    const { services } = JSON.parse(source.replace(/^\s*\/\/[^\r\n]*/gm, "").replace(/,(?=\s*[}\]])/g, ""));
    assert.deepEqual(services.temp, {
        contract: "temp", implementation: "/services/temp.js", lifetime: "singleton", options: { default: "default", providers: {} }
    });
});

test("x-datafield continues to request Temp through controller injection", () => {
    const source = readFileSync(new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/x/components/x-datafield.js", import.meta.url), "utf8");

    assert.match(source, /controller\(\{[^}]*\btemp\b[^}]*\}\)/s);
    assert.match(source, /temp\.upload\(/);
    assert.match(source, /temp\.getAbsoluteUrl\(/);
});

test("direct built-in registration rejects a missing contracted method", () => {
    const { services } = createServices({}, {}, {});
    const contractItem = createContractItem("temp", { upload: {}, getAbsoluteUrl: {} });

    assert.throws(
        () => services.register("temp", { upload() {} }, { contractItem }),
        /Service 'temp' does not implement required method 'getAbsoluteUrl'\./
    );
    assert.equal(services.has("temp"), false);
});

test("unknown contract references fail before implementation loading", async () => {
    const definitions = { toast: { contract: "toast", implementation: "/_assets/test/services/toast.js", lifetime: "singleton" } };
    const { loads, services } = createServices(definitions, {}, {});

    await assert.rejects(() => services.init(), /Service 'toast' references unknown contract 'toast'\./);
    assert.deepEqual(loads, []);
});

test("service creation rejects an implementation missing a required method", async () => {
    let constructions = 0;
    let disposals = 0;
    class InvalidService {
        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };
        constructor() { constructions++; }
        dispose() { disposals++; }
    }
    const definitions = { toast: { contract: "toast", implementation: "/_assets/test/services/toast.js", lifetime: "singleton" } };
    const implementations = { "esm:/_assets/test/services/toast.js": InvalidService };
    const contractItems = { toast: createContractItem("toast", { show: {} }) };
    const { services } = createServices(definitions, implementations, contractItems);
    await services.init();

    assert.equal(constructions, 0);
    assert.throws(() => services.resolve("toast"), /Service 'toast' does not implement required method 'show'\./);
    assert.equal(services.getServiceInfo("toast").state, "registered");
    assert.throws(() => services.resolve("toast"), /Service 'toast' does not implement required method 'show'\./);
    assert.equal(constructions, 2);
    await services.dispose();
    assert.equal(disposals, 0);
});

test("service creation accepts a declared own property", async () => {
    class IdentityService {

        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };

        constructor() {
            this.currentUser = null;
            this.refresh = () => this.currentUser;
        }
    }
    const definitions = { identity: { contract: "identity", implementation: "/_assets/test/services/identity.js", lifetime: "singleton" } };
    const implementations = { "esm:/_assets/test/services/identity.js": IdentityService };
    const contractItems = { identity: createContractItem("identity", { refresh: {} }, { currentUser: { type: "object", readonly: true } }) };
    const { services } = createServices(definitions, implementations, contractItems);
    await services.init();

    assert.equal(services.resolve("identity").currentUser, null);
    assert.equal(services.resolve("identity").refresh(), null);
});

test("service creation accepts an object API getter without executing it during validation", async () => {
    let getterCalls = 0;
    class IdentityService {

        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };

        get currentUser() {
            getterCalls++;
            throw new Error("getter must not execute during validation");
        }
    }
    const definitions = { identity: { contract: "identity", implementation: "/_assets/test/services/identity.js", lifetime: "singleton" } };
    const implementations = { "esm:/_assets/test/services/identity.js": IdentityService };
    const contractItem = createContractItem("identity", {}, { currentUser: { ref: "user", readonly: true } });
    contractItem.contract.types = { user: { type: "object", methods: { save: { returns: { type: "void" } } } } };
    const contractItems = { identity: contractItem };
    const { services } = createServices(definitions, implementations, contractItems);
    await services.init();

    const identity = services.resolve("identity");

    assert.ok(identity instanceof IdentityService);
    assert.equal(getterCalls, 0);
});

test("service creation rejects an implementation missing a required property", async () => {
    class InvalidIdentityService {
        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };
    }
    const definitions = { identity: { contract: "identity", implementation: "/_assets/test/services/identity.js", lifetime: "singleton" } };
    const implementations = { "esm:/_assets/test/services/identity.js": InvalidIdentityService };
    const contractItems = { identity: createContractItem("identity", {}, { currentUser: { type: "object", readonly: true } }) };
    const { services } = createServices(definitions, implementations, contractItems);
    await services.init();

    assert.throws(() => services.resolve("identity"), /Service 'identity' does not implement required property 'currentUser'\./);
    assert.equal(services.getServiceInfo("identity").state, "registered");
});

test("circular constructor dependencies fail with the service path", async () => {
    class ServiceA {

        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };

        constructor(services) {
            this.b = services.b;
        }
    }
    class ServiceB {

        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };

        constructor(services) {
            this.a = services.a;
        }
    }
    const definitions = {
        a: { contract: "a", implementation: "/_assets/test/services/a.js", lifetime: "singleton" },
        b: { contract: "b", implementation: "/_assets/test/services/b.js", lifetime: "singleton" }
    };
    const implementations = {
        "esm:/_assets/test/services/a.js": ServiceA,
        "esm:/_assets/test/services/b.js": ServiceB
    };
    const contractItems = { a: createContractItem("a"), b: createContractItem("b") };
    const { services } = createServices(definitions, implementations, contractItems);
    await services.init();

    assert.throws(() => services.resolve("a"), /Circular service dependency detected: a -> b -> a/);
});

test("different service names may use the same contract", async () => {
    class FirstService {

        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };

        execute() {
            return "first";
        }
    }
    class SecondService {

        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };

        execute() {
            return "second";
        }
    }
    const definitions = {
        first: { contract: "shared", implementation: "/_assets/test/services/first.js", lifetime: "singleton" },
        second: { contract: "shared", implementation: "/_assets/test/services/second.js", lifetime: "singleton" }
    };
    const implementations = {
        "esm:/_assets/test/services/first.js": FirstService,
        "esm:/_assets/test/services/second.js": SecondService
    };
    const contractItems = { shared: createContractItem("shared", { execute: {} }) };
    const { services } = createServices(definitions, implementations, contractItems);
    await services.init();

    assert.equal(services.resolve("first").execute(), "first");
    assert.equal(services.resolve("second").execute(), "second");
});

test("services receive other lazily-created services through constructor injection", async () => {
    class DependencyService {

        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };

        getValue() {
            return 42;
        }
    }
    class ConsumerService {

        static optionsSchema = {
            type: "object",
            additionalProperties: false
        };

        constructor({ dependency }) {
            this.dependency = dependency;
        }

        execute() {
            return this.dependency.getValue();
        }
    }
    const definitions = {
        dependency: { contract: "dependency", implementation: "/_assets/test/services/dependency.js", lifetime: "singleton" },
        consumer: { contract: "consumer", implementation: "/_assets/test/services/consumer.js", lifetime: "singleton" }
    };
    const implementations = {
        "esm:/_assets/test/services/dependency.js": DependencyService,
        "esm:/_assets/test/services/consumer.js": ConsumerService
    };
    const contractItems = {
        dependency: createContractItem("dependency", { getValue: {} }),
        consumer: createContractItem("consumer", { execute: {} })
    };
    const { services } = createServices(definitions, implementations, contractItems);
    await services.init();

    assert.equal(services.resolve("consumer").execute(), 42);
    assert.equal(services.getServiceInfo("dependency").state, "created");
});

test("Contracts.init rejects duplicate global IDs defensively", async () => {
    const contract = createContractItem("identity").contract;
    const contracts = new Contracts({
        config: {
            app: { basePath: "/app", baseUrl: "https://example.test/app/" },
            modules: {
                x: { assets: { path: "/_assets/x" }, files: [{ path: "/_assets/x/contracts/identity.json", size: 1 }] },
                auth: { assets: { path: "/_assets/auth" }, files: [{ path: "/_assets/auth/contracts/identity.json", size: 2 }] }
            }
        },
        loader: { async load(resource) { return resource === "schema:service" ? ServiceSchema : contract; } }
    }, {});

    await assert.rejects(
        () => contracts.init(),
        error => error.message.includes("Duplicate contract 'identity'") && error.message.includes("module 'x'") && error.message.includes("module 'auth'")
    );
});

test("Contracts.init ignores lookalike directories and non-JSON files", async () => {
    const loads = [];
    const contracts = new Contracts({
        config: {
            app: { basePath: "/app", baseUrl: "https://example.test/app/" },
            modules: {
                x: {
                    assets: { path: "/_assets/x" },
                    files: [
                        { path: "/_assets/x/contracts/toast.json", size: 1 },
                        { path: "/_assets/x/contracts/readme.txt", size: 2 },
                        { path: "/_assets/x/contracts-old/legacy.json", size: 3 }
                    ]
                }
            }
        },
        loader: {
            async load(resource) {
                if (resource === "schema:service") return ServiceSchema;
                loads.push(resource);
                return createContractItem("toast").contract;
            }
        }
    }, {});

    await contracts.init();

    assert.deepEqual(loads, ["contract:toast"]);
    assert.deepEqual(contracts.registry.map(item => item.id), ["toast"]);
    const registry = contracts.registry;
    assert.equal(Object.isFrozen(registry), true);
    assert.equal(Object.isFrozen(registry[0]), true);
    assert.equal(registry[0].label, "toast");
    assert.equal(Object.hasOwn(registry[0], "contract"), false);
    assert.throws(() => { registry[0].label = "changed"; }, TypeError);
    assert.equal(contracts.getContractById("toast").label, "toast");
});

test("Contracts.init discovers the framework Temp contract", async () => {
    const loads = [];
    const contracts = new Contracts({
        config: {
            app: { basePath: "/app", baseUrl: "https://example.test/app/" },
            modules: {}
        },
        loader: {
            async load(resource) {
                if (resource === "schema:service") return ServiceSchema;
                loads.push(resource);
                return TempContract;
            }
        }
    }, { xshellAssetsPath: "/_assets/xshell", xshellFiles: [{ path: "/_assets/xshell/contracts/temp.json", size: 123 }] });

    await contracts.init();

    assert.deepEqual(loads, ["contract:temp"]);
    assert.strictEqual(contracts.getContractById("temp"), TempContract);
    assert.equal(contracts.getContractItemById("temp").moduleId, "xshell");
    assert.equal(contracts.getContractItemById("temp").url, "https://example.test/app/_assets/xshell/contracts/temp.json");
});

test("Contracts.init deeply freezes validated contract documents", async () => {
    const contract = {
        label: "executor",
        tags: ["automation", "tasks"],
        properties: {},
        events: {},
        methods: {
            execute: {
                parameters: [
                    { name: "mode", type: "string", enum: ["safe", "fast"] }
                ]
            }
        }
    };
    const contracts = new Contracts({
        config: {
            app: { basePath: "/app", baseUrl: "https://example.test/app/" },
            modules: {
                x: { assets: { path: "/_assets/x" }, files: [{ path: "/_assets/x/contracts/executor.json", size: 1 }] }
            }
        },
        loader: { async load(resource) { return resource === "schema:service" ? ServiceSchema : contract; } }
    }, {});

    await contracts.init();

    const contractItem = contracts.getContractItemById("executor");
    const loadedContract = contracts.getContractById("executor");
    const parameters = loadedContract.methods.execute.parameters;

    assert.strictEqual(contractItem.contract, loadedContract);
    assert.strictEqual(loadedContract, contract);
    assert.equal(Object.isFrozen(loadedContract), true);
    assert.equal(Object.isFrozen(loadedContract.methods), true);
    assert.equal(Object.isFrozen(loadedContract.methods.execute), true);
    assert.deepEqual(loadedContract.tags, ["automation", "tasks"]);
    assert.equal(Object.isFrozen(loadedContract.tags), true);
    assert.equal(Object.isFrozen(parameters), true);
    assert.equal(Object.isFrozen(parameters[0]), true);
    assert.equal(Object.isFrozen(parameters[0].enum), true);
    assert.throws(() => { loadedContract.label = "changed"; }, TypeError);
    assert.throws(() => { loadedContract.methods.other = {}; }, TypeError);
    assert.throws(() => { parameters.push({ name: "extra", type: "string" }); }, TypeError);
    assert.throws(() => { loadedContract.tags.push("other"); }, TypeError);
    assert.deepEqual(contracts.registry.map(item => item.id), ["executor"]);
});

test("toast emits shown and closed events with the toast ID", () => {
    const previousDocument = globalThis.document;
    const bodyChildren = [];
    const containerChildren = [];
    globalThis.document = {
        createElement() {
            return {
                className: "",
                dataset: {},
                textContent: "",
                append(element) {
                    containerChildren.push(element);
                },
                remove() {
                    const index = containerChildren.indexOf(this);
                    if (index !== -1) containerChildren.splice(index, 1);
                },
                setAttribute() {}
            };
        },
        body: {
            append(element) {
                bodyChildren.push(element);
            }
        }
    };
    try {
        const toast = new Toast({ loader: { load: async () => {} } });
        const events = [];
        toast.addEventListener("shown", event => events.push({ type: event.type, detail: event.detail, visible: containerChildren.length === 1 }));
        toast.addEventListener("closed", event => events.push({ type: event.type, detail: event.detail }));

        const id = toast.show("Saved", "success", 0);
        toast.close(id);

        assert.equal(bodyChildren.length, 1);
        assert.deepEqual(events, [
            { type: "shown", detail: { id }, visible: true },
            { type: "closed", detail: { id } }
        ]);
    } finally {
        globalThis.document = previousDocument;
    }
});

test("toast contract is structurally valid and its implementation exposes every declared method", async () => {
    await validateContract("toast.json", ToastContract);
    const toast = new Toast({ loader: { load: async () => {} } });

    for (const methodName of Object.keys(ToastContract.methods)) {
        assert.equal(typeof toast[methodName], "function", methodName);
    }
});

test("Temp contract is valid and describes provider selection and asynchronous URL resolution", async () => {
    await validateContract("temp.json", TempContract);
    const temp = new Temp({jsonValidator: new JsonValidator()}, {default: "default", providers: {}});

    assert.deepEqual(Object.keys(TempContract.methods), ["upload", "getAbsoluteUrl"]);
    assert.deepEqual(TempContract.methods.upload.parameters.map(parameter => parameter.name), ["files", "onProgress", "options"]);
    assert.equal(TempContract.methods.upload.parameters[1].required, false);
    assert.equal(TempContract.methods.upload.parameters[2].required, false);
    assert.match(TempContract.methods.upload.parameters[1].description, /name, loaded, total, percent/);
    assert.equal(TempContract.methods.upload.returns.type, "array");
    assert.match(TempContract.methods.upload.returns.description, /error: /);
    assert.equal(TempContract.methods.getAbsoluteUrl.parameters[0].type, "string");
    assert.equal(TempContract.methods.getAbsoluteUrl.returns.type, "string");

    for (const methodName of Object.keys(TempContract.methods)) {
        assert.equal(typeof temp[methodName], "function", methodName);
    }
});
