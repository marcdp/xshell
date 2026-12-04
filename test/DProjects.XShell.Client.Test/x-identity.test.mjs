import assert from "node:assert/strict";
import {createHash, createPublicKey, verify} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";

import Principal from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-identity/services/principal.js";
import {fingerprint} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-identity/utils/http-signature.js";
import {signRequest} from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/http-signature.js";
import Contracts from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/contracts.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import Resolver from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/resolver.js";
import Services from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services.js";
import {fillResolverRules, normalizeManifest} from "./helpers/manifest-composition.mjs";

const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
const modulePath = "/_assets/x-identity/0.9.0.dev";
const realm = "https://example.test/files/";
const bearer = {realm, authenticationType: "httpBearer", secret: "api"};
const fixtureProvider = {implementation: new URL("./fixtures/identity-provider.mjs", import.meta.url).href};
const identityManifest = JSON.parse(readFileSync(new URL("x-identity/manifest.jsonc", root), "utf8").replace(/^\s*\/\/.*$/gm, ""));
const builtinProviders = Object.fromEntries(Object.entries(identityManifest.xshell.services.principal.options.providers).map(([id, definition]) => [
    id, {...definition, implementation: new URL("x-identity" + definition.implementation, root).href}
]));

function fixture(options = {}) {
    // Model the Preferences structured-clone boundary and keep tokens in a separate Vault double.
    const records = new Map(), tokens = new Map([["api", "first-token"]]);
    const state = {restored: [], removed: [], constructed: 0, vaultCalls: [], events: []};
    const preferences = {
        async list(prefix) { return structuredClone([...records.values()].filter(record => record.name.startsWith(prefix))); },
        async get(name, fallback) { return records.has(name) ? structuredClone(records.get(name).value) : fallback; },
        async set(name, value) {
            const prior = records.get(name);
            records.set(name, {name, id: prior?.id ?? crypto.randomUUID(), revision: (prior?.revision ?? 0) + 1, value: structuredClone(value)});
        },
        async delete(name) { records.delete(name); }
    };
    const vault = {
        secrets: {
            async get(name) { state.vaultCalls.push("get"); return tokens.get(name); },
            async has(name) { state.vaultCalls.push("has"); return tokens.has(name); },
            async set(name, value) { state.vaultCalls.push("set"); tokens.set(name, structuredClone(value)); },
            async remove(name) { state.vaultCalls.push("delete"); tokens.delete(name); }
        }
    };
    const create = (overrides = {}) => new Principal({
        config: {app: {baseUrl: root.href}},
        jsonValidator: new JsonValidator(),
        bus: {emit(event, detail) { state.events.push({event, detail: structuredClone(detail)}); }},
        services: {resolve(name) { return {vault, fixture: state}[name]; }}, preferences
    }, {providers: {...builtinProviders, fixture: fixtureProvider}, ...options, ...overrides});
    return {create, principal: create(), records, tokens, preferences, vault, state};
}

test("the optional module contributes a singleton and both contracts through manifest composition", async () => {
    const readJSON = path => JSON.parse(readFileSync(new URL(path, root), "utf8"));
    const declared = normalizeManifest(identityManifest, {assetsPath: modulePath}, "https://example.test/app/");
    const principalDefinition = declared.xshell.services.principal;
    assert.deepEqual(Object.keys(declared.xshell.services), ["menus", "principal"]);
    assert.equal(principalDefinition.implementation, modulePath + "/services/principal.js");
    const providers = principalDefinition.options.providers;
    assert.deepEqual(Object.keys(providers).sort(), ["httpBasic", "httpBearer", "httpSignature"]);
    assert.equal(providers.httpBasic.implementation, modulePath + "/providers/identity-http-basic.js");
    assert.equal(providers.httpBearer.implementation, modulePath + "/providers/identity-http-bearer.js");
    assert.equal(providers.httpSignature.implementation, modulePath + "/providers/identity-http-signature.js");
    const implementations = await Promise.all(Object.values(builtinProviders).map(async provider => (await import(provider.implementation)).default.name));
    assert.deepEqual(implementations, ["HttpBasicProvider", "HttpBearerProvider", "HttpSignatureProvider"]);
    const files = ["identity", "principal"].map(id => ({path: `${modulePath}/contracts/${id}.json`, size: 1}));
    const config = {
        app: {baseUrl: "https://example.test/app/"},
        modules: {"x-identity": {assets: {path: modulePath}, files}},
        xshell: {services: {principal: principalDefinition}, resolver: {}}
    };
    fillResolverRules(config);
    const resolver = new Resolver({config});
    assert.equal(resolver.resolve("contract:identity").url, "https://example.test/app" + files[0].path);
    const schema = readJSON("xshell/schemas/service.schema.json");
    const common = readJSON("xshell/schemas/contract.schema.json");
    const loader = {
        async load(resource) {
            if (resource === "schema:service") return {...schema, $defs: {[common.$id]: common}};
            if (resource.startsWith("contract:")) return readJSON("x-identity/contracts/" + resource.slice(9) + ".json");
            if (resource === "esm:" + principalDefinition.implementation) return Principal;
            throw new Error("Unexpected resource " + resource);
        }
    };
    const contracts = new Contracts({config, loader}, {});
    await contracts.init();
    assert.equal(contracts.getContractItemById("identity").moduleId, "x-identity");
    const services = new Services({config, loader, contracts, resolver});
    services.register("config", config);
    services.register("preferences", fixture().preferences);
    services.register("jsonValidator", new JsonValidator());
    services.register("bus", {emit() {}});
    await services.init();
    const principal = services.resolve("principal");
    assert.strictEqual(services.resolve("principal"), principal);
    await principal.ready();
    assert.deepEqual(principal.identities, []);
});

test("management projects exact definitions without reading credentials or exposing owned references", async () => {
    const {principal, preferences, tokens, state} = fixture();
    const basicRealm = "https://basic.test/";
    await principal.addIdentity(bearer);
    await principal.addIdentity({realm: basicRealm, authenticationType: "httpBasic"}, {username: "admin", password: "private"});
    const owned = (await preferences.get("x-identity:" + basicRealm)).config.secret;
    await preferences.set("x-identity:https://invalid.test/", {});
    await preferences.set("x-identity:https://unknown.test/", {realm: "https://unknown.test/", authenticationType: "unknown", claims: [], config: {}});
    state.vaultCalls.length = 0;
    const definitions = await principal.listDefinitions();
    assert.deepEqual(definitions.map(item => item.status), ["available", "available", "invalid", "unavailable"]);
    assert.equal(await principal.getDefinition(realm + "unregistered/"), null);
    const basic = await principal.getDefinition(basicRealm);
    assert.deepEqual(basic.options, {});
    assert.equal(basic.credentialSource, "owned");
    const shared = await principal.getDefinition(realm);
    assert.deepEqual(shared.options, {secret: "api"});
    assert.equal(shared.credentialSource, "reference");
    assert.ok(shared.revision.id);
    shared.options.secret = "other";
    assert.equal((await principal.getDefinition(realm)).options.secret, "api");
    assert.doesNotMatch(JSON.stringify({definitions, basic, shared}), /private|first-token|x-identity:credentials/);
    assert.ok(state.vaultCalls.every(operation => operation === "has"));
    tokens.delete(owned);
    assert.equal((await principal.getDefinition(basicRealm)).status, "unavailable");
});

