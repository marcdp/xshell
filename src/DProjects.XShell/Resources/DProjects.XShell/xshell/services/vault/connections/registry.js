import JsonValidator from "../../json-validator.js";
import {isJsonValue, isRecord} from "../protocol.js";
import HttpBasicProvider from "./providers/http-basic.js";
import HttpBearerProvider from "./providers/http-bearer.js";
import HttpApiKeyProvider from "./providers/http-api-key.js";

const providers = Object.freeze({
    httpBasic:{label:"HTTP Basic", description:"Authenticate with a username and password.", implementation:HttpBasicProvider},
    httpBearer:{label:"HTTP Bearer", description:"Authenticate with a bearer token in the Authorization header.", implementation:HttpBearerProvider},
    httpApiKey:{label:"HTTP API key", description:"Authenticate with an API key in a custom request header.", implementation:HttpApiKeyProvider}
});
const validator = new JsonValidator();

export function listProviders() {
    // Expose only declarative metadata. No document can mutate the registry's authoritative schemas.
    return Object.entries(providers).map(([id, {label, description, implementation}]) =>
        ({id, label, description, optionsSchema:structuredClone(implementation.optionsSchema)}));
}

export function getProvider(type) {
    if (typeof type !== "string" || !Object.hasOwn(providers, type)) throw new TypeError("Unknown Connection provider.");
    return providers[type].implementation;
}

export function validateData(provider, data) {
    // Do not surface schema diagnostics: they may include submitted secret values.
    if (!isRecord(data) || !isJsonValue(data) || !validator.validate(data, provider.optionsSchema).valid) {
        throw new TypeError("Connection configuration does not match the provider options schema.");
    }
    provider.validate?.(data);
    return data;
}
