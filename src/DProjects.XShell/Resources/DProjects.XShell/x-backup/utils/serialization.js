import {encode, measure, reader} from "./cbor.js";
import {checkpoint, invalid, limits, pause, requireBackup} from "./limits.js";

// Profile 1 stores each record as [root, nodes]. One-element tokens refer to the node table.
const OBJECT = 0, ARRAY = 1, DATE = 2, BUFFER = 3, VIEW = 4, MAP = 5, SET = 6, REGEXP = 7, BLOB = 8, FILE = 9;
const views = ["DataView", "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array",
    "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array", "Float16Array"];
const prototypes = new Map(views.flatMap((name, i) => globalThis[name] ? [[globalThis[name].prototype, i]] : []));
const bytes = value => value instanceof Uint8Array;

export function stringBytes(value) {
    // UTF-16BE byte strings preserve even isolated surrogate code units.
    const result = new Uint8Array(value.length * 2);
    const view = new DataView(result.buffer);
    for (let i = 0; i < value.length; i++) view.setUint16(i * 2, value.charCodeAt(i));
    return result;
}

function readString(value) {
    invalid(bytes(value) && value.length % 2 === 0, "Invalid string in backup payload.");
    const view = new DataView(value.buffer, value.byteOffset, value.byteLength);
    const chunks = [];
    for (let i = 0; i < value.length; i += 8192) {
        const units = [];
        for (let j = i; j < Math.min(i + 8192, value.length); j += 2) units.push(view.getUint16(j));
        chunks.push(String.fromCharCode(...units));
    }
    return chunks.join("");
}

export function newBudget() {
    return {atoms: 0, records: 0, bytes: 0, graphNodes: 0, graphEntries: 0, arraySlots: 0, bigintDigits: 0};
}

function chargeGraph(budget, kind, amount) {
    // Declared array capacity and graph allocation cost are independent of compressed or serialized size.
    requireBackup((budget[kind] += amount) <= limits[kind], "limit", "Backup contains too many reconstructed graph items.");
}

export function prepareRecord(key, value, budget) {
    // Flatten object identity synchronously while the database cursor is active.
    const table = [], seen = new Map();
    let visits = 0;
    const charge = size => {
        budget.bytes += size;
        requireBackup(budget.bytes <= limits.expanded, "limit", "Backup data exceeds the uncompressed size limit.");
    };
    function text(value) {
        charge(value.length * 2);
        return stringBytes(value);
    }
    function visit(item, depth) {
        charge(1);
        requireBackup(++visits <= limits.recordAtoms, "limit", "Stored record graph is too complex.");
        requireBackup(depth <= limits.graphDepth && table.length < limits.atoms, "limit", "Stored object graph is too complex.");
        if (item === null || item === undefined || ["number", "boolean"].includes(typeof item)) return item;
        if (typeof item === "string") return text(item);
        if (typeof item === "bigint") {
            const decimal = String(item);
            requireBackup(decimal.length <= 16_384, "limit", "Stored BigInt is too large.");
            chargeGraph(budget, "bigintDigits", decimal.length);
            return [null, text(decimal)];
        }
        requireBackup(typeof item === "object", "unsupported-value", "A stored value has an unsupported structured-clone type.");
        if (seen.has(item)) return [seen.get(item)];

        const id = table.length, prototype = Object.getPrototypeOf(item);
        chargeGraph(budget, "graphNodes", 1);
        seen.set(item, id);
        table.push(null);
        const child = next => visit(next, depth + 1);
        const entries = () => {
            const keys = Object.keys(item);
            chargeGraph(budget, "graphEntries", keys.length);
            return keys.map(name => [text(name), child(item[name])]);
        };
        let node;
        if (prototype === Object.prototype || prototype === null) node = [OBJECT, entries()];
        else if (prototype === Array.prototype) {
            // IndexedDB preserves sparse arrays, including their declared length.
            requireBackup(item.length <= limits.atoms, "limit", "Stored array length exceeds the backup limit.");
            chargeGraph(budget, "arraySlots", item.length);
            node = [ARRAY, item.length, entries()];
        } else if (prototype === Date.prototype) node = [DATE, item.getTime()];
        else if (prototype === ArrayBuffer.prototype && !item.resizable) {
            charge(item.byteLength);
            node = [BUFFER, new Uint8Array(item)];
        } else if (prototypes.has(prototype)) {
            node = [VIEW, prototypes.get(prototype), child(item.buffer), item.byteOffset, item instanceof DataView ? item.byteLength : item.length];
        } else if (prototype === Map.prototype || prototype === Set.prototype) {
            chargeGraph(budget, "graphEntries", item.size);
            node = prototype === Map.prototype ? [MAP, Array.from(item, ([k, v]) => [child(k), child(v)])] : [SET, Array.from(item, child)];
        }
        else if (prototype === RegExp.prototype) {
            requireBackup(item.source.length <= 65_536, "limit", "Stored regular expression is too large.");
            node = [REGEXP, text(item.source), text(item.flags)];
        }
        else if (globalThis.File && prototype === File.prototype) {
            charge(item.size);
            node = [FILE, item, text(item.type), text(item.name), item.lastModified];
        } else if (globalThis.Blob && prototype === Blob.prototype) {
            charge(item.size);
            node = [BLOB, item, text(item.type)];
        } else {
            // Do not extract CryptoKeys, handles, host objects or other non-portable values.
            requireBackup(false, "unsupported-value", "A stored value has an unsupported structured-clone type (for example a CryptoKey or filesystem handle).");
        }
        table[id] = node;
        return [id];
    }

    requireBackup(++budget.records <= limits.records, "limit", "Backup contains too many records.");
    const prior = budget.bytes;
    const wire = [visit({key, value}, 0), table];
    const start = budget.atoms;
    const size = measure(wire, budget);
    requireBackup(budget.atoms - start <= limits.recordAtoms, "limit", "Stored record contains too many serialized items.");
    budget.bytes = prior + size;
    requireBackup(budget.bytes <= limits.expanded && size <= limits.entry, "limit", "Backup data exceeds the uncompressed size limit.");
    return {wire, size};
}

