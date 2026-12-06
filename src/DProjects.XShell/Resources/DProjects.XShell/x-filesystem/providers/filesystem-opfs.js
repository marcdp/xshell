
import Filesystem, {EntryType, GetModes, checkAbort, joinPath, matchesPattern, parentPath, pathName, validatePath} from "./filesystem.js";

// constants
const READONLY_FLAG = 1;


const MIME_TYPES = Object.freeze({
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    svg: "image/svg+xml",
    webp: "image/webp",
    pdf: "application/pdf",
    txt: "text/plain",
    json: "application/json",
    mp4: "video/mp4",
    webm: "video/webm",
    mp3: "audio/mpeg",
    wav: "audio/wav"
});

// class
export default class FilesystemOpfs extends Filesystem {

    // options definition
    static optionsDefinition = {
        schema: {
            type: "object",
            properties: {
                isReadonly: {type: "boolean", title: "Read only", default: false}
            },
            additionalProperties: false
        },

        parseUrl(url) {
            // Accept the existing local forms and deserialize their option-free identity.
            if (url !== "opfs" && url !== "opfs:") throw new TypeError(`Unsupported OPFS filesystem URL: ${url}`);
            return {};
        },

        getUrl(options) {
            // The profile directory is not part of the canonical identity.
            void options;
            return "opfs:";
        }
    };

    // fields
    #basePath;
    #profileId;
    #storageNames;
    #rootPromise;

    // ctor
    constructor({config, profiles, resolver}, options = {}) {
        // Bind to the admitted runtime rather than the mutable selection for future tabs.
        super(options);
        this.#basePath = config.app.basePath ?? "";
        this.#profileId = profiles.current.id;
        this.#storageNames = resolver.resolve(`esm:${config.xshell.assets.path}/utils/storage-names.js`).url;
    }


    // methods
    async getEntry(path, { signal } = {}) {
        validatePath(path);
        checkAbort(signal);
        if (path === "/") {
            return this.#snapshot(path, await this.#root(signal), signal);
        }
        try {
            const parent = await this.#directory(parentPath(path), { signal });
            if (!parent) return null;
            const name = pathName(path);
            let handle;
            try {
                handle = await parent.getFileHandle(name);
            } catch (error) {
                if (!this.#isNotFound(error)) throw error;
                handle = await parent.getDirectoryHandle(name);
            }
            return this.#snapshot(path, handle, signal);
        } catch (error) {
            if (this.#isNotFound(error)) return null;
            throw error;
        }
    }

    async *getEntries(path, { mode = GetModes.All, pattern = null, signal } = {}) {
        validatePath(path);
        checkAbort(signal);
        if (!Object.values(GetModes).includes(mode)) {
            throw new RangeError(`Invalid entries mode: ${mode}`);
        }
        if (pattern !== null && typeof pattern !== "string") {
            throw new TypeError("pattern must be a string or null");
        }

        let directory;
        try {
            directory = await this.#directory(path, { signal });
        } catch (error) {
            if (!this.#isNotFound(error)) throw error;
            const entry = await this.getEntry(path, { signal });
            throw new Error(entry ? `Not a directory: ${path}` : `Path not found: ${path}`);
        }

        // A missing physical directory presents an empty logical root in read-only mode.
        if (!directory) return;
        const walk = async function* (owner, currentDirectory, currentPath) {
            checkAbort(signal);
            const children = [];
            for await (const [name, handle] of currentDirectory.entries()) {
                checkAbort(signal);
                children.push([name, handle]);
            }
            children.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
            for (const [name, handle] of children) {
                checkAbort(signal);
                const childPath = joinPath(currentPath, name);
                const isFile = handle.kind === "file";
                if ((mode !== GetModes.Files || isFile) &&
                    (mode !== GetModes.Directories || !isFile) &&
                    matchesPattern(name, pattern)) {
                    yield await owner.#snapshot(childPath, handle, signal);
                }
                if (mode === GetModes.Descendants && !isFile) {
                    yield* walk(owner, handle, childPath);
                }
            }
        };
        yield* walk(this, directory, path);
    }

    async loadReadStream(path, { offset = 0, length = -1, signal } = {}) {
        validatePath(path);
        checkAbort(signal);
        if (!Number.isSafeInteger(offset) || offset < 0 ||
            !Number.isSafeInteger(length) || length < -1) {
            throw new RangeError("Invalid read range");
        }
        const handle = await this.#file(path, { signal });
        const file = await handle.getFile();
        checkAbort(signal);
        const start = Math.min(offset, file.size);
        const end = length === -1 ? file.size : Math.min(file.size, start + length);
        return file.slice(start, end).stream();
    }

    async getReadUrl(path, { contentType = null, signal } = {}) {
        validatePath(path);
        checkAbort(signal);
        const handle = await this.#file(path, { signal });
        const file = await handle.getFile();
        checkAbort(signal);
        const extension = pathName(path).split(".").pop().toLowerCase();
        const mimeType = contentType || MIME_TYPES[extension] || "application/octet-stream";
        // File.slice creates a Blob view with the required MIME type.
        const blob = file.slice(0, file.size, mimeType);
        const url = URL.createObjectURL(blob);
        let disposed = false;
        return {
            url,
            expiresAt: null,
            dispose() {
                if (disposed) return;
                disposed = true;
                URL.revokeObjectURL(url);
            }
        };
    }

    // LEVEL 2: provider mutation primitives
    async saveFile(path, data, { append = false, signal } = {}) {
        validatePath(path);
        this._ensureWritable();
        checkAbort(signal);
        if (path === "/") throw new Error("Cannot write to the filesystem root");

        const isStream = data && typeof data.getReader === "function";
        const isValid = typeof data === "string" ||
            (typeof Blob !== "undefined" && data instanceof Blob) ||
            data instanceof ArrayBuffer || ArrayBuffer.isView(data) || isStream;
        if (!isValid) {
            throw new TypeError("File data must be a string, Blob, ArrayBuffer, typed array, or ReadableStream");
        }

        const handle = await this.#file(path, { create: true, signal });
        checkAbort(signal);
        const writable = await handle.createWritable({ keepExistingData: append });
        let reader = null;
        let abortReader = null;
        try {
            if (append) {
                const file = await handle.getFile();
                await writable.seek(file.size);
            }
            if (isStream) {
                reader = data.getReader();
                abortReader = () => { void reader.cancel(signal?.reason).catch(() => {}); };
                signal?.addEventListener("abort", abortReader, { once: true });
                while (true) {
                    checkAbort(signal);
                    const { done, value } = await reader.read();
                    checkAbort(signal);
                    if (done) break;
                    if (!(typeof value === "string" ||
                          (typeof Blob !== "undefined" && value instanceof Blob) ||
                          value instanceof ArrayBuffer || ArrayBuffer.isView(value))) {
                        throw new TypeError("ReadableStream must yield binary data, Blob, or strings");
                    }
                    await writable.write(value);
                }
            } else {
                await writable.write(data);
            }
            checkAbort(signal);
            await writable.close();
        } catch (error) {
            try { await writable.abort(); } catch { /* best effort */ }
            throw error;
        } finally {
            if (abortReader) signal?.removeEventListener("abort", abortReader);
            if (reader) reader.releaseLock();
        }
        return this.#snapshot(path, handle, signal);
    }

    async createDirectory(path, { signal } = {}) {
        validatePath(path);
        this._ensureWritable();
        checkAbort(signal);
        const directory = await this.#directory(path, { create: true, signal });
        return this.#snapshot(path, directory, signal);
    }

    async delete(path, { signal } = {}) {
        validatePath(path);
        this._ensureWritable();
        checkAbort(signal);
        if (path === "/") return; // never delete the physical profile directory
        try {
            const parent = await this.#directory(parentPath(path), { signal });
            checkAbort(signal);
            await parent.removeEntry(pathName(path), { recursive: true });
        } catch (error) {
            if (!this.#isNotFound(error)) throw error;
        }
    }

    // Unsupported: touch(), metadata, watchers, synchronization.
    // The base class provides copy/move through the stream API.

    
    // methods private
    #isNotFound(error) {
        return error?.name === "NotFoundError" || error?.name === "TypeMismatchError";
    }

    async #root(signal) {
        checkAbort(signal);
        if (!globalThis.navigator?.storage?.getDirectory) {
            throw new Error("Origin Private File System is unavailable (requires browser support and a secure context)");
        }
        // Cache an existing handle, but retry failures or an absent read-only root on the next access.
        this.#rootPromise ??= this.#openRoot().then(root => {
            if (!root) this.#rootPromise = null;
            return root;
        }, error => {
            this.#rootPromise = null;
            throw error;
        });
        const root = await this.#rootPromise;
        checkAbort(signal);
        return root;
    }

