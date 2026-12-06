import {checkSignatureHeaders, signRequest} from "../../../../utils/http-signature.js";
import {ML_DSA_HTTP, ML_DSA_SEED_LENGTH, MlDsaUnsupportedError, runMlDsaOperation} from "../../../../utils/ml-dsa.js";

const ecdsa = {name:"ECDSA", namedCurve:"P-256"};
const hmac = {name:"HMAC", hash:"SHA-256"};
const keyBase64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=)?(?![\s\S])/;

async function importMlDsaSeed(seed, name) {
    // Older Web Crypto implementations can reject the raw-seed enum value before checking the algorithm.
    try { return await runMlDsaOperation(name, () => crypto.subtle.importKey("raw-seed", seed, {name}, false, ["sign"])); }
    catch (error) {
        if (error instanceof TypeError) throw new MlDsaUnsupportedError(name);
        throw error;
    }
}

// class
export default class HttpSignatureProvider {
    // options schema
    static optionsSchema = {
        type:"object", required:["algorithm", "keyId", "key"], additionalProperties:false,
        properties:{
            algorithm:{type:"string", title:"Algorithm", minLength:1, enum:["ecdsa-p256-sha256", "hmac-sha256", ...Object.keys(ML_DSA_HTTP)],
                description:"The HTTP Message Signature algorithm supported by the remote verifier."},
            keyId:{type:"string", title:"Key ID", minLength:1, maxLength:256, pattern:"^[ -~]+(?![\\s\\S])",
                description:"The identifier registered with the remote verifier.",
                examples:["application-signing-key", "service-key-01"]},
            key:{type:"string", title:"Signing key", minLength:1, maxLength:4096, writeOnly:true,
                description:"Use standard Base64 without whitespace or PEM markers. ECDSA takes P-256 PKCS#8 DER, HMAC takes a shared secret of at least 32 bytes, and ML-DSA takes exactly a 32-byte private seed."}
        }
    };

    // methods
    static async validate({algorithm, keyId, key}) {
        // Decode only canonical Base64 and never infer an algorithm from the key.
        const symmetric = algorithm === "hmac-sha256";
        const mlDsa = Object.hasOwn(ML_DSA_HTTP, algorithm) ? ML_DSA_HTTP[algorithm] : null;
        if (!mlDsa && !symmetric && algorithm !== "ecdsa-p256-sha256") throw new TypeError("Unsupported HTTP Message Signature algorithm.");
        if (!key || !keyBase64.test(key)) throw new TypeError("HTTP Message Signature requires a standard Base64-encoded signing key.");
        const bytes = Uint8Array.from(atob(key), char => char.charCodeAt(0));
        try {
            // Import an operation-local signing key and check that Web Crypto returned the requested credential.
            if (symmetric && bytes.length < 32) throw new TypeError();
            if (mlDsa && bytes.length !== ML_DSA_SEED_LENGTH) throw new TypeError();
            const importedKey = mlDsa
                ? await importMlDsaSeed(bytes, mlDsa.name)
                : await crypto.subtle.importKey(symmetric ? "raw" : "pkcs8", bytes, symmetric ? hmac : ecdsa, false, ["sign"]);
            const matches = mlDsa ? importedKey.type === "private" && importedKey.algorithm.name === mlDsa.name : symmetric
                ? importedKey.type === "secret" && importedKey.algorithm.name === hmac.name && importedKey.algorithm.hash.name === hmac.hash
                : importedKey.type === "private" && importedKey.algorithm.name === ecdsa.name && importedKey.algorithm.namedCurve === ecdsa.namedCurve;
            if (!matches || importedKey.extractable !== false || importedKey.usages.length !== 1 || importedKey.usages[0] !== "sign") throw new TypeError();
            return {algorithm, keyId, key:importedKey};
        } catch (error) {
            if (error instanceof MlDsaUnsupportedError) throw error;
            if (mlDsa) throw new TypeError("HTTP Message Signature requires a valid 32-byte ML-DSA private seed.");
            throw new TypeError(symmetric ? "HTTP Message Signature requires a valid HMAC-SHA256 shared secret of at least 32 bytes."
                : "HTTP Message Signature requires a valid ECDSA P-256 PKCS#8 private key.");
        } finally { bytes.fill(0); }
    }

    static validateHeaders(headers) {
        // Check caller headers before native Request guards can silently discard browser-controlled fields.
        checkSignatureHeaders(headers, name => name === "accept-language" || name === "permissions-policy" ||
            name === "repr-digest" || name === "authentication-info" || name.startsWith("access-control-request-"));
    }

    static async fetch(request, {algorithm, keyId, key}, context) {
        // Sign the final Request before entering the guarded transport.
        const signed = await signRequest(request, key, keyId, context.check, algorithm);
        return context.fetch(signed);
    }
}