test("claims updates preserve credentials and reject stale edits and recreated realms", async () => {
    const {principal, create, preferences, state} = fixture();
    await principal.addIdentity(bearer);
    const stale = await principal.getDefinition(realm);
    state.vaultCalls.length = 0;
    const claims = [{type: "role", value: "read"}, {type: "role", value: "write"}];
    assert.deepEqual(await create().updateIdentity(realm, {revision: stale.revision, claims}), {cleanupPending: false});
    assert.equal(state.vaultCalls.length, 0);
    assert.deepEqual(await preferences.get("x-identity:" + realm), {realm, authenticationType: "httpBearer", claims, config: {secret: "api"}});
    assert.deepEqual((await principal.getDefinition(realm)).claims, claims);
    assert.deepEqual(state.events.at(-1), {event: "identity:definitions-changed", detail: {realm, action: "updated"}});
    await assert.rejects(principal.updateIdentity(realm, {revision: stale.revision, claims: []}), /changed since/);
    const current = await principal.getDefinition(realm);
    await assert.rejects(principal.updateIdentity(realm, {revision: current.revision, authenticationType: "httpBasic"}), /fixed/);
    await assert.rejects(principal.updateIdentity(realm, {revision: current.revision, options: {password: "private"}}), /provider options/);
    assert.equal(state.events.filter(item => item.detail.action === "updated").length, 1);
    await principal.removeIdentity(realm);
    await principal.addIdentity(bearer);
    await assert.rejects(principal.updateIdentity(realm, {revision: current.revision, claims: []}), /changed since/);
});

test("revision-protected removal rejects changed, removed, and recreated registrations without touching credentials", async () => {
    const {principal, create, records, tokens, state} = fixture();
    const other = create();
    const name = "x-identity:" + realm;
    const definition = {realm, authenticationType: "httpBearer"};
    await principal.addIdentity(definition, {token: "original"});
    const [{revision}] = await principal.listDefinitions();
    assert.deepEqual(revision, (await principal.getDefinition(realm)).revision);
    await other.updateIdentity(realm, {revision, claims: [{type: "role", value: "read"}]});
    const current = (await principal.listDefinitions())[0].revision;

    async function rejectsWithoutMutation(expected) {
        const before = structuredClone(records.get(name)), calls = [...state.vaultCalls], events = [...state.events];
        await assert.rejects(principal.removeIdentity(realm, {revision: expected}), {
            code: "IDENTITY_REMOVAL_CONFLICT", message: "Identity changed since it was opened. Refresh the list before removing it."
        });
        assert.deepEqual(records.get(name), before);
        assert.deepEqual(state.vaultCalls, calls);
        assert.deepEqual(state.events, events);
    }

    await rejectsWithoutMutation(revision);
    assert.equal(await other.removeIdentity(realm.slice(0, -1), {revision: current}), true);
    await rejectsWithoutMutation(current);
    await other.addIdentity(definition, {token: "replacement"});
    assert.equal(records.get(name).revision, revision.revision);
    await rejectsWithoutMutation(revision);
    assert.equal(tokens.get(records.get(name).value.config.secret), "replacement");
    assert.equal(await principal.removeIdentity(realm), true);
    assert.equal(await principal.removeIdentity(realm), false);
});

test("revision-protected removal can retry an interrupted cleanup using the marked revision", async () => {
    const {principal, create, preferences, tokens, vault, state} = fixture();
    await principal.addIdentity({realm, authenticationType: "httpBearer"}, {token: "owned"});
    const [{revision}] = await principal.listDefinitions();
    const {config} = await preferences.get("x-identity:" + realm);
    const remove = vault.secrets.remove;
    vault.secrets.remove = async () => { throw new Error("locked"); };
    await assert.rejects(principal.removeIdentity(realm, {revision}), /cleanup could not be completed/);
    const [marked] = await create().listDefinitions();
    assert.equal(marked.status, "removing");
    assert.ok(tokens.has(config.secret));
    vault.secrets.remove = remove;
    await assert.rejects(principal.removeIdentity(realm, {revision}), {code: "IDENTITY_REMOVAL_CONFLICT"});
    assert.ok(tokens.has(config.secret));
    assert.equal(await create().removeIdentity(realm, {revision: marked.revision}), true);
    assert.equal(tokens.has(config.secret), false);
    assert.deepEqual(state.events.map(({detail}) => detail.action), ["added", "removing", "removed"]);
});

test("credential updates protect owned references and keep the committed definition on write or cleanup failure", async () => {
    const {principal, preferences, tokens, vault, state} = fixture();
    const original = await principal.addIdentity({realm, authenticationType: "httpBearer"}, {token: "initial"});
    const prior = (await preferences.get("x-identity:" + realm)).config;
    const other = {realm: "https://another.test/", authenticationType: "httpBearer", options: {secret: prior.secret}};
    await assert.rejects(principal.addIdentity(other), /independently managed/);
    const definition = await principal.getDefinition(realm);
    const set = preferences.set;
    preferences.set = async () => { throw new Error("write failed"); };
    await assert.rejects(principal.updateIdentity(realm, {revision: definition.revision}, {token: "discard"}), /write failed/);
    assert.equal(tokens.size, 2);
    assert.equal((await principal.authenticate(new Request(realm))).headers.get("authorization"), "Bearer initial");
    assert.equal((await original.authenticate(new Request(realm))).headers.get("authorization"), "Bearer initial");
    assert.equal(state.events.length, 1);

    preferences.set = set;
    const remove = vault.secrets.remove;
    vault.secrets.remove = async () => { throw new Error("temporarily locked"); };
    assert.deepEqual(await principal.updateIdentity(realm, {revision: definition.revision, options: {secret: "api"}}), {cleanupPending: true});
    const pending = await principal.getDefinition(realm);
    assert.deepEqual(pending.options, {secret: "api"});
    assert.equal(pending.cleanupPending, true);
    assert.doesNotMatch(JSON.stringify(pending), /x-identity:credentials/);
    assert.equal((await principal.authenticate(new Request(realm))).headers.get("authorization"), "Bearer first-token");
    assert.equal(tokens.get(prior.secret), "initial");
    await assert.rejects(original.authenticate(new Request(realm)), /registration has changed or been removed/);
    const beforeRecovery = principal.getIdentity(realm);
    vault.secrets.remove = remove;
    await principal.ready();
    const cleaned = await principal.getDefinition(realm);
    assert.equal(cleaned.cleanupPending, false);
    assert.equal(tokens.has(prior.secret), false);
    assert.equal(tokens.get("api"), "first-token");
    await assert.rejects(beforeRecovery.authenticate(new Request(realm)), /registration has changed or been removed/);
    assert.deepEqual(state.events.at(-1), {event: "identity:definitions-changed", detail: {realm, action: "cleaned"}});
    await principal.updateIdentity(realm, {revision: cleaned.revision}, {token: "replacement"});
    await principal.removeIdentity(realm);
    assert.deepEqual([...tokens], [["api", "first-token"]]);
});

