import assert from "node:assert/strict";
import {createHash, generateKeyPairSync, verify} from "node:crypto";

export function signingCredentials(namedCurve = "prime256v1", keyId = "fixture-key") {
    // Generate synthetic credentials and keep the verifier's key on the server side.
    const {privateKey, publicKey} = generateKeyPairSync("ec", {namedCurve});
    return {publicKey, data:{algorithm:"ecdsa-p256-sha256", keyId, key:privateKey.export({type:"pkcs8", format:"der"}).toString("base64")}};
}

export function verifySignature({method, url, headers, body}, publicKey, keyId, applicationFields = []) {
    // Reconstruct the expected RFC 9421 base independently from the actual message and its inner list.
    const digest = "sha-256=:" + createHash("sha256").update(body).digest("base64") + ":";
    assert.equal(headers.get("content-digest"), digest);
    const fields = {"@method":method, "@target-uri":url, "content-digest":digest};
    if (headers.has("content-type")) fields["content-type"] = headers.get("content-type");
    for (const name of applicationFields) fields[name] = headers.get(name);
    const input = headers.get("signature-input");
    const components = Object.keys(fields).map(name => JSON.stringify(name)).join(" ");
    const prefix = `xshell=(${components})`;
    assert.ok(input?.startsWith(prefix + ";"), input);
    const [, created, expires, nonce, encodedKeyId] = input.slice(prefix.length).match(
        /^;created=(\d+);expires=(\d+);nonce="([\w-]{22})";alg="ecdsa-p256-sha256";keyid=(".*");tag="xshell-v1"$/);
    assert.equal(Number(expires) - Number(created), 60);
    assert.ok(Math.abs(Date.now() / 1000 - Number(created)) < 60);
    assert.equal(JSON.parse(encodedKeyId), keyId);
    const base = Object.entries({...fields, "@signature-params":input.slice(7)}).map(([field, value]) => `"${field}": ${value}`).join("\n");
    const signature = Buffer.from(headers.get("signature").match(/^xshell=:([A-Za-z0-9+/=]+):$/)[1], "base64");
    assert.equal(signature.length, 64);
    assert.equal(verify("sha256", Buffer.from(base), {key:publicKey, dsaEncoding:"ieee-p1363"}, signature), true);
    return nonce;
}

export function verifyDigest(authorization, {method, uri, username, password, realm, realmText = realm, nonce, opaque, nc}) {
    // Verify the wire result with Node hashing and parse the sender's restricted Authorization syntax.
    assert.match(authorization, /^Digest /);
    const fields = Object.fromEntries([...authorization.matchAll(/(?:^Digest |, )(\w+)=("(?:[^"\\]|\\.)*"|[\w-]+)/g)]
        .map(([, name, value]) => [name, value.startsWith('"') ? JSON.parse(value) : value]));
    assert.deepEqual([fields.username, fields.realm, fields.nonce, fields.uri, fields.opaque], [username, realm, nonce, uri, opaque]);
    assert.deepEqual([fields.algorithm, fields.qop, fields.nc], ["SHA-256", "auth", nc]);
    assert.match(fields.cnonce, /^[a-f0-9]{32}$/);
    const hash = value => createHash("sha256").update(value).digest("hex");
    const ha1 = hash([username, realmText, password].join(":"));
    const ha2 = hash([method, uri].join(":"));
    assert.equal(fields.response, hash([ha1, nonce, fields.nc, fields.cnonce, "auth", ha2].join(":")));
    return fields.cnonce;
}
