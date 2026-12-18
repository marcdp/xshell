import assert from "node:assert/strict";
import {createHash, verify} from "node:crypto";
import test from "node:test";
import {mlDsaPublicKey, mlDsaVectors, signingCredentials, verifyDigest, verifySignature} from "./fixtures/vault-http.mjs";
import HttpBasicProvider from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/accounts/connections/providers/http-basic.js";
import HttpBearerProvider from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/accounts/connections/providers/http-bearer.js";
import HttpDigestProvider, {digestResponse} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/accounts/connections/providers/http-digest.js";
import HttpSignatureProvider from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/accounts/connections/providers/http-signature.js";
import {checkRealmTransport, matchesRealm, normalizeRealm, requestTarget} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/accounts/connections/realm.js";

const origin = "https://storage.example";
const check = () => {};

test("Accounts transport constrains exact origins and whole path segments before credentials", () => {
    const realm = normalizeRealm(origin + "/signed");
    assert.equal(realm, origin + "/signed/");
    assert.equal(matchesRealm(requestTarget(origin + "/signed?x=%2f"), realm), true);
    for (const url of [origin + "/signed-other", origin + "/Signed", "http://storage.example/signed", "https://storage.example:8443/signed"]) {
        assert.equal(matchesRealm(requestTarget(url), realm), false, url);
    }
    for (const path of ["/signed//next", "/signed%2fother", "/signed/%2e%2e", "/signed/%252f", "/signed#fragment", "/signed/%00"]) {
        assert.throws(() => requestTarget(origin + path), TypeError, path);
    }
    assert.throws(() => requestTarget("https://user@storage.example/signed"), TypeError);
    assert.throws(() => normalizeRealm(origin + "/signed?query=1"), TypeError);
    assert.throws(() => checkRealmTransport("http://127.0.0.1/signed/", false), /HTTPS/u);
});

test("Accounts Basic sets only its explicit Authorization header", async () => {
    const credentials = {username:"fixture", password:"a:b"};
    const request = new Request(origin + "/basic", {credentials:"omit", redirect:"error"});
    await HttpBasicProvider.fetch(request, credentials, {fetch:async outbound => {
        assert.equal(outbound.headers.get("authorization"), "Basic " + Buffer.from("fixture:a:b").toString("base64"));
        assert.equal(outbound.credentials, "omit");
        assert.equal(outbound.redirect, "error");
        return new Response(null, {status:204});
    }});
});

test("Accounts Digest matches RFC 7616 and signs the exact HEAD target", async () => {
    assert.equal(await digestResponse({username:"Mufasa", password:"Circle of Life", realm:"http-auth@example.org", method:"GET",
        uri:"/dir/index.html", nonce:"7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v",
        cnonce:"f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ", nc:"00000001"}, check),
    "753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1");

    // Verify the exact encoded target and escaped challenge through an independent hashing implementation.
    const data = {username:'fixture"\\', password:" keep : spaces "}, uri = "/signed/%3A?x=%2f&x=2";
    const realmText = 'gé,"path"', realm = Buffer.from(realmText).toString("latin1"), nonce = "nonce,1", opaque = 'opaque"\\,2';
    const challenge = 'Negotiate YWJj==, Digest realm="legacy", nonce="md5", algorithm=MD5, qop="auth", ' +
        ['Digest realm=' + JSON.stringify(realm), 'nonce=' + JSON.stringify(nonce), 'qop="auth-int, auth"', 'algorithm=sha-256',
            'opaque=' + JSON.stringify(opaque), 'charset=UTF-8', 'userhash=false'].join(", ");
    const cnonces = [];
    let probes = 0, discarded = 0;
    for (const nc of ["00000001", "00000002"]) {
        const response = await HttpDigestProvider.fetch(new Request(origin + uri, {method:"HEAD", credentials:"omit", redirect:"error"}), data, {
            check, allocateDigestNonceCount:() => nc,
            async fetch(request) {
                assert.deepEqual([request.method, request.credentials, request.redirect, request.body], ["HEAD", "omit", "error", null]);
                const authorization = request.headers.get("authorization");
                if (!authorization) {
                    probes++;
                    return new Response(new ReadableStream({cancel() { discarded++; }}), {
                        status:401, headers:{"WWW-Authenticate":challenge}
                    });
                }
                cnonces.push(verifyDigest(authorization, {method:"HEAD", uri, ...data, realm, realmText, nonce, opaque, nc}));
                return new Response(null, {status:204});
            }
        });
        assert.equal(response.status, 204);
    }
    assert.deepEqual([probes, discarded], [2, 2]);
    assert.notEqual(cnonces[0], cnonces[1]);
    for (const header of ["Basic realm=example", 'Digest realm="example", nonce="n", algorithm=MD5, qop="auth"',
        'Digest realm="example", nonce="n", algorithm=SHA-256, qop="auth-int"', 'Digest realm="example", reAlm="again", nonce="n", algorithm=SHA-256, qop="auth"']) {
        await assert.rejects(HttpDigestProvider.fetch(new Request(origin), data, {check, async fetch(request) {
            assert.equal(request.headers.get("authorization"), null);
            return new Response(null, {status:401, headers:{"WWW-Authenticate":header}});
        }}), /supported HTTP Digest|malformed WWW-Authenticate/u);
    }
    assert.throws(() => HttpDigestProvider.validateMethod("POST", true), /bodyless/u);
});