test("legacy Identity types migrate under the registry lock and owned namespaces remain narrowly scoped", async () => {
    const {principal, create, preferences, records, tokens} = fixture();
    const basicRealm = "https://basic.test/";
    const publicRealm = "https://signature.test/";
    const basicSecret = "x-identity:credentials:basic:" + crypto.randomUUID();
    const bearerSecret = "x-identity:credentials:bearer:" + crypto.randomUUID();
    const claims = [{type: "label", value: "old"}];
    tokens.set(basicSecret, {username: "Aladdin", password: ""});
    tokens.set(bearerSecret, "legacy-token");
    const values = [
        {realm: basicRealm, authenticationType: "basic", claims, config: {secret: basicSecret}},
        {realm, authenticationType: "bearer", claims, config: {secret: bearerSecret, owned: true}, removing: true},
        {realm: publicRealm, authenticationType: "publicKey", claims, config: {key: crypto.randomUUID(), fingerprint: "key-id"}}
    ];
    for (const value of values) await preferences.set("x-identity:" + value.realm, value);
    await Promise.all([principal.listDefinitions(), create().listDefinitions()]);
    for (const [i, authenticationType] of ["httpBasic", "httpBearer", "httpSignature"].entries()) {
        const key = "x-identity:" + values[i].realm;
        assert.deepEqual(await preferences.get(key), {...values[i], authenticationType});
        assert.equal(records.get(key).revision, 2);
    }
    assert.equal((await principal.authenticate(new Request(basicRealm))).headers.get("authorization"), "Basic QWxhZGRpbjo=");
    assert.equal((await principal.getDefinition(realm)).status, "removing");
    await principal.removeIdentity(realm);
    await principal.removeIdentity(basicRealm);
    assert.deepEqual([...tokens], [["api", "first-token"]]);

    await preferences.set("x-identity:" + realm, {realm, authenticationType: "bearer", claims, config: {secret: "api", owned: true}});
    await assert.rejects(principal.removeIdentity(realm), /cleanup could not be completed/);
    assert.equal(tokens.get("api"), "first-token");
});

test("failed migration reserves its realm and unrelated realms continue authenticating", async () => {
    const {principal, preferences} = fixture();
    await principal.addIdentity({...bearer, realm: "https://example.test/"});
    await preferences.set("x-identity:" + realm, {...bearer, authenticationType: "bearer", claims: [], config: {secret: "api"}});
    const set = preferences.set;
    preferences.set = async () => { throw new Error("migration failed"); };
    await assert.rejects(principal.authenticate(new Request(realm)), /unavailable/);
    assert.equal((await principal.getDefinition(realm)).status, "unavailable");
    assert.equal((await principal.authenticate(new Request("https://example.test/other"))).headers.get("authorization"), "Bearer first-token");
    preferences.set = set;
    assert.equal((await principal.authenticate(new Request(realm))).headers.get("authorization"), "Bearer first-token");
    assert.equal((await preferences.get("x-identity:" + realm)).authenticationType, "httpBearer");
});

test("Principal discovers configured schemas and defaults without constructing providers or accessing credentials", async () => {
    const defaults = {variant: "one", limit: 3};
    const {principal, state, records} = fixture({providers: {
        ...builtinProviders, fixture: {...fixtureProvider, options: defaults}
    }});
    const descriptions = await principal.listProviders();
    assert.deepEqual(descriptions.map(({id, label}) => [id, label]), [
        ["fixture", "fixture"], ["httpBasic", "HTTP Basic"], ["httpBearer", "HTTP Bearer"], ["httpSignature", "HTTP Message Signature"]
    ]);
    const [custom, basic, bearerDescription, signature] = descriptions;
    assert.equal(basic.credentialsSchema.properties.password.writeOnly, true);
    assert.equal(bearerDescription.credentialsSchema.properties.token.writeOnly, true);
    assert.match(bearerDescription.description, /API keys.*JWT access tokens.*other compatible bearer tokens/);
    assert.equal(signature.credentialsSchema, null);
    assert.deepEqual(custom.optionsSchema.properties.variant.enum, ["one", "two"]);
    assert.equal(custom.optionsSchema.properties.variant.default, "one");
    assert.deepEqual(custom.defaults, defaults);
    assert.equal(state.constructed, 0);
    assert.deepEqual(state.vaultCalls, []);
    assert.equal(records.size, 0);

    custom.defaults.variant = "changed";
    custom.optionsSchema.properties.variant.enum.push("changed");
    basic.credentialsSchema.required.length = 0;
    defaults.limit = 9;
    const rediscovered = await principal.listProviders();
    assert.deepEqual(rediscovered[1].credentialsSchema.required, ["username", "password"]);
    assert.deepEqual(rediscovered[0].defaults, {variant: "one", limit: 3});
    assert.deepEqual(rediscovered[0].optionsSchema.properties.variant.enum, ["one", "two"]);
});

test("discovery rejects malformed provider descriptions without affecting unrelated authentication", async () => {
    const cases = [
        ["", "optionsDefinition"],
        ["static optionsDefinition = {schema: []};", "optionsDefinition"],
        ["static optionsDefinition = {};", "optionsDefinition"],
        ["static optionsDefinition = {schema: {$ref: '#/$defs/missing'}};", "optionsDefinition"],
        ["static optionsDefinition = {schema: {}}; static credentialsDefinition = null;", "credentialsDefinition"],
        ["static optionsDefinition = {schema: {}}; static credentialsDefinition = {schema: {required: 7}};", "credentialsDefinition"],
        ["static optionsDefinition = {schema: {}}; static get credentialsDefinition() { throw new Error('private-detail'); }", "credentialsDefinition"]
    ];
    for (const [source, definition] of cases) {
        const implementation = "data:text/javascript," + encodeURIComponent(`export default class TestProvider { ${source} }`);
        const {principal} = fixture({providers: {...builtinProviders, invalid: {implementation}}});
        await assert.rejects(principal.listProviders(), error => error.message.includes(definition) && !error.message.includes("private-detail") && !error.cause);
        await principal.addIdentity(bearer);
        assert.equal((await principal.authenticate(new Request(realm))).headers.get("authorization"), "Bearer first-token");
    }
});

test("structured creation validates and merges options separately from credentials", async () => {
    const {principal, preferences} = fixture({providers: {
        ...builtinProviders, fixture: {...fixtureProvider, options: {variant: "one", limit: 3}}
    }});
    await principal.addIdentity({realm, authenticationType: "fixture", options: {variant: "two"}});
    assert.deepEqual((await preferences.get("x-identity:" + realm)).config, {variant: "two", limit: 3});
    const next = {realm: "https://next.test/", authenticationType: "fixture"};
    await assert.rejects(principal.addIdentity({...next, options: {variant: "bad"}}), /provider options/);
    await assert.rejects(principal.addIdentity({...next, options: {}, limit: 7}), /mixes structured and flat/);
    await assert.rejects(principal.addIdentity({...next, options: []}), /options must be an object/);
    await assert.rejects(principal.addIdentity({...next, authenticationType: "httpSignature"}, {token: "do-not-export"}), /does not accept/);
    await assert.rejects(principal.addIdentity({...next, authenticationType: "httpBasic", options: {username: "misplaced"}}, {
        username: "user", password: "pass"
    }), /provider options/);
    await assert.rejects(principal.addIdentity({...next, authenticationType: "httpBasic"}, {username: "sensitive-value"}), error =>
        /provider credentials/.test(error.message) && !error.message.includes("sensitive-value") && !error.cause);
});

