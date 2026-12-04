import assert from "node:assert/strict";
import {createHash, createPublicKey, verify} from "node:crypto";
import test from "node:test";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";

async function verifyIdentityStorage() {
    const {default: Principal} = await import("/resources/x-identity/services/principal.js");
    const {default: JsonValidator} = await import("/resources/xshell/services/json-validator.js");
    const {default: Preferences} = await import("/resources/xshell/services/preferences.js");
    const {default: Vault} = await import("/resources/xshell/services/vault.js");
    const {default: Resolver} = await import("/resources/xshell/services/resolver.js");
    const path = "/_assets/xshell/0.9.0.dev";
    const config = {
        app: {basePath: "/app-identity/test", baseUrl: location.origin + "/"},
        xshell: {assets: {path}, resolver: {esm: {
            [`${path}/utils/urls.js`]: {src: "/resources/xshell/utils/urls.js"},
            [`${path}/utils/http-signature.js`]: {src: "/resources/xshell/utils/http-signature.js"}
        }}}
    };
    const dbName = "app%2Didentity-test-xshell-x-identity";
    const logger = {debug() {}, info() {}, warn() {}, error() {}};
    const resolver = new Resolver({config});
    const preferences = new Preferences({config, logger});
    const vault = new Vault({config, logger}, {});
    const services = {resolve(name) { return {config, resolver, vault}[name]; }};
    const jsonValidator = new JsonValidator();
    const create = (allowInsecureLocalhost = false, store = preferences) => new Principal({config, preferences: store, services, jsonValidator}, {allowInsecureLocalhost, providers: {
        httpBasic: {implementation: "/resources/x-identity/providers/identity-http-basic.js"},
        httpBearer: {implementation: "/resources/x-identity/providers/identity-http-bearer.js"},
        httpSignature: {implementation: "/resources/x-identity/providers/identity-http-signature.js"}
    }});
    const principal = create();
    const realm = "https://storage.example.test/files/";
    const secondRealm = "https://storage.example.test/other/";
    const bearerRealm = "https://api.example.test/";
    const publicOptions = {realm, authenticationType: "httpSignature", claims: [{type: "role", value: "reader"}]};
    const scenario = new URLSearchParams(location.search).get("scenario");

    function check(condition, message) {
        if (!condition) throw new Error(message);
    }

    async function rejects(work, pattern) {
        let failure;
        try { await work(); }
        catch (error) { failure = error; }
        check(failure && pattern.test(failure.message), `Expected ${pattern}, received ${failure?.stack}`);
    }

    async function keyStore(mode, operation) {
        // Inspect the native structured-clone values and await transaction commit.
        const database = await new Promise((resolve, reject) => {
            const request = indexedDB.open(dbName, 1);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        try {
            return await new Promise((resolve, reject) => {
                const transaction = database.transaction("keypairs", mode);
                const request = operation(transaction.objectStore("keypairs"));
                transaction.oncomplete = () => resolve(request.result);
                transaction.onabort = () => reject(request.error || transaction.error);
            });
        } finally {
            database.close();
        }
    }

    const keys = () => keyStore("readonly", store => store.getAll());
    const byName = value => btoa(String.fromCharCode(...new Uint8Array(value)));
    if (scenario === "templates") {
        const {parseTemplate} = await import("/resources/xshell/render-engines/x-client.js");
        for (const name of ["identities", "identities-detail"]) {
            const {default: definition} = await import(`/resources/x-identity/pages/preferences/${name}.js`);
            check(parseTemplate(definition.template).children.length > 0, "Identity template did not compile");
        }
        return;
    }
    if (scenario === "wire") {
        // Enroll a public key with the local test server, then send only the Requests returned by Principal.
        const client = create(true);
        const identity = await client.addIdentity({...publicOptions, realm: location.origin + "/app/"});
        const enrolment = await fetch("/app/identity-key", {method: "POST", body: JSON.stringify(await identity.exportPublicKey("jwk"))});
        check(enrolment.ok, "Public key enrolment failed");
        document.cookie = "identity_test=ambient; Path=/";
        const request = new Request(location.origin + "/app/identity-submit/a%2Eb?b=1&a=2&b=3", {
            method: "POST", body: Uint8Array.of(0, 7, 255), credentials: "include",
            headers: {"Content-Type": "application/octet-stream", "If-Match": '"version"', "X-Operation": "write"}
        });
        const result = await fetch(await client.authenticate(request, {required: true}));
        check(result.ok, await result.text());
        const emptyQuery = await fetch(await client.authenticate(new Request(location.origin + "/app/identity-submit?"), {required: true}));
        check(emptyQuery.ok, await emptyQuery.text());
        await rejects(async () => fetch(await client.authenticate(new Request(location.origin + "/app/identity-redirect"), {required: true})),
            /failed to fetch/i);

        // Send a Basic-authenticated request through native Fetch while an ambient cookie is available.
        await vault.initialize({password: "browser integration vault"});
        const basicRealm = location.origin + "/app/basic/";
        await client.addIdentity({realm: basicRealm, authenticationType: "httpBasic"}, {username: "Aladdin", password: "open sesame"});
        const basicRequest = new Request(basicRealm + "submit", {method: "POST", body: "payload", credentials: "include",
            headers: {"Content-Digest": "sha-256=:AAAA:"}});
        const basicResult = await fetch(await client.authenticate(basicRequest, {required: true}));
        check(basicResult.ok, await basicResult.text());
        await rejects(async () => fetch(await client.authenticate(new Request(basicRealm + "redirect"), {required: true})), /failed to fetch/i);
        return;
    }

    if (scenario === "credentials") {
        const password = "browser credentials vault";
        const basicRealm = "https://basic.example.test/reports/";
        const ownedBearerRealm = "https://bearer.example.test/";
        const basic = {realm: basicRealm, authenticationType: "httpBasic", options: {}};
        const ownedBearer = {realm: ownedBearerRealm, authenticationType: "httpBearer"};
        if (!sessionStorage.getItem("identity-credentials")) {
            // Provision both owned credentials and one independently named reference using the real encrypted vault.
            await vault.initialize({password});
            await vault.secrets.set("shared", "shared-token");
            await principal.addIdentity({realm: bearerRealm, authenticationType: "httpBearer", options: {secret: "shared"}});
            const oldBasicIdentity = await principal.addIdentity(basic, {username: "old-basic-user", password: ""});
            const oldBearerIdentity = await principal.addIdentity(ownedBearer, {token: "old-bearer-token"});
            const basicDefinition = await principal.getDefinition(basicRealm);
            const bearerDefinition = await principal.getDefinition(ownedBearerRealm);
            const oldBasic = (await preferences.get("x-identity:" + basicRealm)).config.secret;
            const oldBearer = (await preferences.get("x-identity:" + ownedBearerRealm)).config.secret;
            const other = create(false, new Preferences({config, logger}));
            await other.updateIdentity(basicRealm, {revision: basicDefinition.revision}, {username: "Zoe\u0308", password: "pass:乡"});
            await other.updateIdentity(ownedBearerRealm, {revision: bearerDefinition.revision}, {token: "owned-browser-token"});
            await rejects(() => oldBasicIdentity.authenticate(new Request(basicRealm)), /registration has changed or been removed/);
            await rejects(() => oldBearerIdentity.authenticate(new Request(ownedBearerRealm)), /registration has changed or been removed/);
            check(!await vault.secrets.has(oldBasic) && !await vault.secrets.has(oldBearer), "Replaced credentials were not retired");
            const definitions = JSON.stringify(await preferences.list("x-identity:"));
            check(!/Zoe|pass:|owned-browser-token|shared-token/.test(definitions), "Preferences contained credential material");
            sessionStorage.setItem("identity-credentials", "created");
            location.reload();
            await new Promise(() => {});
        }

        // Discovery and restoration work while the vault is locked. Authenticating requires vault access.
        await vault.ready();
        const descriptions = await principal.listProviders();
        check(descriptions.map(item => item.id).join() === "httpBasic,httpBearer,httpSignature", "Discovery returned unexpected provider IDs");
        await principal.ready();
        check(principal.identities.length === 3 && vault.status === "locked", "Discovery or restoration changed the vault state");
        for (const [url, authenticationType] of [[basicRealm, "httpBasic"], [ownedBearerRealm, "httpBearer"]]) {
            const definition = await preferences.get("x-identity:" + url);
            check(definition.authenticationType === authenticationType && definition.config.secret.startsWith(`x-identity:credentials:${authenticationType}:`),
                "Owned vault entry did not use its provider namespace");
        }
        await rejects(() => principal.authenticate(new Request(basicRealm)), /locked|unlock/i);
        await vault.unlock({password});
        const prepared = await principal.authenticate(new Request(basicRealm, {credentials: "include", redirect: "follow", method: "POST",
            body: "payload", headers: {"Content-Digest": "sha-256=:AAAA:"}}));
        const bytes = Uint8Array.from(atob(prepared.headers.get("authorization").slice(6)), character => character.charCodeAt(0));
        check(new TextDecoder().decode(bytes) === "Zoë:pass:乡", "Basic credentials did not restore as NFC UTF-8 bytes");
        check(prepared.redirect === "error" && prepared.credentials === "omit" && await prepared.text() === "payload", "Basic changed Fetch policy or body");
        check(prepared.headers.get("Content-Digest") === "sha-256=:AAAA:", "Basic discarded an independent content digest");
        await rejects(() => principal.getIdentity(basicRealm).authenticate(new Request("https://basic.example.test/reports-other")), /outside/);
        check((await principal.authenticate(new Request(ownedBearerRealm))).headers.get("authorization") === "Bearer owned-browser-token",
            "Provider-owned token did not survive reload");

        // A failed definition write rolls back its new vault entry, and interrupted cleanup retains the owned reference for retry.
        const before = (await vault.secrets.list()).length;
        const set = preferences.set;
        preferences.set = async () => { throw new Error("definition write failure"); };
        await rejects(() => principal.addIdentity({...basic, realm: "https://failed.example.test/"}, {username: "user", password: ""}),
            /definition write failure/);
        preferences.set = set;
        check((await vault.secrets.list()).length === before, "Failed registration retained a new vault entry");
        const {config: basicConfig} = await preferences.get("x-identity:" + basicRealm);
        const {config: ownedConfig} = await preferences.get("x-identity:" + ownedBearerRealm);
        await vault.lock();
        await rejects(() => principal.removeIdentity(basicRealm), /cleanup could not be completed/);
        check((await preferences.get("x-identity:" + basicRealm)).removing && await vault.secrets.has(basicConfig.secret), "Interrupted removal lost its reference");
        await rejects(() => principal.authenticate(new Request(basicRealm)), /unavailable/);
        await vault.unlock({password});
        await principal.ready();
        check(!await vault.secrets.has(basicConfig.secret) && principal.getIdentity(basicRealm) === null, "Pending Basic cleanup did not recover");
        await principal.removeIdentity(ownedBearerRealm);
        await principal.removeIdentity(bearerRealm);
        check(!await vault.secrets.has(ownedConfig.secret) && await vault.secrets.get("shared") === "shared-token", "Cleanup crossed credential ownership boundaries");
        return;
    }

    if (scenario === "persistence") {
        const beforeReload = sessionStorage.getItem("identity-fingerprint");
        if (!beforeReload) {
            await vault.initialize({password: "browser integration password"});
            await vault.secrets.set("api", "stored-token");
            await principal.addIdentity({realm: bearerRealm, authenticationType: "httpBearer", secret: "api"});
            const identity = await principal.addIdentity(publicOptions);
            const other = await principal.addIdentity({...publicOptions, realm: secondRealm});
            check(identity.fingerprint !== other.fingerprint, "Different realms shared a key");
            check(Object.isFrozen(identity.claims[0]) && Object.isFrozen(principal.identities), "Identity metadata was mutable");
            const [privatePair, secondPair] = await keys();
            for (const {privateKey, publicKey} of [privatePair, secondPair]) {
                check(privateKey instanceof CryptoKey && !privateKey.extractable && privateKey.usages.join() === "sign", "Unsafe private key");
                check(publicKey.extractable && publicKey.usages.join() === "verify", "Incorrect public key usages");
                await rejects(() => crypto.subtle.exportKey("pkcs8", privateKey), /extract/i);
            }
            const definitions = JSON.stringify(await preferences.list("x-identity:"));
            check(!/stored-token|privateKey|publicKey":\s*\{/.test(definitions), "Preferences contained credential material");
            const definition = await preferences.get("x-identity:" + realm);
            await preferences.set("x-identity:" + realm, {...definition, authenticationType: "publicKey"});
            const management = await principal.getDefinition(realm);
            check(management.authenticationType === "httpSignature" && management.publicKey.fingerprint === identity.fingerprint,
                "The saved signature provider or its public key did not restore after migration");
            await principal.updateIdentity(realm, {revision: management.revision, claims: [{type: "role", value: "edited"}]});
            sessionStorage.setItem("identity-signature-config", JSON.stringify(definition.config));
            sessionStorage.setItem("identity-fingerprint", identity.fingerprint);
            location.reload();
            await new Promise(() => {});
        }

        // Authenticate before explicit ready() on the reloaded document and verify the actual multipart bytes and signature.
        const signal = new AbortController();
        const form = new FormData();
        form.append("value", "shelf");
        form.append("file", new Blob([Uint8Array.of(0, 7, 255)]), "test.bin");
        const target = realm + "report%2Ejson?b=1&a=2&b=3";
        const request = new Request(target, {method: "POST", body: form, signal: signal.signal, credentials: "include",
            redirect: "follow", referrerPolicy: "no-referrer", headers: {"x-operation": "write"}});
        const before = await request.clone().arrayBuffer();
        const prepared = await principal.authenticate(request, {required: true});
        const identity = principal.getIdentity(realm);
        check(identity.fingerprint === beforeReload && identity.claims[0].value === "edited", "Key or claims changed after reload");
        const definition = await preferences.get("x-identity:" + realm);
        check(identity.authenticationType === "httpSignature" && definition.authenticationType === "httpSignature",
            "The HTTP Message Signature provider did not restore");
        check(JSON.stringify(definition.config) === sessionStorage.getItem("identity-signature-config"), "Reload changed the key reference");
        check(principal.identities.length === 3 && prepared.redirect === "error" && prepared.credentials === "omit", "Restoration or request policy failed");
        check(prepared.referrerPolicy === "no-referrer" && prepared.headers.get("content-type") === request.headers.get("content-type"), "Request options changed");
        const bytes = await prepared.arrayBuffer();
        check(byName(bytes) === byName(before), "Multipart bytes changed during browser Request reconstruction");
        const digest = "sha-256=:" + byName(await crypto.subtle.digest("SHA-256", before)) + ":";
        check(prepared.headers.get("content-digest") === digest, "Multipart content digest was incorrect");
        const parameters = prepared.headers.get("signature-input").slice("xshell=".length);
        const signed = atob(prepared.headers.get("signature").slice("xshell=:".length, -1));
        const input = [
            '"@method": POST', '"@target-uri": ' + target, '"content-digest": ' + digest,
            '"content-type": ' + request.headers.get("content-type"), '"x-operation": write', '"@signature-params": ' + parameters
        ].join("\n");
        const jwk = await identity.exportPublicKey("jwk");
        check(jwk.kty === "EC" && jwk.crv === "P-256" && !("d" in jwk), "Private material in JWK export");
        const pem = await identity.exportPublicKey("pem");
        check(/^-----BEGIN PUBLIC KEY-----\n[\s\S]+\n-----END PUBLIC KEY-----\n$/.test(pem), "Invalid PEM envelope");
        const spki = atob(pem.split("\n").slice(1, -2).join(""));
        const imported = await crypto.subtle.importKey("spki", Uint8Array.from(spki, c => c.charCodeAt(0)),
            {name: "ECDSA", namedCurve: "P-256"}, true, ["verify"]);
        const pemJwk = await crypto.subtle.exportKey("jwk", imported);
        check(pemJwk.x === jwk.x && pemJwk.y === jwk.y, "PEM and JWK exports represent different keys");
        check(await crypto.subtle.verify({name: "ECDSA", hash: "SHA-256"}, imported, Uint8Array.from(signed, c => c.charCodeAt(0)),
            new TextEncoder().encode(input)), "Browser signature did not verify");
        signal.abort();
        check(prepared.signal.aborted, "AbortSignal was disconnected");
        await rejects(() => identity.authenticate(new Request("https://storage.example.test/files-other")), /outside/);
        await rejects(() => identity.authenticate(new Request(realm, {mode: "no-cors"})), /no-cors/);
        await rejects(() => identity.authenticate(new Request(realm, {headers: {"Signature-Input": "external"}})), /already has/);
        await rejects(() => identity.authenticate(new Request(realm, {headers: {"Content-Digest": "sha-256=:AAAA:"}})), /already has/);

        // The vault controls unlocking and token ownership after reload.
        await rejects(() => principal.authenticate(new Request(bearerRealm)), /locked|unlock/i);
        await vault.unlock({password: "browser integration password"});
        check((await principal.authenticate(new Request(bearerRealm))).headers.get("authorization") === "Bearer stored-token", "Token did not restore");
        await vault.secrets.set("api", "new-token");
        check((await principal.authenticate(new Request(bearerRealm))).headers.get("authorization") === "Bearer new-token", "Token rotation did not apply");
        await principal.removeIdentity(bearerRealm);
        check(await vault.secrets.get("api") === "new-token", "Shared token was deleted");
        const second = principal.getIdentity(secondRealm);
        const {revision} = await principal.getDefinition(secondRealm);
        const other = create(false, new Preferences({config, logger}));
        await other.removeIdentity(secondRealm, {revision});
        check((await keys()).length === 1, "Owned key pair was not deleted");
        const replacement = await other.addIdentity({...publicOptions, realm: secondRealm});
        await rejects(() => principal.removeIdentity(secondRealm, {revision}), /changed since it was opened/);
        await rejects(() => second.authenticate(new Request(secondRealm)), /registration has changed or been removed/);
        const replacementDefinition = await principal.getDefinition(secondRealm);
        check((await keys()).length === 2 && replacementDefinition.publicKey.fingerprint === replacement.fingerprint &&
            replacement.fingerprint !== second.fingerprint, "Stale removal changed the replacement key pair");
        check((await replacement.authenticate(new Request(secondRealm))).headers.has("signature"), "Replacement key cannot sign");

        // Missing keys reserve their exact realms while both a broader and an unrelated bearer Identity keep working.
        const broad = new URL(realm).origin + "/";
        await principal.addIdentity({realm: broad, authenticationType: "httpBearer", secret: "api"});
        await principal.addIdentity({realm: bearerRealm, authenticationType: "httpBearer", secret: "api"});
        await keyStore("readwrite", store => store.clear());
        await rejects(() => identity.authenticate(new Request(realm)), /missing or damaged/);
        const recovery = create();
        await recovery.ready();
        for (const url of [bearerRealm, broad + "healthy"]) {
            check((await recovery.authenticate(new Request(url))).headers.get("authorization") === "Bearer new-token", "A healthy realm could not authenticate");
        }
        check(recovery.getIdentity(realm).realm === realm && recovery.identities.length === 4, "Missing key did not reserve its realm");
        await rejects(() => recovery.authenticate(new Request(realm + "report")), /unavailable/);
        await rejects(() => recovery.authenticate(new Request(secondRealm), {required: true}), /unavailable/);
        check((await keys()).length === 0, "A replacement key was silently generated");
        check(await recovery.removeIdentity(realm), "Could not remove a definition after its key was lost");
        await recovery.ready();
        await rejects(() => recovery.getIdentity(secondRealm).authenticate(new Request(secondRealm)), /unavailable/);
        check(await recovery.removeIdentity(secondRealm), "Could not remove a second damaged definition");
        check(recovery.identities.length === 2, "Credential recovery changed unrelated registrations");
        return;
    }

    // Abort the native key transaction and fail Preferences writes independently.
    const nativeAdd = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
        const request = nativeAdd.apply(this, args);
        if (this.name === "keypairs") this.transaction.abort();
        return request;
    };
    await rejects(() => principal.addIdentity(publicOptions), /transaction failed/);
    IDBObjectStore.prototype.add = nativeAdd;
    check((await keys()).length === 0 && principal.identities.length === 0, "Aborted key write exposed an Identity");
    const set = preferences.set;
    preferences.set = async () => { throw new Error("definition write failure"); };
    await rejects(() => principal.addIdentity(publicOptions), /definition write failure/);
    check((await keys()).length === 0 && principal.identities.length === 0, "Failed registration did not roll back its key");
    preferences.set = set;
    const identity = await principal.addIdentity(publicOptions);
    const remove = preferences.delete;
    preferences.delete = async () => { throw new Error("definition delete failure"); };
    await rejects(() => principal.removeIdentity(realm), /cleanup could not be completed/);
    check((await keys()).length === 0, "Credential cleanup did not commit");
    await rejects(() => identity.authenticate(new Request(realm)), /registration has changed or been removed/);
    await rejects(() => create().authenticate(new Request(realm)), /unavailable/);
    const marked = await preferences.get("x-identity:" + realm);
    check(marked.authenticationType === "httpSignature" && marked.removing, "The pending removal lost its provider ID");
    preferences.delete = remove;
    const recovered = create();
    await recovered.ready();
    check(recovered.identities.length === 0 && (await preferences.list("x-identity:")).length === 0, "Interrupted removal was not recovered");
}

async function verifyIdentityEditor() {
    // Load the real Page, schema editor, and credential fields over the native Bus.
    const [
        {createPageClassFromJsDefinition}, {createComponentClassFromJsDefinition}, {default: renderer}, {default: stateEngine},
        {default: Events}, {default: Bus}, {default: Vault}, {default: Preferences}, {default: JsonValidator}, {default: Principal}, {default: definition}
    ] = await Promise.all([
        "xshell/loaders/page-js.js", "xshell/loaders/component-js.js", "xshell/render-engines/x-client.js", "xshell/state-engines/proxy.js",
        "xshell/services/events.js", "xshell/services/bus.js", "xshell/services/vault.js", "xshell/services/preferences.js", "xshell/services/json-validator.js",
        "x-identity/services/principal.js", "x-identity/pages/preferences/identities-detail.js"
    ].map(path => import("/resources/" + path)));
    const defaults = {renderEngine: "x-client", stateEngine: "proxy"};
    const config = {app: {basePath: "", baseUrl: location.origin + "/"}, xshell: {}, modules: Object.fromEntries(
        ["x", "x-identity"].map(id => [id, {defaults: {component: defaults, page: defaults}}]))};
    const logger = {trace() {}, debug() {}, info() {}, warn() {}, error() {}};
    const bus = new Bus({});
    const vault = new Vault({config, logger, bus}, {});
    await vault.initialize({password: "browser integration vault"});
    const jsonValidator = new JsonValidator();
    const preferences = new Preferences({config, logger});
    const principal = new Principal({config, jsonValidator, preferences, services: {resolve: () => vault}}, {providers: {
        httpBasic: {implementation: "/resources/x-identity/providers/identity-http-basic.js"}
    }});
    const loader = {async load(resource) {
        if (resource === "state-engine:proxy") return stateEngine;
        if (resource === "render-engine:x-client") return renderer;
        if (resource.renderEngineXClient) return {renderEngineXClient: renderer};
        return {};
    }};
    const services = {logger, config, bus, principal, loader, jsonValidator, timer: globalThis, navigation: {}, modules: {}};
    services.services = {beginScope({context}) {
        const events = new Events({scopeContext: context});
        return {resolve: name => name === "events" ? events : services[name], async dispose() { events.dispose(); }};
    }};
    const context = (moduleId, path) => ({resourceName: path, resourcePath: path, resourceDefinition: {moduleId}, appBasePath: "", services});
    for (const id of ["x-template", "x-schema", "x-datafield"]) {
        const path = "/components/" + id + ".js";
        const {default: component} = await import("/resources/x" + path);
        await createComponentClassFromJsDefinition(path, context("x", path), {...component, meta: {...component.meta, id}});
    }

    const src = "/pages/preferences/identities-detail.js";
    const Page = await createPageClassFromJsDefinition(src, context("x-identity", src), definition);
    const page = new Page({src, context: {}, bus});
    const host = document.createElement("div");
    host.setAttribute("src", src);
    host.close = async () => {};
    document.body.append(host);
    await page.load();
    await page.mount({host});
    const editor = () => host.querySelector('x-schema[ref="credentialsEditor"]');
    const field = (schema, label) => schema?.shadowRoot?.querySelector("x-template")?.shadowRoot
        ?.querySelector(`x-datafield[label="${label}"]`)?.shadowRoot?.querySelector("input");
    const password = schema => field(schema, "Password");
    async function until(read, message) {
        for (let attempt = 0; attempt < 150; attempt++) {
            const value = read();
            if (value) return value;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error(message);
    }
    function type(input, value) {
        input.value = value;
        input.dispatchEvent(new Event("change", {bubbles: true}));
    }
    const original = await until(editor, "Credentials editor did not mount");
    const realm = "https://editor.example.test/";
    type(await until(() => host.querySelector('x-datafield[label="Realm URL"]')?.shadowRoot?.querySelector("input"), "Realm input did not render"), realm);
    type(await until(() => password(original), "Password input did not render"), "browser-pending-password");
    await until(() => original.value.password === "browser-pending-password", "Password input did not reach the schema value");
    await vault.lock();
    const replacement = await until(() => editor() !== original && password(editor()) && editor(), "Vault lock did not replace the credential editor");
    if (original.value.password || password(replacement).value) throw new Error("Vault lock retained the password");
    original.dispatchEvent(new CustomEvent("change", {detail: {newValue: {password: "stale-password"}}, bubbles: true}));
    await vault.unlock({password: "browser integration vault"});
    type(await until(() => field(replacement, "Username"), "Username input did not render"), "new-user");
    type(password(replacement), "replacement-password");
    await until(() => replacement.value.username === "new-user" && replacement.value.password === "replacement-password",
        "Fresh input was rejected after unlock");
    await page.onCommand("save");
    const request = await principal.getIdentity(realm).authenticate(new Request(realm));
    if (request.headers.get("authorization") !== "Basic " + btoa("new-user:replacement-password")) {
        throw new Error("Identity did not save the fresh credentials after unlock");
    }
    await page.unload();
}

test("x-identity persists native browser credentials across reload and recovers failed persistence", chromiumOnly,
    () => runInChromium(verifyIdentityStorage, ["scenario=persistence", "scenario=failures"], {realTime: true}));

test("Basic and owned bearer credentials survive browser reload and recover interrupted vault cleanup", chromiumOnly,
    () => runInChromium(verifyIdentityStorage, ["scenario=credentials"], {realTime: true}));

test("Identity Preferences Page templates compile in Chromium", chromiumOnly,
    () => runInChromium(verifyIdentityStorage, ["scenario=templates"], {realTime: true}));

test("locking the Vault clears the rendered Identity credential editor", chromiumOnly,
    () => runInChromium(verifyIdentityEditor, [""], {realTime: true}));

test("native Fetch sends HTTP Basic and signed requests without ambient credentials or redirects", chromiumOnly, async () => {
    let publicKey, verified = 0, basicRequests = 0, redirected = 0, followed = 0;
    await runInChromium(verifyIdentityStorage, ["scenario=wire"], {
        realTime: true,
        async handleRequest(request, response) {
            if (!request.url.startsWith("/app/identity-") && !request.url.startsWith("/app/basic/")) return false;
            try {
                // Verify the credentials and signature using the actual HTTP request.
                const chunks = [];
                for await (const chunk of request) chunks.push(chunk);
                const content = Buffer.concat(chunks);
                if (request.url === "/app/identity-key") {
                    publicKey = createPublicKey({key: JSON.parse(content), format: "jwk"});
                } else if (request.url === "/app/identity-redirect" || request.url === "/app/basic/redirect") {
                    redirected++;
                    response.writeHead(307, {Location: "/app/identity-followed"}).end();
                    return true;
                } else if (request.url === "/app/identity-followed") {
                    followed++;
                } else if (request.url === "/app/basic/submit") {
                    assert.equal(request.method, "POST");
                    assert.equal(request.headers.authorization, "Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==");
                    assert.equal(request.headers.cookie, undefined);
                    assert.equal(request.headers["content-digest"], "sha-256=:AAAA:");
                    assert.equal(content.toString(), "payload");
                    basicRequests++;
                } else {
                    const {method, headers} = request;
                    const target = `http://${headers.host}${request.url}`;
                    const post = method === "POST";
                    assert.equal(request.url, post ? "/app/identity-submit/a%2Eb?b=1&a=2&b=3" : "/app/identity-submit?");
                    assert.equal(headers.cookie, undefined);
                    assert.deepEqual(content, post ? Buffer.from([0, 7, 255]) : Buffer.alloc(0));
                    const digest = "sha-256=:" + createHash("sha256").update(content).digest("base64") + ":";
                    assert.equal(headers["content-digest"], digest);
                    const parameters = headers["signature-input"].slice(7);
                    const lines = ['"@method": ' + method, '"@target-uri": ' + target, '"content-digest": ' + digest];
                    if (post) lines.push('"content-type": application/octet-stream', '"if-match": "version"', '"x-operation": write');
                    lines.push('"@signature-params": ' + parameters);
                    const signature = Buffer.from(/^xshell=:([A-Za-z0-9+/=]+):$/.exec(headers.signature)[1], "base64");
                    assert.ok(verify("sha256", Buffer.from(lines.join("\n")), {key: publicKey, dsaEncoding: "ieee-p1363"}, signature));
                    verified++;
                }
                response.writeHead(204).end();
            } catch (error) {
                response.writeHead(500).end(error.message);
            }
            return true;
        }
    });
    assert.deepEqual({verified, basicRequests, redirected, followed}, {verified: 2, basicRequests: 1, redirected: 2, followed: 0});
});
