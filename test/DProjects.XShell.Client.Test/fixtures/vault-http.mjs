import assert from "node:assert/strict";
import {createHash, createPublicKey, generateKeyPairSync, verify} from "node:crypto";
import c2sp from "./http-signature-ml-dsa.json" with {type:"json"};

const profiles = {
    "ml-dsa-44":{name:"ML-DSA-44", spkiPrefix:"30820532300b06096086480165030403110382052100", signatureLength:2420},
    "ml-dsa-65":{name:"ML-DSA-65", spkiPrefix:"308207b2300b0609608648016503040312038207a100", signatureLength:3309},
    "ml-dsa-87":{name:"ML-DSA-87", spkiPrefix:"30820a32300b060960864801650304031303820a2100", signatureLength:4627}
};

export const mlDsaVectors = c2sp.vectors.map(vector => {
    // Wrap the published raw public key in RFC 9881 DER for the independent OpenSSL verifier.
    const {name, spkiPrefix, signatureLength} = profiles[vector.algorithm];
    const spki = Buffer.concat([Buffer.from(spkiPrefix, "hex"), Buffer.from(vector.public_key_base64, "base64")]);
    return {name, spki, signatureLength, message:Buffer.from(vector.signature_base_base64, "base64"),
        digest:vector.signature_base_sha256, signature:Buffer.from(vector.deterministic_signature_base64, "base64"),
        data:{algorithm:vector.algorithm, keyId:vector.id, key:Buffer.from(vector.private_key_seed_hex, "hex").toString("base64")}};
});

export function mlDsaPublicKey(spki) {
    return createPublicKey({key:spki, type:"spki", format:"der"});
}

export function signingCredentials(namedCurve = "prime256v1", keyId = "fixture-key") {
    // Generate synthetic credentials and keep the verifier's key on the server side.
    const {privateKey, publicKey} = generateKeyPairSync("ec", {namedCurve});
    return {publicKey, data:{algorithm:"ecdsa-p256-sha256", keyId, key:privateKey.export({type:"pkcs8", format:"der"}).toString("base64")}};
}

export function verifySignature({method, url, headers, body}, publicKey, keyId, applicationFields = [], algorithm = "ecdsa-p256-sha256") {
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
    const [, created, expires, nonce, wireAlgorithm, encodedKeyId] = input.slice(prefix.length).match(
        /^;created=(\d+);expires=(\d+);nonce="([\w-]{22})";alg="([\w-]+)";keyid=(".*");tag="xshell-v1"$/);
    assert.equal(wireAlgorithm, algorithm);
    assert.equal(Number(expires) - Number(created), 60);
    assert.ok(Math.abs(Date.now() / 1000 - Number(created)) < 60);
    assert.equal(JSON.parse(encodedKeyId), keyId);
    const base = Object.entries({...fields, "@signature-params":input.slice(7)}).map(([field, value]) => `"${field}": ${value}`).join("\n");
    const encoded = headers.get("signature").match(/^xshell=:([A-Za-z0-9+/=]+):$/)[1];
    const signature = Buffer.from(encoded, "base64");
    assert.equal(signature.toString("base64"), encoded);
    const profile = profiles[algorithm];
    assert.equal(signature.length, profile?.signatureLength ?? 64);
    const key = profile ? publicKey : {key:publicKey, dsaEncoding:"ieee-p1363"};
    assert.equal(verify(profile ? null : "sha256", Buffer.from(base), key, signature), true);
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