test("bearer credentials support shared references and direct provisioning with exact ownership", async () => {
    const {principal, create, tokens, preferences} = fixture();
    const direct = {realm, authenticationType: "httpBearer"};
    for (const [definition, credentials] of [[direct, undefined], [bearer, {token: "conflicting"}]]) {
        await assert.rejects(principal.addIdentity(definition, credentials), /exactly one credential source/);
    }
    await assert.rejects(principal.addIdentity(direct, {token: "invalid-token\n"}), /missing or invalid/);
    const identity = await principal.addIdentity({...direct, options: {}}, {token: "owned-token"});
    const {config} = await preferences.get("x-identity:" + realm);
    assert.match(config.secret, /^x-identity:credentials:httpBearer:/);
    assert.equal(config.owned, true);
    assert.equal(tokens.get(config.secret), "owned-token");
    assert.doesNotMatch(JSON.stringify({config, identity}), /owned-token/);
    const reloaded = create();
    assert.equal((await reloaded.authenticate(new Request(realm))).headers.get("authorization"), "Bearer owned-token");
    tokens.set(config.secret, "rotated-token");
    assert.equal((await reloaded.authenticate(new Request(realm))).headers.get("authorization"), "Bearer rotated-token");
    assert.equal(await reloaded.removeIdentity(realm), true);
    assert.equal(tokens.has(config.secret), false);

    await principal.addIdentity({...direct, options: {secret: "api"}});
    assert.equal((await create().authenticate(new Request(realm))).headers.get("authorization"), "Bearer first-token");
    await reloaded.removeIdentity(realm);
    assert.equal(tokens.get("api"), "first-token");
});

test("Basic prepares a scoped Request with NFC UTF-8 credentials and preserves Fetch options", async () => {
    const {principal, tokens, create, preferences, state} = fixture();
    const definition = {realm, authenticationType: "httpBasic", options: {}};
    const identity = await principal.addIdentity(definition, {username: "Aladdin", password: "open sesame"});
    const {config} = await preferences.get("x-identity:" + realm);
    assert.match(config.secret, /^x-identity:credentials:httpBasic:/);
    assert.deepEqual(Object.keys(config), ["secret"]);
    assert.deepEqual(identity.claims, []);
    assert.doesNotMatch(JSON.stringify({config, identity}), /Aladdin|open sesame|QWxhZGR/);
    const reloaded = create();
    state.vaultCalls.length = 0;
    await reloaded.ready();
    assert.deepEqual(state.vaultCalls, ["has"]);
    assert.equal((await reloaded.authenticate(new Request(realm))).headers.get("authorization"), "Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==");
    for (const [username, password, expected] of [["Cafe\u0301", " :雪 ", "Café: :雪 "], [" spaced ", "", " spaced :"]]) {
        tokens.set(config.secret, {username, password});
        const response = await identity.authenticate(new Request(realm));
        assert.equal(Buffer.from(response.headers.get("authorization").slice(6), "base64").toString("utf8"), expected);
    }

    const controller = new AbortController();
    const request = new Request(realm, {method: "POST", body: "payload", signal: controller.signal, credentials: "include",
        redirect: "follow", cache: "no-store", referrerPolicy: "no-referrer", headers: {"Content-Digest": "sha-256=:AAAA:"}});
    const prepared = await identity.authenticate(request);
    assert.equal(prepared.redirect, "error");
    assert.equal(prepared.credentials, "omit");
    assert.equal(prepared.headers.get("Content-Digest"), "sha-256=:AAAA:");
    for (const option of ["method", "cache", "referrerPolicy", "mode", "url"]) assert.equal(prepared[option], request[option]);
    assert.equal(await prepared.text(), "payload");
    controller.abort();
    assert.equal(prepared.signal.aborted, true);
    await assert.rejects(identity.authenticate(new Request("https://example.test/files-other")), /outside/);
    await assert.rejects(identity.authenticate(new Request("http://example.test/files")), /require HTTPS/);
    await assert.rejects(identity.authenticate(new Request(realm, {mode: "no-cors"})), /no-cors/);
    await assert.rejects(identity.authenticate(new Request(realm, {headers: {"Signature-Input": "existing"}})), /already has/);
    tokens.delete(config.secret);
    await assert.rejects(create().authenticate(new Request(realm)), /unavailable/);
    assert.equal(await reloaded.removeIdentity(realm), true);
});

test("credential validation and failed registration never publish or delete shared credentials", async () => {
    const {principal, preferences, vault, tokens} = fixture();
    const basic = {realm, authenticationType: "httpBasic"};
    for (const credentials of [{username: "x:secret", password: "hidden"}, {username: "x\r", password: "hidden"},
        {username: "x", password: "hidden\x7f"}, {username: "x", password: "hidden\ud800"}, {username: "x", password: null}]) {
        await assert.rejects(principal.addIdentity(basic, credentials), error => /credentials|username and password/.test(error.message) &&
            !error.message.includes("hidden") && !error.cause);
    }
    preferences.set = async () => { throw new Error("write failed"); };
    for (const [definition, credentials] of [[basic, {username: "user", password: ""}], [bearer, undefined],
        [{realm, authenticationType: "httpBearer"}, {token: "direct-token"}]]) {
        await assert.rejects(principal.addIdentity(definition, credentials), /write failed/);
        assert.deepEqual([...tokens], [["api", "first-token"]]);
    }
    const set = vault.secrets.set;
    vault.secrets.set = async (...args) => { await set(...args); throw new Error("storage detail"); };
    await assert.rejects(principal.addIdentity(basic, {username: "user", password: ""}), /credential could not be stored/);
    assert.deepEqual([...tokens], [["api", "first-token"]]);
    assert.deepEqual(principal.identities, []);
});