test("Accounts Message Signatures cover the final target, headers and body", async () => {
    const {publicKey, data} = signingCredentials("prime256v1", 'fixture"\\');
    const key = await HttpSignatureProvider.validate(data);
    const url = origin + "/signed/caf%C3%A9?ordered=x%20y&ordered=z%2b";
    const bytes = Uint8Array.of(0, 5, 255);
    const request = new Request(url, {method:"POST", headers:{"X-Document":"fixture"}, body:bytes});
    await HttpSignatureProvider.fetch(request, key, {check, async fetch(outbound) {
        const body = Buffer.from(await outbound.arrayBuffer());
        assert.equal(outbound.url, url);
        assert.deepEqual(body, Buffer.from(bytes));
        const signed = {method:outbound.method, url:outbound.url, headers:outbound.headers, body};
        verifySignature(signed, publicKey, data.keyId, ["x-document"]);
        assert.throws(() => verifySignature({...signed, body:Buffer.from("changed")}, publicKey, data.keyId, ["x-document"]));
        assert.throws(() => verifySignature({...signed, url:url + "&changed=1"}, publicKey, data.keyId, ["x-document"]));
        const headers = new Headers(outbound.headers);
        headers.set("X-Document", "changed");
        assert.throws(() => verifySignature({...signed, headers}, publicKey, data.keyId, ["x-document"]));
        return new Response(null, {status:204});
    }});
    assert.throws(() => HttpSignatureProvider.validateHeaders(new Headers({"Accept-Language":"en"})));
    await assert.rejects(HttpSignatureProvider.validate({...data, key:signingCredentials("secp384r1").data.key}), /P-256/u);
});

for (const {name, data, spki, message, digest, signature} of mlDsaVectors) {
    test("Accounts Message Signature uses the C2SP " + name + " key and wire format", async t => {
        const publicKey = mlDsaPublicKey(spki);
        assert.equal(createHash("sha256").update(message).digest("hex"), digest);
        assert.equal(verify(null, message, publicKey, signature), true);
        assert.equal(verify(null, Buffer.concat([message, Buffer.of(0)]), publicKey, signature), false);
        await assert.rejects(HttpSignatureProvider.validate({...data, key:Buffer.alloc(33).toString("base64")}), /32-byte/u);
        let key;
        try { key = await HttpSignatureProvider.validate(data); }
        catch (error) {
            if (error.code === "ml-dsa-unavailable" || error.name === "MlDsaUnsupportedError") return t.skip(error.message);
            throw error;
        }
        assert.equal(key.key.extractable, false);
        const request = new Request(origin + "/signed", {method:"POST", body:Uint8Array.of(0, 255)});
        await HttpSignatureProvider.fetch(request, key, {check, async fetch(outbound) {
            const body = Buffer.from(await outbound.arrayBuffer());
            verifySignature({method:outbound.method, url:outbound.url, headers:outbound.headers, body}, publicKey, data.keyId, [], data.algorithm);
            return new Response(null, {status:204});
        }});
    });
}

test("Accounts Bearer renewal fails closed for invalid and unauthorized responses", async () => {
    const now = Date.now(), realm = origin + "/items/";
    const data = {token:"expired-token", expiresAt:new Date(now - 1000).toISOString(),
        refresh:{value:"separate-renewal-credential", expiresAt:new Date(now + 60000).toISOString(), endpoint:origin + "/renew"}};
    assert.throws(() => HttpBearerProvider.validate({...data, refresh:{...data.refresh, endpoint:"https://other.example/renew"}}, realm));
    assert.throws(() => HttpBearerProvider.assertAccess(data), {code:"connection-authentication-required"});
    const signal = new AbortController().signal;
    for (const [response, code] of [
        [new Response(null, {status:401}), "connection-authentication-required"],
        [new Response(null, {status:503}), "connection-refresh-unavailable"],
        [new Response('{"tokens":{}}', {headers:{"Content-Type":"application/json"}}), "connection-refresh-invalid"],
        [Response.json({tokens:{access:{value:"expired-again", expiresAt:data.expiresAt}}}), "connection-refresh-invalid"]
    ]) {
        let attempts = 0;
        await assert.rejects(HttpBearerProvider.renew(data, {realm, signal, check, async fetch(request, admitted) {
            attempts++;
            assert.equal(request.url, data.refresh.endpoint);
            assert.equal(admitted, data.refresh.endpoint + "/");
            assert.equal(request.credentials, "omit");
            assert.equal(request.redirect, "error");
            assert.equal(request.headers.get("authorization"), null);
            assert.deepEqual(await request.json(), {refreshToken:data.refresh.value});
            return response;
        }}), {code});
        assert.equal(attempts, 1);
    }
    await assert.rejects(HttpBearerProvider.renew(data, {realm, signal, check, async fetch() { throw new Error("transport failure"); }}),
        {code:"connection-refresh-unavailable"});
});
