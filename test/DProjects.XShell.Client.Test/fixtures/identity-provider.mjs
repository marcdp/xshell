import {createClaimsSnapshot} from "../../../src/DProjects.XShell/Resources/DProjects.XShell/x-identity/utils/identity.js";
import {prepareRequest} from "../../../src/DProjects.XShell/Resources/DProjects.XShell/x-identity/utils/request.js";

// class
class FixtureIdentity {
    // fields
    #claims;
    #allowInsecureLocalhost;

    // ctor
    constructor(metadata, allowInsecureLocalhost, invalid) {
        // Simulate an independent claims snapshot and malformed provider results as requested by each test.
        this.realm = invalid === "realm" ? "https://wrong.test/" : metadata.realm;
        this.authenticationType = invalid === "type" ? "wrong-type" : metadata.authenticationType;
        this.#allowInsecureLocalhost = allowInsecureLocalhost;
        this.#claims = createClaimsSnapshot(metadata.claims);
        if (invalid === "array") this.#claims = [...this.#claims];
        if (invalid === "claim") this.#claims = Object.freeze([{type: "role", value: "mutable"}]);
        if (invalid === "value") this.#claims = Object.freeze([Object.freeze({type: "role", value: 7})]);
        Object.freeze(this);
    }

    // props
    get claims() { return this.#claims; }
    get prepare() { return this.authenticate; }

    // methods
    async currentIdentity() {
        return this;
    }

    async authenticate(request) {
        // Exercise an opt-in credential policy and allow an independently supplied Content-Digest.
        const prepared = prepareRequest(request, this.realm, this.#allowInsecureLocalhost, {
            credentials: "include", conflictingHeaders: ["authorization", "x-fixture-conflict"]
        });
        this.#claims = createClaimsSnapshot([{type: "role", value: "updated"}, {type: "role", value: "also-updated"}]);
        return prepared;
    }
}

// class
export default class FixtureProvider {
    // options definition
    static optionsDefinition = {
        schema: {
            type: "object",
            properties: {
                invalidCreate: {type: "string"},
                invalidRestore: {type: "string"},
                variant: {type: "string", title: "Variant", description: "Test provider variant.", enum: ["one", "two"], default: "one"},
                limit: {type: "integer", minimum: 1}
            },
            additionalProperties: false
        }
    };

    // fields
    #state;
    #allowInsecureLocalhost;

    // ctor
    constructor({services, allowInsecureLocalhost}) {
        this.#state = services.resolve("fixture");
        this.#state.constructed++;
        this.#allowInsecureLocalhost = allowInsecureLocalhost;
    }

    // methods
    async create(metadata, config) {
        this.#state.initialClaims = metadata.claims;
        return {config, identity: new FixtureIdentity(metadata, this.#allowInsecureLocalhost, config.invalidCreate)};
    }

    async restore(metadata, config) {
        this.#state.restored.push(metadata.realm);
        await this.#state.beforeRestore?.(metadata, config);
        return new FixtureIdentity(metadata, this.#allowInsecureLocalhost, config.invalidRestore);
    }

    async remove(metadata) {
        this.#state.removed.push(metadata.realm);
    }
}
