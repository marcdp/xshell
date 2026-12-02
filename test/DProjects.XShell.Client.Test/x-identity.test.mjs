import assert from "node:assert/strict";
import {createHash, createPublicKey, verify} from "node:crypto";
import {readFileSync} from "node:fs";
import test from "node:test";

import Principal from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-identity/services/principal.js";
import {fingerprint, signRequest} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-identity/utils/http-signature.js";
import Contracts from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/contracts.js";
import Resolver from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/resolver.js";
import Services from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services.js";
import {fillResolverRules, normalizeManifest} from "./helpers/manifest-composition.mjs";

const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
const modulePath = "/_assets/x-identity/0.9.0.dev";
const realm = "https://example.test/files/";
const bearer = {realm, authenticationType: "bearer", secret: "api"};

function fixture(options = {}) {
    // Model the Preferences structured-clone boundary and keep tokens in a separate Secrets double.
    const records = new Map(), tokens = new Map([["api", "first-token"]]);
    const preferences = {
        async list(prefix) { return structuredClone([...records.values()].filter(record => record.name.startsWith(prefix))); },
        async get(name, fallback) { return records.has(name) ? structuredClone(records.get(name).value) : fallback; },
        async set(name, value) {
            const prior = records.get(name);
            records.set(name, {name, id: prior?.id ?? crypto.randomUUID(), revision: (prior?.revision ?? 0) + 1, value: structuredClone(value)});
        },
        async delete(name) { records.delete(name); }
    };
    const secrets = {async get(name) { return tokens.get(name); }, async has(name) { return tokens.has(name); }};
    const create = () => new Principal({
        config: {app: {baseUrl: root.href}},
        services: {resolve(name) { assert.equal(name, "secrets"); return secrets; }}, preferences
    }, {providers: {bearer: {implementation: "./x-identity/providers/identity-bearer.js"}}, ...options});
    return {create, principal: create(), records, tokens, preferences, secrets};
}

test("the optional module contributes a singleton and both contracts through manifest composition", async () => {
    const readJSON = path => JSON.parse(readFileSync(new URL(path, root), "utf8"));
    const manifest = JSON.parse(readFileSync(new URL("x-identity/manifest.jsonc", root), "utf8").replace(/^\s*\/\/.*$/gm, ""));
    const declared = normalizeManifest(manifest, {assetsPath: modulePath}, "https://example.test/app/");
    const principalDefinition = declared.xshell.services.principal;
    assert.deepEqual(Object.keys(declared.xshell.services), ["principal"]);
    assert.equal(principalDefinition.implementation, modulePath + "/services/principal.js");
    assert.equal(principalDefinition.options.providers.publicKey.implementation, modulePath + "/providers/identity-public-key.js");
    const files = ["identity", "principal"].map(id => ({path: `${modulePath}/contracts/${id}.json`, size: 1}));
    const config = {
        app: {baseUrl: "https://example.test/app/"},
        modules: {"x-identity": {assets: {path: modulePath}, files}},
        xshell: {services: declared.xshell.services, resolver: {}}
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
    await services.init();
    const principal = services.resolve("principal");
    assert.strictEqual(services.resolve("principal"), principal);
    await principal.ready();
    assert.deepEqual(principal.identities, []);
});

test("Principal awaits restoration before lookup, authentication and modification", async () => {
    const {create, principal, preferences} = fixture();
    await principal.addIdentity(bearer);
    const reloaded = create();
    assert.throws(() => reloaded.identities, /await principal.ready/i);
    assert.throws(() => reloaded.getIdentity(realm), /await principal.ready/i);
    const listed = Promise.withResolvers(), resume = Promise.withResolvers();
    const list = preferences.list;
    preferences.list = async prefix => {
        listed.resolve();
        await resume.promise;
        return list(prefix);
    };
    const authenticating = reloaded.authenticate(new Request(realm), {required: true});
    await listed.promise;
    let finished = false;
    const removing = reloaded.removeIdentity(realm).then(result => { finished = true; return result; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(finished, false);
    resume.resolve();
    assert.equal((await authenticating).headers.get("authorization"), "Bearer first-token");
    assert.equal(await removing, true);
    assert.deepEqual(reloaded.identities, []);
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
    const {create, principal, tokens, secrets, records} = fixture();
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
    secrets.get = async () => { throw new Error("Vault locked"); };
    await assert.rejects(principal.authenticate(new Request(realm)), /Vault locked/);
    tokens.delete("api");
    const reloaded = create();
    await assert.rejects(reloaded.ready(), /Bearer credential is missing/);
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
    records.get("x-identity:" + realm).value.config = null;
    await assert.rejects(create().authenticate(new Request("https://unrelated.test/")), /incomplete/);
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
