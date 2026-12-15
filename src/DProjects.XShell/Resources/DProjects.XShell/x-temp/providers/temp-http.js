// class
export default class TempHttp {

    // static
    static #defaultPartSize = 4 * 1024 * 1024;
    static #protocolVersion = "2.0.0";
    static #capabilitiesLifetime = 60_000;
    static #attempts = 3;
    static #requestTimeout = 60_000;
    static #partTimeout = 60_000;
    static #completionTimeout = 600_000;

    // options schema
    static optionsSchema = {
        type: "object",
        properties: {
            url: {type: "string", format: "uri-reference", pattern: "\\S"},
            preferredPartSize: {type: "integer", minimum: 1, maximum: 2147483647, default: TempHttp.#defaultPartSize}
        },
        required: ["url"],
        additionalProperties: false
    };

    // fields
    #url;
    #preferredPartSize;
    #capabilities;
    #capabilitiesPending;

    // ctor
    constructor(services, {url, preferredPartSize = TempHttp.#defaultPartSize}) {
        // Resolve relative endpoint URLs without making a network request.
        const endpoint = new URL(url, document.baseURI);
        if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password || /[?#]/.test(endpoint.href))
            throw new TypeError("Expected an HTTP or HTTPS Temp endpoint URL without credentials, a query or a fragment.");
        this.#url = endpoint.href.replace(/\/+$/, "");
        this.#preferredPartSize = preferredPartSize;
    }

    // methods
    async getAbsoluteUrl(url) {
        // Resolve the download locally so looking up a reference never discovers capabilities.
        return this.#url + "/" + url.substring("temp:/".length);
    }
    async upload(file, onProgress) {
        // Refresh stale limits before validating the file and proposing its part size.
        const capabilities = await this.#getCapabilities();
        if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > capabilities.fileSizeLimit)
            throw new Error("File exceeds the Temp endpoint file size limit.");
        const preferredPartSize = Math.min(this.#preferredPartSize, capabilities.partSizeLimit);
        if (Math.ceil(file.size / preferredPartSize) > capabilities.maxParts)
            throw new Error("File exceeds the Temp endpoint part count limit.");

        // Initialize once. If its response is lost, the unknown session expires on the server.
        const url = this.#url + "/uploads";
        const session = await this.#request(url, "POST", null, {filename: file.name, size: file.size, partSize: preferredPartSize});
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
            if (!Number.isSafeInteger(partSize) || partSize < 1 || partSize > preferredPartSize ||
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
            const result = await this.#retry(() => this.#request(url + "/complete", "POST", id, undefined, TempHttp.#completionTimeout));
            report(file.size, true);
            return result;
        } catch (error) {
            // Release a known session when possible and preserve the original error.
            try { await this.#request(url, "DELETE", id); } catch { }
            throw error;
        }
    }

    // methods private
    async #getCapabilities() {
        // Share the first discovery and each refresh within this provider instance.
        if (this.#capabilities?.expiresAt > Date.now()) return this.#capabilities.value;
        this.#capabilitiesPending ??= this.#request(this.#url + "/capabilities", "GET").then(value => {
            const positiveInteger = number => Number.isSafeInteger(number) && number > 0;
            if (value?.protocolVersion !== TempHttp.#protocolVersion ||
                !positiveInteger(value.fileSizeLimit) || !positiveInteger(value.partSizeLimit) ||
                value.partSizeLimit > 2147483647 || !positiveInteger(value.maxParts) ||
                !Number.isFinite(value.expirationTime) || value.expirationTime <= 0 ||
                Math.ceil(value.fileSizeLimit / value.partSizeLimit) > value.maxParts) {
                throw new Error("Invalid or unsupported Temp endpoint capabilities.");
            }
            this.#capabilities = {value, expiresAt: Date.now() + TempHttp.#capabilitiesLifetime};
            return value;
        }).finally(() => { this.#capabilitiesPending = undefined; });
        return await this.#capabilitiesPending;
    }
    async #request(url, method, id, input, timeout = TempHttp.#requestTimeout) {
        // Keep session capabilities in headers and reject redirects on control requests.
        const headers = {};
        if (id) headers["X-Upload-Id"] = id;
        if (input) headers["Content-Type"] = "application/json";
        let response, text;
        try {
            response = await fetch(url, {method, headers, body: input ? JSON.stringify(input) : undefined,
                cache: "no-store", redirect: "error", signal: AbortSignal.timeout(timeout)});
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
            xhr.timeout = TempHttp.#partTimeout;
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
                if (attempt === TempHttp.#attempts) throw error;
                await new Promise(resolve => setTimeout(resolve, 100 * 2 ** (attempt - 1)));
            }
        }
    }
    #httpError(status, statusText) {
        // Retry timeouts, rate limits and transient upstream or storage failures.
        const transient = [408, 429, 500, 502, 503, 504].includes(status);
        return Object.assign(new Error(`HTTP ${status}: ${statusText}`), {transient});
    }
}
