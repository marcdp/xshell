// class
export default class Temp {

    // static
    static #preferredPartSize = 4 * 1024 * 1024;
    static #attempts = 3;
    static #timeout = 60_000;

    // options schema
    static optionsSchema = {
        type: "object",
        properties: {
            url: {type: ["string", "null"], minLength: 1, format: "uri-reference", description: "Temporary storage endpoint, or null when disabled."}
        },
        required: ["url"],
        additionalProperties: false
    };

    // fields
    #url = null;

    // ctor
    constructor(services, options) {
        // The host can run without temporary storage.
        if (options.url === null) return;
        // Keep a root endpoint at the document's origin even when the application is mounted below it.
        this.#url = options.url === "/" ? new URL("/", document.baseURI).origin : this.#toAbsoluteUrl(options.url.replace(/\/+$/, ""));
    }

    // methods
    async upload(files, onProgress) {
        // Upload each file independently and preserve the original order of results.
        if (files instanceof File) files = [files];
        const tasks = [];
        for (const file of files) {
            tasks.push(this.#upload(file, onProgress).catch(error => "error: " + error.message));
        }
        return await Promise.all(tasks);
    }
    getAbsoluteUrl(url) {
        // replace urls like "temp:/folder/filename.txt?size=123" to real urls like "https://example.com/temp/folder/filename.txt"
        return this.#requireUrl() + "/" + url.substring(6); // remove "temp:/" prefix
    }

    // methods private
    async #upload(file, onProgress) {
        // Initialize once. If its response is lost, the unknown session expires on the server.
        const url = this.#requireUrl() + "/uploads";
        const session = await this.#request(url, "POST", null, {filename: file.name, size: file.size, partSize: Temp.#preferredPartSize});
        const id = session?.id;
        if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) throw new Error("Invalid temporary upload session.");

        // Keep a high-water mark per file so retry progress never moves backwards.
        let reported = 0;
        const report = (loaded, complete = false) => {
            if (!complete && loaded <= reported) return;
            reported = loaded;
            const percent = complete ? 100 : Math.min(99.99, loaded / file.size * 100);
            onProgress?.({name: file.name, loaded, total: file.size, percent});
        };
        try {
            const {partSize, partCount, expiration} = session;
            if (!Number.isSafeInteger(partSize) || partSize < 1 || partSize > Temp.#preferredPartSize ||
                !Number.isSafeInteger(partCount) || partCount !== Math.ceil(file.size / partSize) ||
                !Number.isSafeInteger(expiration) || expiration <= 0) throw new Error("Invalid temporary upload session.");

            // Send each slice in order. A lost part response can be resolved through session status.
            for (let number = 1; number <= partCount; number++) {
                const start = (number - 1) * partSize;
                const end = Math.min(file.size, start + partSize);
                const part = file.slice(start, end);
                await this.#retry(
                    () => this.#sendPart(`${url}/parts/${number}`, id, part, loaded => report(start + Math.min(loaded, part.size))),
                    () => this.#partAccepted(url, id, number)
                );
                report(end);
            }

            // Completion is idempotent and its response remains the application's result.
            const result = await this.#retry(() => this.#request(url + "/complete", "POST", id));
            report(file.size, true);
            return result;
        } catch (error) {
            // Release a known session when possible and preserve the original error.
            try { await this.#request(url, "DELETE", id); } catch { }
            throw error;
        }
    }
    async #request(url, method, id, input) {
        // Keep session capabilities in headers and reject redirects on control requests.
        const headers = {};
        if (id) headers["X-Upload-Id"] = id;
        if (input) headers["Content-Type"] = "application/json";
        let response, text;
        try {
            response = await fetch(url, {method, headers, body: input ? JSON.stringify(input) : undefined,
                redirect: "error", signal: AbortSignal.timeout(Temp.#timeout)});
            if (response.ok) text = await response.text();
        } catch {
            throw Object.assign(new Error("Upload failed"), {transient: true});
        }
        if (!response.ok) throw this.#httpError(response.status, response.statusText);
        return input || method === "GET" ? JSON.parse(text) : text;
    }
    #sendPart(url, id, part, onProgress) {
        // Use the browser's upload progress events for the raw binary body.
        return new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.upload.addEventListener("progress", event => {
                if (event.lengthComputable) onProgress(event.loaded);
            });
            xhr.addEventListener("load", () => {
                if (xhr.status >= 200 && xhr.status < 300) resolve();
                else reject(this.#httpError(xhr.status, xhr.statusText));
            });
            for (const event of ["error", "timeout", "abort"]) {
                xhr.addEventListener(event, () => reject(Object.assign(new Error("Upload failed"), {transient: true})));
            }
            xhr.open("PUT", url);
            xhr.timeout = Temp.#timeout;
            xhr.setRequestHeader("X-Upload-Id", id);
            xhr.setRequestHeader("Content-Type", "application/octet-stream");
            xhr.send(part);
        });
    }
    async #partAccepted(url, id, number) {
        // A failed status probe still allows an idempotent part retry.
        try {
            const status = await this.#request(url, "GET", id);
            return status.state === "pending" && Array.isArray(status.acceptedParts) && status.acceptedParts.includes(number);
        } catch {
            return false;
        }
    }
    async #retry(operation, recover) {
        // Probe ambiguous part results and back off before another attempt.
        for (let attempt = 1; ; attempt++) {
            try {
                return await operation();
            } catch (error) {
                if (!error.transient) throw error;
                if (await recover?.()) return;
                if (attempt === Temp.#attempts) throw error;
                await new Promise(resolve => setTimeout(resolve, 100 * 2 ** (attempt - 1)));
            }
        }
    }
    #httpError(status, statusText) {
        // Retry timeouts, rate limits and transient upstream or storage failures.
        const transient = [408, 429, 500, 502, 503, 504].includes(status);
        return Object.assign(new Error(`HTTP ${status}: ${statusText}`), {transient});
    }
    #requireUrl() {
        if (this.#url === null) throw new Error("Temporary storage has no configured endpoint.");
        return this.#url;
    }
    #toAbsoluteUrl(url) {
        if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(url)) return url;
        return new URL(url, document.baseURI).href;
    }
}
