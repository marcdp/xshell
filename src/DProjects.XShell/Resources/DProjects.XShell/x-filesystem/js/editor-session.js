import {EntryType, checkAbort} from "../providers/filesystem.js";
import {compareName, getPathExtension, getPathName} from "../utils/path.js";

const TEXT_CONTENT_TYPE = "text/plain;charset=utf-8";
const BINARY_CONTENT_TYPE = "application/octet-stream";
const LEGACY_AES_FILTER = {
    implementation: new URL("../providers/filter-filesystem-aes.js", import.meta.url).href,
    extensions: ["aes"],
    order: 100
};

function applyResult(metadata, result, id) {
    // Validate the representation and retain metadata omitted by the filter.
    if (!result || (typeof result.content !== "string" && !(result.content instanceof Blob))) {
        throw new TypeError(`Filesystem filter '${id}' must return text or a Blob.`);
    }
    const {name = metadata.name, contentType = metadata.contentType} = result;
    if (typeof name !== "string" || name.includes("/") || name.includes("\\") || typeof contentType !== "string" || !contentType) {
        throw new TypeError(`Filesystem filter '${id}' returned invalid content metadata.`);
    }
    const {extension = name === metadata.name ? metadata.extension : getPathExtension(name).slice(1)} = result;
    if (typeof extension !== "string" || extension.startsWith(".") || /[/\\]/.test(extension)) {
        throw new TypeError(`Filesystem filter '${id}' returned an invalid extension.`);
    }
    return {name, extension: extension.toLowerCase(), contentType, content: result.content};
}

export default class EditorSession {
    #filesystem;
    #identity;
    #entry;
    #representation;
    #created = [];
    #applied = [];
    #saving = null;
    #disposal = null;
    #commitFailed = false;

    constructor(filesystem, identity) {
        this.#filesystem = filesystem;
        this.#identity = identity;
    }

    static async open(services, {src, path, editor, signal}) {
        // Open raw storage and prepare composed filter descriptors without importing implementations.
        if (typeof editor !== "string" || !editor) throw new TypeError("Filesystem editor ID must be a non-empty string.");
        checkAbort(signal);
        const filesystem = await services.resolve("filesystems").open(src);
        checkAbort(signal);
        const config = services.resolve("config");
        // Keep AES editing available when the loaded manifest predates its filter registration.
        const configuredFilters = config.xshell.services.filesystems.options?.filters;
        const filters = Object.entries({aes: LEGACY_AES_FILTER, ...configuredFilters}).map(([id, filter]) => ({
            id,
            implementation: new URL(filter.implementation.replace(/^\/+/, ""), config.app.baseUrl).href,
            extensions: filter.extensions?.map(extension => extension.toLowerCase()),
            order: filter.order ?? 0,
            options: filter.options ?? {}
        })).sort((a, b) => a.order - b.order || compareName(a.id, b.id));

        // Resolve filter dependencies on demand through the editor's Services scope.
        const dependencies = new Proxy({}, {
            get(target, property) {
                if (property === "services") return services;
                return typeof property === "string" ? services.resolve(property) : undefined;
            }
        });

        // Own cleanup from the first candidate through a fully loaded session.
        const session = new EditorSession(filesystem, {src, path, editor});
        try {
            await session.#load(filters, dependencies, signal);
            checkAbort(signal);
            return session;
        } catch (error) {
            try {
                await session.dispose();
            } catch (cleanupError) {
                throw new AggregateError([error, cleanupError], error?.message ?? "Unable to open file.", {cause: error});
            }
            throw error;
        }
    }