test("Principal awaits registry selection and rejects authentication invalidated by a concurrent removal", async () => {
    const {create, principal, preferences} = fixture();
    await principal.addIdentity(bearer);
    const reloaded = create();
    assert.throws(() => reloaded.identities, /await principal.ready/i);
    assert.throws(() => reloaded.getIdentity(realm), /await principal.ready/i);
    const listed = Promise.withResolvers(), resume = Promise.withResolvers(), removed = Promise.withResolvers();
    const list = preferences.list;
    preferences.list = async prefix => {
        if (prefix === "x-identity:" + realm) await removed.promise;
        else {
            listed.resolve();
            await resume.promise;
        }
        return list(prefix);
    };
    const authenticating = assert.rejects(reloaded.authenticate(new Request(realm), {required: true}), /registration has changed or been removed/);
    await listed.promise;
    let finished = false;
    const removing = reloaded.removeIdentity(realm).then(result => {
        finished = true;
        removed.resolve();
        return result;
    }, error => {
        removed.reject(error);
        throw error;
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(finished, false);
    resume.resolve();
    await authenticating;
    assert.equal(await removing, true);
    assert.deepEqual(reloaded.identities, []);
});

test("all exposed Identity handles reject shared credential changes, removal, and recreation across Principals", async () => {
    const {create, principal, tokens} = fixture();
    const added = await principal.addIdentity(bearer);
    const crossTab = create();
    await crossTab.ready();
    const obsolete = [added, principal.getIdentity(realm), principal.identities[0], crossTab.getIdentity(realm), crossTab.identities[0]];
    for (const handle of obsolete) {
        assert.ok(Object.isFrozen(handle));
        assert.equal((await handle.authenticate(new Request(realm))).headers.get("authorization"), "Bearer first-token");
    }
    tokens.set("api-b", "second-token");
    const {revision} = await crossTab.getDefinition(realm);
    await crossTab.updateIdentity(realm, {revision, options: {secret: "api-b"}});
    for (const handle of obsolete) await assert.rejects(handle.authenticate(new Request(realm)), /registration has changed or been removed/);
    assert.equal(tokens.get("api"), "first-token");
    await principal.ready();
    const current = principal.getIdentity(realm);
    assert.equal((await current.authenticate(new Request(realm))).headers.get("authorization"), "Bearer second-token");

    await crossTab.removeIdentity(realm);
    assert.equal(tokens.get("api-b"), "second-token");
    await assert.rejects(current.authenticate(new Request(realm)), /registration has changed or been removed/);
    const recreated = await crossTab.addIdentity(bearer);
    await assert.rejects(current.authenticate(new Request(realm)), /registration has changed or been removed/);
    assert.equal((await recreated.authenticate(new Request(realm))).headers.get("authorization"), "Bearer first-token");
    await crossTab.updateIdentity(realm, {revision: (await crossTab.getDefinition(realm)).revision, claims: [{type: "role", value: "read"}]});
    await assert.rejects(recreated.authenticate(new Request(realm)), /registration has changed or been removed/);
    assert.deepEqual(crossTab.getIdentity(realm).claims, [{type: "role", value: "read"}]);
});

test("concurrent credential preparation discards obsolete Requests through both authentication paths", async () => {
    for (const throughPrincipal of [false, true]) {
        const {principal, create, vault, tokens} = fixture();
        const other = create();
        const handle = await principal.addIdentity(bearer);
        tokens.set("sibling", "other-token");
        tokens.set("api-b", "second-token");
        const sibling = await principal.addIdentity({...bearer, realm: "https://other.example.test/", secret: "sibling"});
        const started = Promise.withResolvers(), resume = Promise.withResolvers();
        const get = vault.secrets.get;
        vault.secrets.get = async name => {
            const value = await get(name);
            if (name === "api") {
                started.resolve();
                await resume.promise;
            }
            return value;
        };
        const request = new Request(realm);
        const pending = assert.rejects(throughPrincipal ? principal.authenticate(request) : handle.authenticate(request),
            /registration has changed or been removed/);
        await started.promise;
        try {
            assert.equal((await sibling.authenticate(new Request(sibling.realm))).headers.get("authorization"), "Bearer other-token");
            if (throughPrincipal) await other.removeIdentity(realm);
            else await other.updateIdentity(realm, {revision: (await other.getDefinition(realm)).revision, options: {secret: "api-b"}});
        } finally { resume.resolve(); }
        await pending;
    }
});

test("a failed post-commit read keeps the registration but cannot return an unbound Identity", async () => {
    const {principal, preferences, tokens, state} = fixture();
    const list = preferences.list;
    preferences.list = async prefix => {
        if (prefix === "x-identity:" + realm) throw new Error("unreadable");
        return list(prefix);
    };
    await assert.rejects(principal.addIdentity(bearer), /was saved, but its registration could not be read/);
    assert.equal(state.events.at(-1).detail.action, "added");
    assert.equal(tokens.get("api"), "first-token");
    preferences.list = list;
    await principal.ready();
    assert.equal((await principal.getIdentity(realm).authenticate(new Request(realm))).headers.get("authorization"), "Bearer first-token");
});

test("Principal normalizes realms, isolates origins and selects the longest complete path match", async () => {
    const {create, principal, records} = fixture();
    const claim = {type: "role", value: "read"};
    const top = await principal.addIdentity({...bearer, realm: "https://EXAMPLE.test:443/"});
    const nested = await principal.addIdentity({...bearer, realm: "HTTPS://example.test:443/files", claims: [claim, {type: "role", value: "write"}]});
    claim.value = "changed";
    assert.equal(nested.realm, realm);
    assert.deepEqual(nested.claims, [{type: "role", value: "read"}, {type: "role", value: "write"}]);
    assert.throws(() => { nested.claims[0].value = "changed"; }, TypeError);
    assert.throws(() => principal.identities.pop(), TypeError);
    await assert.rejects(principal.addIdentity(bearer), /already exists/);
    for (const claims of [null, {}, [{type: "role", value: 3}], [,]]) {
        await assert.rejects(principal.addIdentity({...bearer, realm: "https://example.test/other", claims}), /claims/);
    }

    for (const url of [realm, "https://example.test/files", "https://example.test/files/name?q=/other"]) {
        assert.equal(principal.getIdentity(url).realm, nested.realm);
    }
    for (const url of ["https://example.test/files-other", "https://example.test/Files/name"]) {
        assert.equal(principal.getIdentity(url).realm, top.realm);
        await assert.rejects(nested.authenticate(new Request(url)), /outside/);
    }
    for (const url of ["https://example.test:8443/files", "https://example.test.evil.test/files"]) {
        const request = new Request(url);
        assert.equal(principal.getIdentity(url), null);
        assert.strictEqual(await principal.authenticate(request), request);
        await assert.rejects(principal.authenticate(request, {required: true}), /No Identity/);
    }
    for (const path of ["files%2fother", "files/%5Cother", "files/%252e%252e", "files//other", "files/%00", "files/%", "files/part;v=1", "files#"]) {
        await assert.rejects(principal.authenticate(new Request("https://example.test/" + path)), /ambiguous|unsupported|fragments/);
    }
    for (const invalid of ["https://example.test/files?", "https://example.test/#", "https://u:p@example.test/", "/files", "https:/example.test/files"]) {
        await assert.rejects(principal.addIdentity({...bearer, realm: invalid}), TypeError);
    }
    await assert.rejects(principal.authenticate(new Request("http://example.test/files")), /require HTTPS/);
    const reloaded = create();
    await reloaded.ready();
    assert.deepEqual(reloaded.getIdentity(realm).claims, nested.claims);
    assert.equal(records.size, 2);
    assert.equal(await reloaded.removeIdentity("https://example.test/files/new"), false);
    assert.equal(await reloaded.removeIdentity("https://EXAMPLE.test:443/files"), true);
    assert.equal(reloaded.getIdentity(realm).realm, top.realm);
});

test("loopback HTTP requires explicit opt-in", async () => {
    const {principal} = fixture({allowInsecureLocalhost: true});
    await principal.addIdentity({...bearer, realm: "http://127.0.0.1:8080/"});
    assert.equal((await principal.authenticate(new Request("http://127.0.0.1:8080/"))).headers.get("Authorization"), "Bearer first-token");
    for (const url of ["http://localhost.evil.test/", "http://192.168.1.1/"]) {
        await assert.rejects(principal.authenticate(new Request(url)), /require HTTPS/);
    }
});

test("bearer credentials use the current vault value and preserve applicable Request options", async () => {
    const {create, principal, tokens, vault, records} = fixture();
    const identity = await principal.addIdentity(bearer);
    assert.deepEqual(Object.keys(identity).sort(), ["authenticate", "authenticationType", "claims", "realm"]);
    assert.doesNotMatch(JSON.stringify([...records.values()]), /first-token/);
    const controller = new AbortController();
    const request = new Request(realm, {method: "PUT", body: "payload", signal: controller.signal, credentials: "include",
        redirect: "follow", cache: "no-store", keepalive: true, integrity: "sha256-AAAA", referrerPolicy: "no-referrer", headers: {"x-operation": "write"}});
    const prepared = await principal.authenticate(request);
    assert.equal(prepared.headers.get("authorization"), "Bearer first-token");
    assert.equal(prepared.headers.get("x-operation"), "write");
    assert.equal(prepared.redirect, "error");
    assert.equal(prepared.credentials, "omit");
    for (const option of ["method", "cache", "keepalive", "integrity", "referrerPolicy", "mode", "url"]) assert.equal(prepared[option], request[option]);
    assert.equal(await prepared.text(), "payload");
    controller.abort();
    assert.equal(prepared.signal.aborted, true);
    tokens.set("api", "rotated+/==");
    assert.equal((await identity.authenticate(new Request(realm))).headers.get("authorization"), "Bearer rotated+/==");
    for (const value of [undefined, "", " ", 9, "in valid", "value\n"]) {
        tokens.set("api", value);
        await assert.rejects(identity.authenticate(new Request(realm)), /missing or invalid/);
        await assert.rejects(principal.addIdentity({...bearer, realm: "https://other.test/"}), /missing or invalid/);
    }
    vault.secrets.get = async () => { throw new Error("Vault locked"); };
    await assert.rejects(principal.authenticate(new Request(realm)), /Vault locked/);
    tokens.delete("api");
    const reloaded = create();
    await reloaded.ready();
    await assert.rejects(reloaded.getIdentity(realm).authenticate(new Request(realm)), /unavailable/);
    tokens.set("api", "shared");
    await reloaded.ready();
    assert.equal(reloaded.getIdentity(realm).realm, realm);
    assert.equal(await principal.removeIdentity(realm), true);
    assert.equal(tokens.get("api"), "shared");
});

test("direct provider and Principal reject conflicting headers and unsafe requests", async () => {
    const {principal} = fixture();
    const identity = await principal.addIdentity(bearer);
    for (const name of ["authorization", "proxy-authorization", "cookie", "signature", "signature-input", "content-digest", "digest"]) {
        await assert.rejects(identity.authenticate(new Request(realm, {headers: {[name]: "value"}})), /already has/);
    }
    await assert.rejects(identity.authenticate(new Request(realm, {mode: "no-cors"})), /no-cors/);
    await assert.rejects(identity.authenticate(new Request("https://example.test:8443/files")), /outside/);
    await assert.rejects(principal.authenticate(new Request(realm + "#fragment")), /fragments/);
    const used = new Request(realm, {method: "POST", body: "already read"});
    await used.text();
    await assert.rejects(identity.authenticate(used), /consumed/);
});

test("concurrent Principal instances reject duplicates and storage failures do not publish partial registrations", async () => {
    const {principal, create, preferences, records} = fixture();
    const other = create();
    const set = preferences.set;
    preferences.set = async () => { throw new Error("write failed"); };
    await assert.rejects(principal.addIdentity(bearer), /write failed/);
    assert.deepEqual(principal.identities, []);
    assert.equal(records.size, 0);
    preferences.set = set;
    const results = await Promise.allSettled([principal.addIdentity(bearer), other.addIdentity({...bearer, realm: realm.slice(0, -1)})]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    assert.match(results.find(result => result.status === "rejected").reason.message, /already exists/);
    await assert.rejects(principal.addIdentity({...bearer, realm: "https://other.test/", authenticationType: "unknown"}), /no configured provider/);
});

test("missing credentials reserve the closest realm while independent identities authenticate and recover", async () => {
    const {create, principal, tokens} = fixture();
    tokens.set("nested", "nested-token");
    const broad = "https://example.test/";
    const unrelated = "https://database.example.test/";
    await principal.addIdentity({...bearer, realm: broad});
    await principal.addIdentity({...bearer, realm: unrelated});
    await principal.addIdentity({...bearer, secret: "nested", claims: [{type: "label", value: "Files"}]});
    tokens.delete("nested");

    const reloaded = create();
    await reloaded.ready();
    const unavailable = reloaded.getIdentity(realm);
    assert.ok(Object.isFrozen(unavailable));
    assert.deepEqual(unavailable.claims, [{type: "label", value: "Files"}]);
    assert.equal(unavailable.authenticationType, "httpBearer");
    assert.equal(reloaded.identities.length, 3);
    assert.strictEqual(reloaded.getIdentity(realm + "one"), unavailable);
    assert.equal(reloaded.getIdentity("https://unmatched.test/"), null);
    for (const url of [unrelated, broad + "other"]) {
        assert.equal((await reloaded.authenticate(new Request(url))).headers.get("authorization"), "Bearer first-token");
    }
    for (const required of [false, true]) {
        await assert.rejects(reloaded.authenticate(new Request(realm + "one"), {required}), /unavailable/);
    }
    await assert.rejects(reloaded.addIdentity({...bearer, realm: realm.slice(0, -1)}), /already exists/);
    tokens.set("nested", "replacement");
    assert.equal((await unavailable.authenticate(new Request(realm))).headers.get("authorization"), "Bearer replacement");
    tokens.delete("nested");
    assert.equal(await create().removeIdentity(realm), true);
    await assert.rejects(unavailable.authenticate(new Request(realm)), /registration has changed or been removed/);
    assert.equal((await reloaded.authenticate(new Request(realm))).headers.get("authorization"), "Bearer first-token");
});

test("authentication restores only the selected realm and isolates unavailable provider implementations", async () => {
    const {create, principal, preferences, state} = fixture();
    const other = "https://other.example.test/";
    const missing = realm + "nested/";
    const unconfigured = "https://unknown.example.test/";
    await principal.addIdentity(bearer);
    await principal.addIdentity({realm: other, authenticationType: "fixture"});
    await preferences.set("x-identity:" + missing, {realm: missing, authenticationType: "missing", claims: [], config: {reference: "private-name"}});
    await preferences.set("x-identity:" + unconfigured, {realm: unconfigured, authenticationType: "unknown", claims: [], config: {}});
    const reloaded = create({providers: {
        httpBearer: builtinProviders.httpBearer,
        fixture: fixtureProvider,
        missing: {implementation: new URL("./fixtures/invalid-identity-provider.mjs", import.meta.url).href}
    }});
    assert.equal((await reloaded.authenticate(new Request(realm))).headers.get("authorization"), "Bearer first-token");
    assert.deepEqual(state.restored, []);
    assert.equal(reloaded.getIdentity(other).realm, other);

    const started = Promise.withResolvers(), resume = Promise.withResolvers();
    state.beforeRestore = async () => {
        started.resolve();
        await resume.promise;
        throw new Error("sensitive provider diagnostic");
    };
    const failing = assert.rejects(reloaded.authenticate(new Request(other)), error => /unavailable/.test(error.message) && !error.cause &&
        !error.message.includes("sensitive"));
    await started.promise;
    try {
        // A provider waiting on its own credential does not hold the registry lock.
        assert.equal((await reloaded.authenticate(new Request(realm))).headers.get("authorization"), "Bearer first-token");
    } finally { resume.resolve(); }
    await failing;
    assert.deepEqual(state.restored, [other]);
    state.beforeRestore = undefined;
    await reloaded.ready();
    assert.equal(reloaded.identities.length, 4);
    assert.equal((await reloaded.authenticate(new Request(other))).credentials, "include");
    for (const url of [missing, unconfigured]) {
        await assert.rejects(reloaded.authenticate(new Request(url)), /unavailable/);
        assert.doesNotMatch(JSON.stringify(reloaded.getIdentity(url)), /private-name/);
    }
    await assert.rejects(reloaded.removeIdentity(missing), /cleanup could not be completed/);
    const marked = await preferences.get("x-identity:" + missing);
    assert.equal(marked.removing, true);
    assert.deepEqual(marked.config, {reference: "private-name"});
    await reloaded.ready();
    await assert.rejects(reloaded.authenticate(new Request(missing)), /unavailable/);
    assert.equal((await reloaded.authenticate(new Request(realm))).headers.get("authorization"), "Bearer first-token");
    const withProvider = create({providers: {unknown: fixtureProvider}});
    assert.equal((await withProvider.authenticate(new Request(unconfigured))).credentials, "include");
    await create({providers: {missing: fixtureProvider}}).ready();
    assert.equal(await preferences.get("x-identity:" + missing), undefined);
    assert.ok(state.removed.includes(missing));
});

test("malformed registrations reserve known boundaries and an unreadable registry fails closed", async () => {
    const {create, principal, preferences} = fixture();
    await principal.addIdentity({...bearer, realm: "https://example.test/"});
    const unseen = "https://unrelated.test/";
    for (const malformed of [null, {realm, authenticationType: "httpBearer", claims: [{type: 4}], config: {secret: "api"}}]) {
        await preferences.set("x-identity:" + realm, malformed);
        const reloaded = create();
        await reloaded.ready();
        assert.equal(reloaded.identities.length, 1);
        assert.throws(() => reloaded.getIdentity(realm), /unavailable/);
        await assert.rejects(reloaded.authenticate(new Request(realm)), /unavailable/);
        const unmatched = new Request(unseen);
        assert.strictEqual(await reloaded.authenticate(unmatched), unmatched);
        await assert.rejects(reloaded.addIdentity(bearer), /already exists/);
    }
    await preferences.set("x-identity:" + realm, {realm, authenticationType: "httpBearer", claims: [], config: null});
    const reloaded = create();
    await reloaded.ready();
    assert.equal(reloaded.getIdentity(realm).realm, realm);
    await assert.rejects(reloaded.authenticate(new Request(realm)), /unavailable/);
    await preferences.set("x-identity:" + realm, {realm: unseen, authenticationType: "httpBearer", claims: [], config: {}});
    await assert.rejects(reloaded.authenticate(new Request(unseen)), /ambiguous realm boundary/);
    assert.throws(() => reloaded.identities, /unavailable/);
    await preferences.delete("x-identity:" + realm);
    await preferences.set("x-identity:bad-key", {});
    await assert.rejects(reloaded.ready(), /ambiguous realm boundary/);
    await preferences.delete("x-identity:bad-key");
    await reloaded.ready();
    preferences.list = async () => { throw new Error("storage detail"); };
    await assert.rejects(reloaded.authenticate(new Request(unseen)), /registry could not be read/);
    assert.throws(() => reloaded.getIdentity(realm), /unavailable/);
});

test("a provider can replace its immutable claims snapshot independently of persisted initial claims", async () => {
    const {create, principal, preferences, state} = fixture();
    const initialClaims = [{type: "role", value: "initial"}];
    const identity = await principal.addIdentity({realm, authenticationType: "fixture", claims: initialClaims});
    const prior = identity.claims;
    assert.strictEqual(await identity.currentIdentity(), identity);
    assert.strictEqual(identity.prepare, identity.authenticate);
    assert.notStrictEqual(prior, state.initialClaims);
    assert.deepEqual(prior, initialClaims);
    assert.throws(() => { identity.claims = []; }, TypeError);
    assert.throws(() => { prior[0].value = "changed"; }, TypeError);
    assert.throws(() => { prior.push({type: "role", value: "changed"}); }, TypeError);
    await principal.authenticate(new Request(realm));
    assert.strictEqual(principal.getIdentity(realm), identity);
    assert.deepEqual(identity.claims.map(claim => claim.value), ["updated", "also-updated"]);
    assert.deepEqual(prior, initialClaims);
    assert.deepEqual((await preferences.get("x-identity:" + realm)).claims, initialClaims);
    const reloaded = create();
    await reloaded.ready();
    assert.deepEqual(reloaded.getIdentity(realm).claims, initialClaims);
    await reloaded.updateIdentity(realm, {revision: (await reloaded.getDefinition(realm)).revision, claims: []});
    await assert.rejects(identity.prepare(new Request(realm)), /registration has changed or been removed/);
});

test("Principal rejects invalid claims and mismatched common metadata during provider creation and restoration", async () => {
    const {create, principal, preferences, state} = fixture();
    for (const invalid of ["array", "claim", "value", "realm", "type"]) {
        await assert.rejects(principal.addIdentity({realm, authenticationType: "fixture", invalidCreate: invalid}), /invalid Identity/);
        assert.equal(await preferences.get("x-identity:" + realm), undefined);
        assert.equal(state.removed.at(-1), realm);
        await preferences.set("x-identity:" + realm, {realm, authenticationType: "fixture", claims: [], config: {invalidRestore: invalid}});
        const reloaded = create();
        await reloaded.ready();
        assert.deepEqual(reloaded.getIdentity(realm).claims, []);
        await assert.rejects(reloaded.authenticate(new Request(realm)), /unavailable/);
        assert.equal(await reloaded.removeIdentity(realm), true);
    }
});

test("providers can choose credentials and header rules while retaining common Fetch and realm checks", async () => {
    const {principal} = fixture();
    const identity = await principal.addIdentity({realm, authenticationType: "fixture"});
    const headers = {"Content-Digest": "sha-256=:AAAA:"};
    const controller = new AbortController();
    const original = new Request(realm, {method: "POST", body: "payload", headers, redirect: "follow", cache: "no-store",
        credentials: "omit", referrerPolicy: "no-referrer", signal: controller.signal, keepalive: true});
    const prepared = await identity.authenticate(original);
    assert.equal(prepared.credentials, "include");
    assert.equal(prepared.redirect, "error");
    assert.equal(prepared.headers.get("content-digest"), headers["Content-Digest"]);
    for (const option of ["method", "cache", "keepalive", "referrerPolicy", "mode", "url"]) assert.equal(prepared[option], original[option]);
    assert.equal(await prepared.text(), "payload");
    controller.abort();
    assert.equal(prepared.signal.aborted, true);
    await assert.rejects(identity.authenticate(new Request(realm, {signal: controller.signal})), {name: "AbortError"});
    await assert.rejects(identity.authenticate(new Request("https://example.test/files-other")), /outside/);
    await assert.rejects(identity.authenticate(new Request("http://example.test/files")), /require HTTPS/);
    await assert.rejects(identity.authenticate(new Request(realm + "a%2fb")), /ambiguous/);
    await assert.rejects(identity.authenticate(new Request(realm, {mode: "no-cors"})), /no-cors/);
    await assert.rejects(identity.authenticate(new Request(realm, {headers: {"x-fixture-conflict": "value"}})), /already has/);
    const used = new Request(realm, {method: "POST", body: "used"});
    await used.text();
    await assert.rejects(identity.authenticate(used), /consumed/);
    const locked = new Request(realm, {method: "POST", body: "locked"});
    const reader = locked.body.getReader();
    try { await assert.rejects(identity.authenticate(locked), /locked/); }
    finally { reader.releaseLock(); }
});

const rfcJwk = {
    kty: "EC", x: "qIVYZVLCrPZHGHjP17CTW0_-D9Lfw0EkjqF7xB4FivA", y: "Mc4nN9LTDOBhfoUeg8Ye9WedFRhnZXZJA12Qp0zZ6F0",
    crv: "P-256", kid: "test-key-ecc-p256"
};
const digestField = bytes => "sha-256=:" + createHash("sha256").update(bytes).digest("base64") + ":";
const secured = (url, init) => new Request(url, {...init, credentials: "omit", redirect: "error"});

test("RFC 7638 thumbprint of the RFC 9421 Appendix B.1.3 public key", async () => {
    const key = await crypto.subtle.importKey("jwk", rfcJwk, {name: "ECDSA", namedCurve: "P-256"}, true, ["verify"]);
    assert.equal(await fingerprint(key), "ydQXMtvbsOsZyFir-Y7A8t7fKEM1gbKPvyFkdpu4fvI");
});

test("XShell profile serializes the RFC 9421 signature base and OpenSSL verifies the signature", async () => {
    const {publicKey, privateKey} = await crypto.subtle.generateKey({name: "ECDSA", namedCurve: "P-256"}, false, ["sign", "verify"]);
    const keyId = await fingerprint(publicKey);
    const verifyingKey = createPublicKey({key: await crypto.subtle.exportKey("jwk", publicKey), format: "jwk"});
    const url = "https://www.example.com/path?param=value&foo=bar&baz=bat%2Dman&foo=again";
    const body = '{"hello": "world"}';
    const request = () => secured(url, {method: "POST", body, headers: [
        ["X-Operation", "  store  "], ["Range", "bytes=0-9"], ["Cache-Control", "max-age=60"], ["Cache-Control", "must-revalidate"],
        ["Content-Type", "application/json"], ["Content-Encoding", "identity"], ["If-Match", '"version"']
    ]});
    const before = Math.floor(Date.now() / 1000);
    const signed = await signRequest(request(), privateKey, keyId);
    const later = await signRequest(request(), privateKey, keyId);
    const after = Math.floor(Date.now() / 1000);
    const input = signed.headers.get("signature-input");
    const [, created, expires, nonce] = /;created=(\d+);expires=(\d+);nonce="([\w-]{22})"/.exec(input);
    assert.ok(+created >= before && +created <= after);
    assert.equal(+expires, +created + 60);
    assert.equal(Buffer.from(nonce, "base64url").length, 16);
    assert.doesNotMatch(later.headers.get("signature-input"), new RegExp(nonce));
    assert.notEqual(signed.headers.get("signature"), later.headers.get("signature"));

    // Use fixed RFC-derived field lines and an independent OpenSSL verifier, without reusing the signer to build the base.
    const covered = '("@method" "@target-uri" "content-digest" "content-type" "cache-control" "content-encoding" "if-match" "range" "x-operation")';
    const parameters = `${covered};created=${created};expires=${expires};nonce="${nonce}";alg="ecdsa-p256-sha256";keyid="${keyId}";tag="xshell-v1"`;
    assert.equal(input, "xshell=" + parameters);
    const digest = digestField(body);
    const base = [
        '"@method": POST', '"@target-uri": ' + url, '"content-digest": ' + digest, '"content-type": application/json',
        '"cache-control": max-age=60, must-revalidate', '"content-encoding": identity', '"if-match": "version"', '"range": bytes=0-9',
        '"x-operation": store', '"@signature-params": ' + parameters
    ].join("\n");
    const signature = Buffer.from(/^xshell=:([A-Za-z0-9+/=]+):$/.exec(signed.headers.get("signature"))[1], "base64");
    assert.equal(signature.length, 64);
    const verifyBase = value => verify("sha256", Buffer.from(value), {key: verifyingKey, dsaEncoding: "ieee-p1363"}, signature);
    assert.ok(verifyBase(base));
    for (const [original, tampered] of [["POST", "PUT"], [url, url.replace("%2D", "-")], [url, url.replace("&foo=bar", "")],
        ["x-operation\": store", "x-operation\": delete"], [digest, digestField("altered")]]) {
        assert.equal(verifyBase(base.replace(original, tampered)), false);
    }
});

test("Content-Digest covers empty, text, binary, JSON, and the original multipart bytes", async () => {
    const {privateKey} = await crypto.subtle.generateKey({name: "ECDSA", namedCurve: "P-256"}, false, ["sign", "verify"]);
    const form = new FormData();
    form.append("name", "café");
    form.append("file", new Blob([Uint8Array.of(0, 1, 255)]), "test.bin");
    for (const body of [undefined, "café", Uint8Array.of(0, 16, 255), JSON.stringify({value: 5}), form]) {
        const request = secured(realm, body === undefined ? {} : {method: "POST", body});
        const original = Buffer.from(await request.clone().arrayBuffer());
        const signed = await signRequest(request, privateKey, "test-key");
        assert.equal(signed.headers.get("content-type"), request.headers.get("content-type"));
        assert.equal(signed.headers.get("content-digest"), digestField(original));
        assert.deepEqual(Buffer.from(await signed.arrayBuffer()), original);
        if (body !== undefined) assert.equal(request.bodyUsed, true);
    }
});

test("signing checks the stream bound before copying and rejects unreadable or unsupported content", async () => {
    const {privateKey} = await crypto.subtle.generateKey({name: "ECDSA", namedCurve: "P-256"}, false, ["sign", "verify"]);
    const sign = request => signRequest(request, privateKey, "test-key");
    const limit = 8 * 1024 * 1024;
    const exact = await sign(secured(realm, {method: "POST", body: new Uint8Array(limit)}));
    assert.equal((await exact.arrayBuffer()).byteLength, limit);
    let cancelled = false, chunks = 0;
    const oversized = new ReadableStream({
        pull(controller) { controller.enqueue(new Uint8Array(++chunks === 1 ? limit : 1)); },
        cancel() { cancelled = true; }
    }, {highWaterMark: 0});
    await assert.rejects(sign(secured(realm, {method: "POST", body: oversized, duplex: "half"})), /8 MiB/);
    assert.equal(chunks, 2);
    assert.ok(cancelled);
    const broken = new ReadableStream({pull(controller) { controller.error(new Error("broken stream")); }});
    await assert.rejects(sign(secured(realm, {method: "POST", body: broken, duplex: "half"})), /broken stream/);
    for (const headers of [{"x-operation": "café"}, {"user-agent": "unreliable"}, {"connection": "x-operation", "x-operation": "delete"}]) {
        await assert.rejects(sign(secured(realm, {headers})), /cannot be covered/);
    }
    const controller = new AbortController();
    const pending = new ReadableStream({pull() {}});
    const signing = sign(secured(realm, {method: "POST", body: pending, duplex: "half", signal: controller.signal}));
    controller.abort();
    await assert.rejects(signing, {name: "AbortError"});
});
