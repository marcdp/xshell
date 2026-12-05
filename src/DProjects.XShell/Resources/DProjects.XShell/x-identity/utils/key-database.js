const STORE = "keypairs";

// class
export default class KeyDatabase {
    // fields
    #services;
    #opening;

    // ctor
    constructor(services) {
        this.#services = services;
    }

    // methods
    get(id) { return this.#request("readonly", store => store.get(id)); }
    add(id, pair) { return this.#request("readwrite", store => store.add(pair, id)); }
    delete(id) { return this.#request("readwrite", store => store.delete(id)); }

    // methods private
    async #open() {
        // Share the connection and release a failed or closed handle so it can be reopened.
        const opening = this.#opening ??= this.#connect();
        try {
            return await opening;
        } catch (error) {
            if (this.#opening === opening) this.#opening = undefined;
            throw error;
        }
    }

    async #connect() {
        // Resolve the Core utility from the active framework generation.
        const config = this.#services.resolve("config");
        const resolver = this.#services.resolve("resolver");
        const resource = resolver.resolve(`esm:${config.xshell.assets.path}/utils/urls.js`);
        const {activeProfileId, indexedDBName} = await import(resource.url);
        const profileId = this.#services.has?.("profiles") ? activeProfileId(this.#services) : undefined;
        const name = indexedDBName("x-identity", config.app.basePath ?? "", profileId);
        if (!globalThis.indexedDB) throw new Error("Identity key storage requires IndexedDB.");

        return new Promise((resolve, reject) => {
            const request = indexedDB.open(name, 1);
            let blocked = false;
            request.onupgradeneeded = () => request.result.createObjectStore(STORE);
            request.onerror = () => reject(new Error("Identity key database could not be opened.", {cause: request.error}));
            request.onblocked = () => {
                blocked = true;
                reject(new Error("Opening the Identity key database is blocked by another tab."));
            };
            request.onsuccess = () => {
                const database = request.result;
                if (blocked) return void database.close();
                database.onversionchange = () => {
                    database.close();
                    this.#opening = undefined;
                };
                database.onclose = () => { this.#opening = undefined; };
                resolve(database);
            };
        });
    }

    async #request(mode, operation) {
        // Wait for transaction commit and keep IndexedDB data out of error messages.
        const database = await this.#open();
        return new Promise((resolve, reject) => {
            const transaction = database.transaction(STORE, mode);
            const request = operation(transaction.objectStore(STORE));
            transaction.oncomplete = () => resolve(request.result);
            transaction.onabort = () => reject(new Error("Identity key storage transaction failed.", {cause: request.error || transaction.error}));
        });
    }

}
