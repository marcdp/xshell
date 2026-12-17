import {checkResourceName, isJsonValue, isRecord, record, resourceOptionSpecs, expectedRecordFields, checkExpectedRecord} from "../resources/protocol.js";
import {checkData, getProvider} from "./registry.js";
import {normalizeRealm, requestTarget} from "./realm.js";

const metadata = ["label", "description"];
const credentials = ["realm", "authType", "authInfo"];
const expectedError = "Connection preconditions require an expected UUID and positive safe integer revision.";

function checkOptions(value, required, optional = []) {
    // Validate before reading field values, including data that structured cloning would drop.
    if (!record(value, required, optional) || !isJsonValue(value)) throw new TypeError("Invalid Connection options.");
}

function checkMetadata(value) {
    if (metadata.some(field => Object.hasOwn(value, field) && typeof value[field] !== "string")) {
        throw new TypeError("Connection label and description must be strings.");
    }
}

function checkDefinition(value, validator) {
    normalizeRealm(value.realm);
    checkData(getProvider(value.authType), value.authInfo, validator);
}

export function checkConnectionArguments(method, args, validator) {
    // Network tests admit locally in the worker at each protected boundary.
    if (method === "connections.fetch" || !method.startsWith("connections.")) return;
    if (method === "connections.test") {
        const [options] = args;
        if (args.length !== 1) throw new TypeError("Invalid Connection test arguments.");
        if (isRecord(options) && Object.hasOwn(options, "name")) {
            checkOptions(options, ["name"], ["url", ...expectedRecordFields]);
            checkResourceName(options.name, "Connection");
            checkExpectedRecord(options, expectedError);
        } else {
            checkOptions(options, credentials, ["url"]);
            checkDefinition(options, validator);
        }
        if (Object.hasOwn(options, "url")) requestTarget(options.url);
        return;
    }

    // Resolve every record operation within its bound Account.
    const list = method === "connections.list";
    const create = method === "connections.create";
    const update = method === "connections.update";
    if (!Object.hasOwn(resourceOptionSpecs, method)) return;
    const [index, fields = []] = resourceOptionSpecs[method];
    if (args.length !== index + 1) throw new TypeError("Invalid Connection request arguments.");
    if (!list) checkResourceName(args[0], "Connection");
    const options = args[index];
    checkOptions(options, create ? credentials : [], fields);
    if (create) {
        checkMetadata(options);
        checkDefinition(options, validator);
    }
    if (update) {
        const changes = args[1];
        checkOptions(changes, [], [...metadata, "authInfo"]);
        checkMetadata(changes);
        if (Object.hasOwn(changes, "authInfo") && !isRecord(changes.authInfo)) {
            throw new TypeError("Invalid Connection configuration.");
        }
    }
    return {expected:checkExpectedRecord(options, expectedError)};
}
