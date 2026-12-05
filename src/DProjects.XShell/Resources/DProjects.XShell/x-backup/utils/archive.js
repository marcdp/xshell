import {checkpoint, invalid, limits, pause, requireBackup} from "./limits.js";
import {stringBytes} from "./serialization.js";

const encodeText = new TextEncoder(), decodeText = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true});
const LOCAL = 0x04034b50, CENTRAL = 0x02014b50, END = 0x06054b50, UTF8 = 0x0800;
const table = Uint32Array.from({length: 256}, (_, index) => {
    for (let bit = 0; bit < 8; bit++) index = index & 1 ? 0xedb88320 ^ (index >>> 1) : index >>> 1;
    return index;
});

const chunkSize = 1024 * 1024;

async function crc32(bytes, signal) {
    // CRC is only a ZIP consistency check. Yield between large chunks so the Task can cancel.
    let crc = ~0;
    for (let at = 0; at < bytes.length;) {
        if (at) await pause();
        checkpoint(signal);
        const end = Math.min(at + chunkSize, bytes.length);
        for (; at < end; at++) crc = table[(crc ^ bytes[at]) & 255] ^ (crc >>> 8);
    }
    return ~crc >>> 0;
}

export function nameSegment(name) {
    // Encode every UTF-16 code unit; prefix also distinguishes an empty name.
    return "n" + Array.from(stringBytes(name), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function validPath(path) {
    return typeof path === "string" && path.length <= 4096 && path.split("/").every(part =>
        /^[a-z0-9_-][a-z0-9_.-]*$/.test(part) && !part.endsWith("."));
}

export function jsonBytes(value) {
    const bytes = encodeText.encode(JSON.stringify(value));
    requireBackup(bytes.length <= limits.json, "limit", "A JSON backup entry exceeds the size limit.");
    return bytes;
}

export function readJson(bytes) {
    invalid(bytes && bytes.length <= limits.json, "Missing or oversized JSON backup entry.");
    try { return JSON.parse(decodeText.decode(bytes)); }
    catch { invalid(false, "Malformed JSON backup entry."); }
}

function header(size, write) {
    // All ZIP metadata is little-endian.
    const bytes = new Uint8Array(size), view = new DataView(bytes.buffer);
    write((at, value) => view.setUint16(at, value, true), (at, value) => view.setUint32(at, value, true));
    return bytes;
}

async function transform(bytes, stream, max, signal, exact = false) {
    // Stop decompression as soon as actual output exceeds the validated declaration.
    let offset = 0, size = 0;
    const source = new ReadableStream({
        pull(controller) {
            checkpoint(signal);
            const end = Math.min(offset + (exact ? 16 : 64) * 1024, bytes.length);
            if (offset < end) controller.enqueue(bytes.subarray(offset, end));
            offset = end;
            if (offset === bytes.length) controller.close();
        }
    });
    const output = exact ? new Uint8Array(max) : null, chunks = [];
    const reader = source.pipeThrough(stream).getReader();
    const stop = () => { void reader.cancel().catch(() => {}); };
    signal?.addEventListener("abort", stop, {once: true});
    try {
        while (true) {
            checkpoint(signal);
            const {done, value} = await reader.read();
            checkpoint(signal);
            if (done) break;
            size += value.byteLength;
            invalid(size <= max, "ZIP expands beyond its allowed size.");
            if (output) output.set(value, size - value.byteLength);
            else chunks.push(value);
        }
    } finally {
        stop();
        signal?.removeEventListener("abort", stop);
        reader.releaseLock();
    }
    if (output) {
        invalid(size === max, "Corrupt backup archive entry.");
        return output;
    }
    const result = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) { result.set(chunk, at); at += chunk.length; }
    return result;
}

export function compressionAvailable(decoding = false) {
    try {
        const Stream = decoding ? globalThis.DecompressionStream : globalThis.CompressionStream;
        new Stream("deflate-raw");
        return true;
    } catch { return false; }
}

export async function writeZip(entries, signal, compression = "auto") {
    // Create a strict classic ZIP profile with no ZIP64, descriptors or extra fields.
    requireBackup(entries.size > 0 && entries.size <= limits.entries, "limit", "Too many backup archive entries.");
    const parts = [], directory = [];
    let offset = 0, centralSize = 0, total = 0;
    requireBackup(compression === "auto" || compression === "store", "compression", "Choose Auto or ZIP STORE compression.");
    const compress = compression === "auto" && compressionAvailable() && compressionAvailable(true);
    for (const [path, bytes] of entries) {
        checkpoint(signal);
        invalid(validPath(path), "Invalid backup archive path.");
        total += bytes.length;
        requireBackup(bytes.length <= limits.entry && total <= limits.expanded, "limit", "Backup exceeds the uncompressed size limit.");
        const packed = compress && bytes.length >= 128
            ? await transform(bytes, new CompressionStream("deflate-raw"), limits.entry + 65536, signal) : bytes;
        const payload = packed.length < bytes.length ? packed : bytes;
        const method = payload === bytes ? 0 : 8, crc = await crc32(bytes, signal), name = encodeText.encode(path);
        parts.push(header(30, (u16, u32) => {
            u32(0, LOCAL); u16(4, 20); u16(6, UTF8); u16(8, method); u16(12, 33);
            u32(14, crc); u32(18, payload.length); u32(22, bytes.length); u16(26, name.length);
        }), name, payload);
        directory.push(header(46, (u16, u32) => {
            u32(0, CENTRAL); u16(4, 20); u16(6, 20); u16(8, UTF8); u16(10, method); u16(14, 33);
            u32(16, crc); u32(20, payload.length); u32(24, bytes.length); u16(28, name.length); u32(42, offset);
        }), name);
        offset += 30 + name.length + payload.length;
        centralSize += 46 + name.length;
        requireBackup(offset + centralSize + 22 <= limits.zip, "limit", "Backup exceeds the compressed size limit.");
    }
    const end = header(22, (u16, u32) => {
        u32(0, END); u16(8, entries.size); u16(10, entries.size); u32(12, centralSize); u32(16, offset);
    });
    checkpoint(signal);
    return new Uint8Array(await new Blob([...parts, ...directory, end]).arrayBuffer());
}

export function openZip(bytes) {
    // Validate the entire central directory and every local header before inflating anything.
    const check = (condition, message = "Malformed or unsupported backup ZIP.") => invalid(condition, message);
    check(bytes.length >= 22 && bytes.length <= limits.zip);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = at => view.getUint16(at, true), u32 = at => view.getUint32(at, true);
    const end = bytes.length - 22;
    check(u32(end) === END && u32(end + 4) === 0 && u16(end + 20) === 0);
    const start = u32(end + 16), count = u16(end + 10);
    check(count > 0 && count <= limits.entries && count === u16(end + 8) && start + u32(end + 12) === end);
    const index = new Map();
    let local = 0, central = start, expanded = 0;
    for (let i = 0; i < count; i++) {
        check(central + 46 <= end && u32(central) === CENTRAL && u32(central + 42) === local);
        check(u16(central + 30) === 0 && u32(central + 32) === 0 && u32(central + 38) === 0);
        const flags = u16(central + 8), method = u16(central + 10), nameSize = u16(central + 28);
        const crc = u32(central + 16), packed = u32(central + 20), size = u32(central + 24);
        const name = bytes.subarray(central + 46, central + 46 + nameSize);
        const data = local + 30 + nameSize;
        check(nameSize <= 4096 && central + 46 + nameSize <= end && data + packed <= start);
        check((flags === UTF8 || flags === 0) && (method === 8 || (method === 0 && packed === size)));
        check(u32(local) === LOCAL && u16(local + 6) === flags && u16(local + 8) === method && u16(local + 28) === 0);
        check(u32(local + 14) === crc && u32(local + 18) === packed && u32(local + 22) === size && u16(local + 26) === nameSize);
        check(name.every((byte, j) => byte <= 127 && byte === bytes[local + 30 + j]));
        const path = decodeText.decode(name);
        check(validPath(path), "Unsafe backup archive path.");
        check(!index.has(path), "Duplicate backup archive entry.");
        expanded += size;
        check(size <= limits.entry && expanded <= limits.expanded, "ZIP exceeds the uncompressed size limit.");
        index.set(path, {data, packed, size, crc, method});
        local = data + packed;
        central += 46 + nameSize;
    }
    check(central === end && local === start);

    return {
        sizes: new Map(Array.from(index, ([path, {size}]) => [path, size])),
        async read(path, signal) {
            // Validate actual decompression length and CRC for each requested entry.
            checkpoint(signal);
            const entry = index.get(path);
            check(entry);
            const packed = bytes.subarray(entry.data, entry.data + entry.packed);
            let result = packed;
            if (entry.method === 8) {
                requireBackup(compressionAvailable(true), "compression-unavailable",
                    "This backup uses ZIP DEFLATE, which this browser cannot read.");
                try { result = await transform(packed, new DecompressionStream("deflate-raw"), entry.size, signal, true); }
                catch (error) {
                    checkpoint(signal);
                    if (error.code === "invalid") throw error;
                    check(false, "Malformed compressed backup entry.");
                }
            }
            check(result.length === entry.size && await crc32(result, signal) === entry.crc, "Corrupt backup archive entry.");
            checkpoint(signal);
            return result;
        }
    };
}
