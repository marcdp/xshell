import {checkSignatureHeaders, signRequest} from "../../../../utils/http-signature.js";

const algorithm = {name:"ECDSA", namedCurve:"P-256"};
const pkcs8Base64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=)?(?![\s\S])/;

// class
export default class HttpSignatureProvider {
    // options schema
    static optionsSchema = {
        type:"object", required:["keyId", "privateKey"], additionalProperties:false,
        properties:{
            keyId:{type:"string", title:"Key ID", minLength:1, maxLength:256, pattern:"^[ -~]+(?![\\s\\S])",
                description:"Identifier registered with the remote verifier for the matching public key.",
                examples:["application-signing-key", "service-key-01"]},
            privateKey:{type:"string", title:"Private key", minLength:1, maxLength:4096, writeOnly:true,
                description:"Enter an ECDSA P-256 private key in PKCS#8 DER using standard Base64, without PEM markers or line breaks. Register the corresponding public key with the remote verifier."}
        }
    };

    // methods
    static async validate({keyId, privateKey}) {
        // Check the encoding and import an operation-local, non-extractable signing key.
        if (!pkcs8Base64.test(privateKey)) throw new TypeError("HTTP Message Signature requires a Base64-encoded PKCS#8 private key.");
        const bytes = Uint8Array.from(atob(privateKey), char => char.charCodeAt(0));
        try {
            const key = await crypto.subtle.importKey("pkcs8", bytes, algorithm, false, ["sign"]);
            if (key.type !== "private" || key.extractable || key.algorithm.name !== algorithm.name ||
                key.algorithm.namedCurve !== algorithm.namedCurve || key.usages.length !== 1 || key.usages[0] !== "sign") {
                throw new TypeError();
            }
            return {keyId, privateKey:key};
        } catch { throw new TypeError("HTTP Message Signature requires a valid ECDSA P-256 PKCS#8 private key."); }
        finally { bytes.fill(0); }
    }

    static validateHeaders(headers) {
        // Check caller headers before native Request guards can silently discard browser-controlled fields.
        checkSignatureHeaders(headers, name => name === "accept-language" || name === "permissions-policy" ||
            name === "repr-digest" || name === "authentication-info" || name.startsWith("access-control-request-"));
    }

    static async fetch(request, {keyId, privateKey}, context) {
        // Sign the final Request before entering the guarded transport.
        const signed = await signRequest(request, privateKey, keyId, context.check);
        return context.fetch(signed);
    }
}
