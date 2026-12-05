import {nameSegment} from "./archive.js";
import {invalid, limits} from "./limits.js";

export function resourceId(technology, container, name) {
    // IDs are independent of ZIP paths; reserve a separate container segment for buckets.
    const scope = container === null ? "default" : "bucket:" + nameSegment(container);
    return technology + "/" + scope + "/" + nameSegment(name);
}

export function validName(name) {
    return typeof name === "string" && name.length <= limits.name;
}

export function identity(technology, name) {
    return {id: resourceId(technology, null, name), technology, container: null, name};
}

export function validateIdentity(resource) {
    invalid(resource && typeof resource.technology === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(resource.technology));
    invalid((resource.container === null || validName(resource.container)) && validName(resource.name));
    invalid(resource.id === resourceId(resource.technology, resource.container, resource.name), "Invalid backup resource identifier.");
}
