import JsonValidator from "../../json-validator.js";
import {isJsonValue, isRecord} from "../protocol.js";
import HttpBasicProvider from "./providers/http-basic.js";
import HttpBearerProvider from "./providers/http-bearer.js";
import HttpApiKeyProvider from "./providers/http-api-key.js";
import HttpAuthorizationProvider from "./providers/http-authorization.js";
import HttpSignatureProvider from "./providers/http-signature.js";
import HttpDigestProvider from "./providers/http-digest.js";

const providers = Object.freeze({
    httpBasic:{label:"HTTP Basic", icon:"x-vault-connection-http-basic", description:"Authenticate with a username and password.", implementation:HttpBasicProvider},
    httpBearer:{label:"HTTP Bearer", icon:"x-vault-connection-http-bearer", description:"Authenticate with a bearer token in the Authorization header.", implementation:HttpBearerProvider},
    httpApiKey:{label:"HTTP API key", icon:"x-vault-connection-http-api-key", description:"Authenticate with an API key in a custom request header.", implementation:HttpApiKeyProvider},
    httpAuthorization:{label:"HTTP Authorization", icon:"x-vault-connection-http-authorization", description:"Send a preconfigured credential using a custom Authorization scheme.", implementation:HttpAuthorizationProvider},
    httpSignature:{label:"HTTP Message Signature", icon:"x-vault-connection-http-signature", description:"Sign HTTP requests using ECDSA P-256/SHA-256, HMAC-SHA256, or ML-DSA.", implementation:HttpSignatureProvider},
    httpDigest:{label:"HTTP Digest", icon:"x-vault-connection-http-digest", description:"Authenticate bodyless GET and HEAD requests with SHA-256 Digest.", implementation:HttpDigestProvider}
});
const validator = new JsonValidator();

export function listProviders() {
    // Expose only declarative metadata. No document can mutate the registry's authoritative schemas.
    return Object.entries(providers).map(([id, {label, description, icon, implementation}]) =>
        ({id, label, description, icon, optionsSchema:structuredClone(implementation.optionsSchema)}));
}

export function getProvider(type) {
    if (typeof type !== "string" || !Object.hasOwn(providers, type)) throw new TypeError("Unknown Connection provider.");
    return providers[type].implementation;
}

export function checkData(provider, data) {
    // Do not surface schema diagnostics: they may include submitted secret values.
    if (!isRecord(data) || !isJsonValue(data) || !validator.validate(data, provider.optionsSchema).valid) {
        throw new TypeError("Connection configuration does not match the provider options schema.");
    }
}

export async function validateData(provider, data, check) {
    checkData(provider, data);
    // A provider can prepare an operation-local credential, which must never be serialized.
    check();
    try { return await provider.validate?.(data) ?? data; }
    finally { check(); }
}
