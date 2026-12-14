import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createIndexedDB, createWorkerEnvironment, Identities, Vault, withIdentityDatabase} from "../fixtures/vault.mjs";
import {withTestIdentityProvider} from "../fixtures/identity-provider.mjs";
import AuthenticatedFetch from "../../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/authenticated-fetch.js";
import {serviceForConsumer} from "../../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services.js";
import {storageMaintenanceAvailable} from "../../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/storage-maintenance.js";

assert.ok(storageMaintenanceAvailable(),
    `Vault interoperability requires Node.js 24.5 or later with native Web Locks and BroadcastChannel. Found ${process.version}.`);

const origin = process.argv[2];
const credentials = JSON.parse(readFileSync(0, "utf8"));
const nativeFetch = globalThis.fetch;
const setGlobal = (name, value) => Object.defineProperty(globalThis, name, {value, configurable:true, writable:true});
const worker = createWorkerEnvironment(setGlobal);
setGlobal("indexedDB", withIdentityDatabase(createIndexedDB()).indexedDB);

const bus = {emit() {}};
const vault = new Vault({bus});
const {service:identities, manage} = withTestIdentityProvider(Identities,
    {bus, config:{app:{}}, services:{resolve:name => name === "vault" ? vault : undefined}});
const fetch = new AuthenticatedFetch({vault})[serviceForConsumer]();
try {
    // Store credentials with the real ownership, Vault encryption and destination routing code.
    const {id} = await identities.create({name:"operator", label:"Untrusted local label", subject:"untrusted-local-subject"});
    await vault.initialize({password:"synthetic server interoperability fixture"});
    const signed = origin + "/signed/";
    await manage(id, async identity => {
        await identity.connections.create("key", {realm:origin + "/api-key", authType:"httpApiKey",
            authInfo:{headerName:"X-API-Key", apiKey:credentials.apiKey}});
        await identity.connections.create("token", {realm:origin + "/bearer", authType:"httpBearer", authInfo:{token:credentials.token}});
        for (const [name, algorithm, keyId] of [["hmac", "hmac-sha256", "hmac"], ["ecdsa", "ecdsa-p256-sha256", 'ECDSA "\\']]) {
            await identity.connections.create(name, {realm:signed + name + "/", authType:"httpSignature",
                authInfo:{algorithm, keyId, key:credentials[name]}});
        }
        if (credentials.useIdentityStore) {
            await identity.connections.create("misplaced", {realm:origin + "/isolated/", authType:"httpSignature",
                authInfo:{algorithm:"hmac-sha256", keyId:"hmac", key:credentials.hmac}});
        }
    });

    // API key and Bearer requests use the same path as application calls to Authenticated Fetch.
    assert.equal(await (await fetch(origin + "/api-key")).text(), "writer|writer|other,write|");
    assert.equal(await (await fetch(origin + "/bearer")).text(), "token-user|writer|write|");

    // Both algorithms cover the exact URL, caller header and binary UTF-8 body.
    const url = name => signed + name + "/caf%c3%a9?ordered=x%20y&ordered=z%2b";
    const request = {method:"POST", headers:{"X-Test-Content":"record"}, body:"signature payload λ"};
    for (const name of ["hmac", "ecdsa"]) {
        const response = await fetch(url(name), request);
        assert.equal(response.status, 200);
        assert.equal(await response.text(), (credentials.useIdentityStore ? "operator" : name) + "|writer|write|signature payload λ");
    }
    if (credentials.useIdentityStore) {
        const misplaced = await fetch(origin + "/isolated/request", request);
        assert.equal(misplaced.status, 401);
        await misplaced.body?.cancel();
    }

    // The signed request has a validity window, while the enrolled HMAC key has no credential expiration.
    const me = await fetch(signed + "hmac/me", {headers:{"X-Test-Content":"record"}});
    assert.equal(me.status, 200);
    assert.equal(me.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await me.json(), {
        issuer:credentials.useIdentityStore ? credentials.issuer : null, subject:credentials.useIdentityStore ? "operator1" : null, expiresAt:null,
        claims:[{type:"name", value:credentials.useIdentityStore ? "operator" : "hmac"}, {type:"role", value:"writer"}]
    });

    // Simulate duplicated delivery of the identical signed request. Admission must be atomic.
    setGlobal("fetch", async outbound => {
        const copies = [outbound.clone(), outbound.clone(), outbound];
        const responses = await Promise.all(copies.map(copy => nativeFetch(copy)));
        assert.deepEqual(responses.map(response => response.status).sort(), [200, 401, 401]);
        const valid = responses.find(response => response.status === 200);
        await Promise.all(responses.filter(response => response !== valid).map(response => response.body?.cancel()));
        return valid;
    });
    await (await fetch(url("hmac"), request)).text();

    // Change the body, target or a covered header after signing. The original signer and Vault routing stay unchanged.
    for (const mutation of ["body", "path", "header", "malformed"]) {
        setGlobal("fetch", async outbound => {
            const headers = new Headers(outbound.headers);
            if (mutation === "header") headers.set("X-Test-Content", "changed");
            if (mutation === "malformed") headers.set("Signature", "xshell=:");
            return nativeFetch(outbound.url + (mutation === "path" ? "&added=1" : ""),
                {method:outbound.method, headers, body:mutation === "body" ? "substituted" : await outbound.arrayBuffer()});
        });
        const response = await fetch(url("hmac"), request);
        assert.equal(response.status, 401);
        await response.body?.cancel();
    }

    setGlobal("fetch", nativeFetch);
    assert.equal((await fetch(url("hmac"), {...request, headers:{}})).status, 401);
    assert.equal((await fetch(url("hmac"), {...request, body:"x".repeat(257)})).status, 401);
    assert.equal((await fetch(url("hmac"), request)).status, 200);
} finally {
    setGlobal("fetch", nativeFetch);
    identities.dispose();
    worker.close();
}