    get content() { return this.#representation?.content; }
    get contentType() { return this.#representation?.contentType; }
    get extension() { return this.#representation?.extension; }
    get entry() { return structuredClone(this.#entry); }
    get transformed() { return this.#applied.length > 0; }

    async getReadUrl({signal} = {}) {
        // Leave untransformed images on the provider's normal read URL path.
        if (this.#disposal) throw new Error("Filesystem editor session is closed.");
        if (this.#identity.editor !== "image") throw new Error("Only image sessions expose read URLs.");
        checkAbort(signal);
        if (!this.transformed) {
            const result = await this.#filesystem.getReadUrl(this.#identity.path, {signal});
            if (!signal?.aborted && !this.#disposal) return result;
            result.dispose?.();
            checkAbort(signal);
            throw new Error("Filesystem editor session is closed.");
        }

        // Give the caller an independent URL for the filtered image.
        const {content, contentType} = this.#representation;
        if (content instanceof Blob) {
            const url = URL.createObjectURL(content.slice(0, content.size, contentType));
            return {url, expiresAt: null, dispose() { URL.revokeObjectURL(url); }};
        }
        if (/^data:image\/[a-z0-9.+-]+[;,]/i.test(content)) return {url: content, expiresAt: null, dispose: null};
        throw new Error("The filtered image must be a Blob or an image data URL.");
    }

    async save(content) {
        // Reserve the session through persistence and post-save hooks.
        if (this.#disposal) throw new Error("Filesystem editor session is closed.");
        if (this.#identity.editor === "image") throw new Error("Image editor sessions are read-only.");
        if (this.#commitFailed) throw new Error("Reopen the file before saving again.");
        if (this.#saving) throw new Error("A filesystem editor save is already in progress.");
        if (typeof content !== "string") throw new TypeError("Filesystem editor content must be text.");
        this.#saving = Promise.resolve().then(() => this.#save(content));
        try {
            return await this.#saving;
        } finally {
            this.#saving = null;
        }
    }

    dispose() {
        // Reuse one cleanup operation even when callers close the session concurrently.
        return this.#disposal ??= this.#dispose();
    }

    #context(representation, signal) {
        // Pass a fresh entry snapshot and keep the original storage identity fixed.
        return Object.freeze({...this.#identity, entry: this.entry, ...representation, signal});
    }

    async #load(filters, dependencies, signal) {
        // Resolve storage metadata without buffering images that can use a raw read URL.
        const {path, editor} = this.#identity;
        checkAbort(signal);
        this.#entry = await this.#filesystem.getEntry(path, {signal});
        checkAbort(signal);
        if (!this.#entry) throw new Error(`Entry not found: ${path}`);
        if (this.#entry.type !== EntryType.File) throw new Error(`Entry is not a file: ${path}`);
        const image = editor === "image";
        let representation = {name: getPathName(path), extension: getPathExtension(path).slice(1).toLowerCase(),
            contentType: image ? BINARY_CONTENT_TYPE : TEXT_CONTENT_TYPE, content: image ? undefined : await this.#readContent(signal, image)};

        // Recheck extensions against each preceding filter's output before importing candidates.
        for (const {id, implementation, extensions, options} of filters) {
            const {name, extension, contentType} = representation;
            if (extensions && !extensions.some(candidate => candidate === extension ||
                candidate.endsWith(`.${extension}`) && name.toLowerCase().endsWith(`.${candidate}`))) continue;
            if (representation.content === undefined) representation.content = await this.#readContent(signal, image);
            const {default: Implementation} = await import(implementation);
            checkAbort(signal);
            const filter = new Implementation(dependencies, structuredClone(options));
            this.#created.push(filter);
            if (typeof filter.match !== "function" || typeof filter.load !== "function" || typeof filter.save !== "function") {
                throw new TypeError(`Filesystem filter '${id}' must implement match(), load() and save().`);
            }
            if (filter.afterSave !== undefined && typeof filter.afterSave !== "function") {
                throw new TypeError(`Filesystem filter '${id}' must implement afterSave() as a method.`);
            }
            const matches = await filter.match(this.#context(representation, signal));
            checkAbort(signal);
            if (typeof matches !== "boolean") throw new TypeError(`Filesystem filter '${id}' must return a boolean from match().`);
            if (!matches) continue;

            // Record input metadata for the inverse transformation without retaining intermediate content.
            const result = await filter.load(this.#context(representation, signal));
            checkAbort(signal);
            representation = applyResult(representation, result, id);
            this.#applied.push({id, filter, metadata: {name, extension, contentType}});
        }
        if (!image && typeof representation.content !== "string") throw new TypeError("The text editor requires a text representation.");
        this.#representation = representation;
    }

    async #readContent(signal, image) {
        // Decode text sessions and preserve the original bytes for image filters.
        const response = new Response(await this.#filesystem.loadReadStream(this.#identity.path, {signal}));
        const content = await (image ? response.blob() : response.text());
        checkAbort(signal);
        return content;
    }

    async #save(content) {
        // Transform the editable snapshot through the exact instances used for loading.
        let representation = {...this.#representation, content};
        const commits = [];
        for (const {id, filter, metadata} of [...this.#applied].reverse()) {
            if (this.#disposal) throw new Error("Filesystem editor session is closed.");
            const result = await filter.save(this.#context(representation));
            representation = applyResult(metadata, result, id);
            if (filter.afterSave) commits.push({filter, commit: result.commit});
        }

        // A closing session may finish an existing write but cannot start a new one.
        if (this.#disposal) throw new Error("Filesystem editor session is closed.");
        const {path} = this.#identity;
        const entry = await this.#filesystem.saveFile(path, new Blob([representation.content], {type: representation.contentType}));
        this.#representation.content = content;

        // Refresh metadata and commit provider state only after persistence succeeds.
        const errors = [];
        try {
            this.#entry = (entry ?? await this.#filesystem.getEntry(path)) ?? this.#entry;
        } catch (error) {
            errors.push(error);
        }
        for (const {filter, commit} of commits) {
            try {
                await filter.afterSave(commit, this.entry);
            } catch (error) {
                errors.push(error);
            }
        }
        if (errors.length) {
            this.#commitFailed = true;
            throw new AggregateError(errors, "File was saved, but the editor session could not be updated. Reopen the file before saving again.");
        }
        return this.entry;
    }

    async #dispose() {
        // Let active transformations or persistence settle before releasing filter state.
        await this.#saving?.catch(() => {});
        this.#representation = undefined;
        this.#entry = undefined;
        this.#filesystem = undefined;
        this.#identity = undefined;
        this.#applied = [];
        const errors = [];
        for (const filter of this.#created.reverse()) {
            try {
                await filter.dispose?.();
            } catch (error) {
                errors.push(error);
            }
        }
        this.#created = [];
        if (errors.length) throw new AggregateError(errors, "Filesystem editor filters could not be disposed.");
    }
}
