import {checkpoint, invalid, limits, requireBackup} from "./limits.js";

export function measure(item, budget) {
    // Count CBOR bytes and items before allocating or asynchronously reading a Blob.
    requireBackup(++budget.atoms <= limits.atoms, "limit", "Backup contains too many serialized items.");
    if (item === null || item === undefined || typeof item === "boolean") return 1;
    const size = typeof item === "number" ? item : item instanceof Blob ? item.size : item.length;
    const header = Number.isInteger(size) && size >= 0 && size <= 0xffffffff && !Object.is(size, -0)
        ? size < 24 ? 1 : size < 256 ? 2 : size < 65536 ? 3 : 5 : 9;
    if (typeof item === "number") return header;
    if (!Array.isArray(item)) return header + size;
    return item.reduce((total, child) => total + measure(child, budget), header);
}

export async function encode(item, size, target, signal) {
    // Write only the RFC 8949 types used by the profile; arrays are definite-length.
    const view = new DataView(target.buffer, target.byteOffset, target.byteLength);
    let at = 0;
    function header(major, value) {
        if (value < 24) target[at++] = major | value;
        else if (value < 256) { target[at++] = major | 24; target[at++] = value; }
        else if (value < 65536) { target[at++] = major | 25; view.setUint16(at, value); at += 2; }
        else { target[at++] = major | 26; view.setUint32(at, value); at += 4; }
    }
    function write(value) {
        if (value === null || value === undefined || typeof value === "boolean") {
            target[at++] = value === null ? 0xf6 : value === undefined ? 0xf7 : value ? 0xf5 : 0xf4;
        } else if (typeof value === "number") {
            if (Number.isInteger(value) && value >= 0 && value <= 0xffffffff && !Object.is(value, -0)) header(0, value);
            else { target[at++] = 0xfb; view.setFloat64(at, value); at += 8; }
        } else if (Array.isArray(value)) {
            header(0x80, value.length);
            for (const child of value) write(child);
        } else if (value instanceof Blob) {
            // Reserve the byte range now; Blob reads are done only after the IndexedDB transaction.
            header(0x40, value.size);
            pending.push([value, at]);
            at += value.size;
        } else {
            header(0x40, value.length);
            target.set(value, at);
            at += value.length;
        }
    }

    const pending = [];
    write(item);
    invalid(at === size, "Serialized size mismatch.");
    for (const [blob, offset] of pending) {
        checkpoint(signal);
        const content = new Uint8Array(await blob.arrayBuffer());
        invalid(content.length === blob.size, "Stored Blob size changed while being read.");
        target.set(content, offset);
    }
    return target;
}

export function reader(bytes, budget) {
    // Bound nesting, allocations and input consumption before reading each item.
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 0, start = budget.atoms;
    const check = condition => invalid(condition, "Invalid CBOR backup payload.");
    function take(size) {
        check(size <= bytes.length - at);
        at += size;
        return at - size;
    }
    function read(depth = 0) {
        check(depth <= 12);
        requireBackup(++budget.atoms <= limits.atoms && budget.atoms - start <= limits.recordAtoms,
            "limit", "Backup contains too many serialized items.");
        const type = bytes[take(1)];
        if (type === 0xf4) return false;
        if (type === 0xf5) return true;
        if (type === 0xf6) return null;
        if (type === 0xf7) return undefined;
        if (type === 0xfb) return view.getFloat64(take(8));
        const major = type >> 5, extra = type & 31;
        check((major === 0 || major === 2 || major === 4) && extra <= 26);
        const length = extra < 24 ? extra : extra === 24 ? bytes[take(1)] :
            extra === 25 ? view.getUint16(take(2)) : view.getUint32(take(4));
        if (major === 0) return length;
        if (major === 2) {
            const start = take(length);
            return bytes.subarray(start, at);
        }
        check(length <= bytes.length - at);
        requireBackup(length <= Math.min(limits.atoms - budget.atoms, limits.recordAtoms - (budget.atoms - start)),
            "limit", "Backup contains too many serialized items.");
        const result = [];
        for (let i = 0; i < length; i++) result.push(read(depth + 1));
        return result;
    }

    return {read() { start = budget.atoms; return read(); }, get offset() { return at; }, get done() { return at === bytes.length; }};
}