    async #openRoot() {
        // Non-default runtimes hold shared profile admission for the document's lifetime.
        const {opfsDirectoryName} = await import(this.#storageNames);
        const origin = await globalThis.navigator.storage.getDirectory();
        const name = opfsDirectoryName(this.#basePath, this.#profileId);
        try { return await origin.getDirectoryHandle(name, {create:!this.isReadonly}); }
        catch (error) {
            if (this.isReadonly && error?.name === "NotFoundError") return null;
            throw error;
        }
    }

    async #directory(path, { create = false, signal } = {}) {
        validatePath(path);
        let directory = await this.#root(signal);
        if (path === "/") return directory;
        if (!directory) throw new DOMException("Profile directory does not exist.", "NotFoundError");
        for (const name of path.slice(1).split("/")) {
            checkAbort(signal);
            directory = await directory.getDirectoryHandle(name, { create });
        }
        checkAbort(signal);
        return directory;
    }

    async #file(path, { create = false, signal } = {}) {
        validatePath(path);
        if (path === "/") throw new Error("Cannot access the filesystem root as a file");
        const parent = await this.#directory(parentPath(path), { signal });
        checkAbort(signal);
        if (!parent) throw new DOMException("Profile directory does not exist.", "NotFoundError");
        return parent.getFileHandle(pathName(path), { create });
    }

    async #snapshot(path, handle, signal) {
        checkAbort(signal);
        const file = handle?.kind === "file" ? await handle.getFile() : null;
        checkAbort(signal);
        return {
            path,
            name: pathName(path),
            type: file ? EntryType.File : EntryType.Directory,
            created: null,
            modified: file ? new Date(file.lastModified) : null,
            length: file ? file.size : 0,
            etag: "",
            flags: this.isReadonly ? READONLY_FLAG : 0
        };
    }
}