export async function encodeRecords(prepared, signal) {
    // Encode a CBOR sequence (one graph per IndexedDB record) into one bounded ZIP entry.
    const size = prepared.reduce((sum, record) => sum + record.size, 0);
    requireBackup(size <= limits.entry, "limit", "An object store exceeds the backup entry size limit.");
    const result = new Uint8Array(size);
    let at = 0;
    for (let i = 0; i < prepared.length; i++) {
        checkpoint(signal);
        if (i && i % 256 === 0) await pause();
        const {wire, size} = prepared[i];
        await encode(wire, size, result.subarray(at, at + size), signal);
        at += size;
    }
    checkpoint(signal);
    return result;
}

function restoreGraph(wire, budget) {
    // Rebuild graph identity before filling mutable containers. Each node is visited at most once.
    const tuple = (item, count) => Array.isArray(item) && item.length === count;
    const integer = (item, max) => Number.isSafeInteger(item) && item >= 0 && item <= max;
    invalid(tuple(wire, 2) && Array.isArray(wire[1]), "Invalid serialized record graph.");
    const [root, table] = wire, nodes = new Map();
    chargeGraph(budget, "graphNodes", table.length);

    function token(item, depth) {
        invalid(depth <= limits.graphDepth, "Serialized object graph is too deep.");
        if (bytes(item)) return readString(item);
        if (!Array.isArray(item)) return item;
        if (tuple(item, 2) && item[0] === null) {
            invalid(bytes(item[1]) && item[1].length <= 32_768);
            chargeGraph(budget, "bigintDigits", item[1].length / 2);
            const decimal = readString(item[1]);
            invalid(/^(?:0|-?[1-9][0-9]*)$/.test(decimal), "Invalid serialized BigInt.");
            return BigInt(decimal);
        }

        invalid(tuple(item, 1) && integer(item[0], table.length - 1), "Invalid serialized object reference.");
        const id = item[0];
        if (nodes.has(id)) return nodes.get(id);
        const node = table[id];
        invalid(Array.isArray(node));
        const set = value => { nodes.set(id, value); return value; };
        const child = value => token(value, depth + 1);
        switch (node[0]) {
            case OBJECT:
            case ARRAY: {
                const array = node[0] === ARRAY;
                invalid(tuple(node, array ? 3 : 2) && (!array || integer(node[1], limits.atoms)));
                if (array) chargeGraph(budget, "arraySlots", node[1]);
                const entries = node[array ? 2 : 1];
                invalid(Array.isArray(entries));
                chargeGraph(budget, "graphEntries", entries.length);
                const value = set(array ? new Array(node[1]) : {});
                for (const entry of entries) {
                    invalid(tuple(entry, 2));
                    const name = readString(entry[0]);
                    invalid(!Object.hasOwn(value, name) && (!array || !/^(?:0|[1-9][0-9]*)$/.test(name) ||
                        Number(name) >= 0xffffffff || Number(name) < node[1]));
                    Object.defineProperty(value, name, {value: child(entry[1]), enumerable: true, writable: true, configurable: true});
                }
                return value;
            }
            case DATE:
                invalid(tuple(node, 2) && typeof node[1] === "number");
                invalid(Number.isNaN(node[1]) || (Number.isInteger(node[1]) && Math.abs(node[1]) <= 8.64e15));
                return set(new Date(node[1]));
            case BUFFER:
                invalid(tuple(node, 2) && bytes(node[1]));
                return set(node[1].slice().buffer);
            case VIEW: {
                invalid(tuple(node, 5) && integer(node[1], views.length - 1) && tuple(node[2], 1));
                const bufferNode = table[node[2][0]];
                invalid(integer(node[2][0], table.length - 1) && Array.isArray(bufferNode) && bufferNode[0] === BUFFER);
                const buffer = child(node[2]), Type = globalThis[views[node[1]]];
                requireBackup(Type, "unsupported-value", "The browser cannot restore a serialized typed array.");
                const width = Type.BYTES_PER_ELEMENT || 1;
                invalid(integer(node[3], buffer.byteLength) && node[3] % width === 0 &&
                    integer(node[4], Math.floor((buffer.byteLength - node[3]) / width)));
                return set(new Type(buffer, node[3], node[4]));
            }
            case MAP: {
                invalid(tuple(node, 2) && Array.isArray(node[1]));
                chargeGraph(budget, "graphEntries", node[1].length);
                const map = set(new Map());
                for (const entry of node[1]) {
                    invalid(tuple(entry, 2));
                    const key = child(entry[0]);
                    invalid(!map.has(key));
                    map.set(key, child(entry[1]));
                }
                return map;
            }
            case SET: {
                invalid(tuple(node, 2) && Array.isArray(node[1]));
                chargeGraph(budget, "graphEntries", node[1].length);
                const setValue = set(new Set());
                for (const entry of node[1]) {
                    const value = child(entry);
                    invalid(!setValue.has(value));
                    setValue.add(value);
                }
                return setValue;
            }
            case REGEXP: {
                invalid(tuple(node, 3) && bytes(node[1]) && node[1].length <= 131_072 && bytes(node[2]) && node[2].length <= 16);
                try { return set(new RegExp(readString(node[1]), readString(node[2]))); }
                catch { invalid(false, "Invalid or unsupported regular expression in backup."); }
                break;
            }
            case BLOB:
            case FILE: {
                const file = node[0] === FILE;
                invalid(tuple(node, file ? 5 : 3) && bytes(node[1]));
                const type = readString(node[2]);
                let value;
                if (file) {
                    requireBackup(globalThis.File, "unsupported-value", "The browser cannot restore File objects.");
                    const name = readString(node[3]);
                    invalid(Number.isInteger(node[4]));
                    value = new File([node[1]], name, {type, lastModified: node[4]});
                    invalid(value.name === name && value.lastModified === node[4]);
                } else value = new Blob([node[1]], {type});
                invalid(value.type === type);
                return set(value);
            }
            default:
                invalid(false, "Unknown serialized object type.");
        }
    }

    const result = token(root, 0);
    invalid(nodes.size === table.length && result && Object.getPrototypeOf(result) === Object.prototype &&
        Object.keys(result).length === 2 && Object.hasOwn(result, "key") && Object.hasOwn(result, "value"), "Invalid serialized record.");
    return result;
}

export async function decodeRecords(payload, count, budget, signal) {
    // Reject trailing data, malformed graphs and totals inconsistent with the manifest.
    invalid(Number.isSafeInteger(count) && count >= 0 && count <= limits.records - budget.records && count <= payload.length);
    budget.records += count;
    const stream = reader(payload, budget), records = [];
    let lastOffset = 0, lastItems = budget.atoms;
    if (payload.length >= 256 * 1024) await pause();
    for (let i = 0; i < count; i++) {
        checkpoint(signal);
        if (i && (i % 256 === 0 || stream.offset - lastOffset >= 256 * 1024 || budget.atoms - lastItems >= 8192)) {
            await pause();
            checkpoint(signal);
            lastOffset = stream.offset;
            lastItems = budget.atoms;
        }
        records.push(restoreGraph(stream.read(), budget));
    }
    checkpoint(signal);
    invalid(stream.done, "Stored record count does not match the payload.");
    return records;
}
