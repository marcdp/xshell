import {checkIdentityId, isJsonValue, isRecord, record} from "../protocol.js";
import {validIdentityId, validRevision} from "../../identities/metadata.js";
import {checkData, getProvider} from "./registry.js";
import {normalizeRealm, requestTarget} from "./realm.js";

const metadata = ["label", "description"];
const credentials = ["realm", "authType", "authInfo"];
const preconditions = ["expectedId", "expectedRevision"];

function checkOptions(value, required, optional = []) {
    // Validate before reading field values, including data that structured cloning would drop.
    if (!record(value, required, optional) || !isJsonValue(value)) throw new TypeError("Invalid Connection options.");
}

function checkMetadata(value) {
    if (metadata.some(field => Object.hasOwn(value, field) && typeof value[field] !== "string")) {
        throw new TypeError("Connection label and description must be strings.");
    }
}

function checkDefinition(value) {
    normalizeRealm(value.realm);
    checkData(getProvider(value.authType), value.authInfo);
}

function checkName(value) {
    if (typeof value !== "string" || !value.trim()) throw new TypeError("Connection name must be a non-empty string.");
}

function checkExpected(value) {
    // Both fields are required for an expected-record check.
    if (preconditions.every(field => !Object.hasOwn(value, field))) return;
    const {expectedId, expectedRevision} = value;
    if (!validIdentityId(expectedId) || !validRevision(expectedRevision)) {
        throw new TypeError("Connection preconditions require an expected UUID and positive safe integer revision.");
    }
    return {expectedId, expectedRevision};
}

export function checkConnectionArguments(method, args) {
    // Network tests admit locally in the worker at each protected boundary.
    if (method === "connections.fetch" || !method.startsWith("connections.")) return;
    if (method === "connections.listProviders") {
        if (args.length) throw new TypeError("Connection provider discovery takes no arguments.");
        return;
    }
    if (method === "connections.test") {
        const [options] = args;
        if (args.length !== 1) throw new TypeError("Invalid Connection test arguments.");
        if (isRecord(options) && Object.hasOwn(options, "name")) {
            checkOptions(options, ["identityId", "name"], ["url", ...preconditions]);
            checkName(options.name);
            checkExpected(options);
        } else {
            checkOptions(options, ["identityId", ...credentials], ["url"]);
            checkDefinition(options);
        }
        checkIdentityId(options.identityId);
        if (Object.hasOwn(options, "url")) requestTarget(options.url);
        return;
    }

    // Management always has exactly one scope, with all-owner access available only for inventory.
    const list = method === "connections.list";
    const create = method === "connections.create";
    const update = method === "connections.update";
    const remove = method === "connections.remove";
    const index = list ? 0 : update ? 2 : 1;
    if (args.length !== index + 1) throw new TypeError("Invalid Connection request arguments.");
    if (!list) checkName(args[0]);
    const options = args[index];
    if (list && record(options, ["all"])) {
        checkOptions(options, ["all"]);
        if (options.all !== true) throw new TypeError("Connection inventory requires an Identity UUID or all:true.");
        return {all:true};
    }
    checkOptions(options, create ? ["identityId", ...credentials] : ["identityId"],
        create ? metadata : update || remove ? preconditions : []);
    const identityId = checkIdentityId(options.identityId);
    if (create) {
        checkMetadata(options);
        checkDefinition(options);
    }
    if (update) {
        const changes = args[1];
        checkOptions(changes, [], [...metadata, "authInfo"]);
        checkMetadata(changes);
        if (Object.hasOwn(changes, "authInfo") && !isRecord(changes.authInfo)) {
            throw new TypeError("Invalid Connection configuration.");
        }
    }
    return {identityId, expected:checkExpected(options)};
}
