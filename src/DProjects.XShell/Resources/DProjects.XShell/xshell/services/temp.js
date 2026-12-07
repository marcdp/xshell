// class
export default class Temp {

    // options
    static optionsSchema = {
        type: "object",
        properties: {
            url: {type: ["string", "null"], minLength: 1, format: "uri-reference", description: "Temporary storage endpoint, or null when disabled."}
        },
        required: ["url"],
        additionalProperties: false
    };

    // vars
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

    // methods (private)
    async #upload(file, onProgress) {
        // Reject unconfigured uploads before touching the browser transport.
        const url = this.#requireUrl();
        return new Promise((resolve, reject) => {

            // prepare request
            const xhr = new XMLHttpRequest();

            // progress
            xhr.upload.addEventListener("progress", event => {
                if (event.lengthComputable) {
                    const percent = event.loaded / event.total * 100;
                    onProgress?.({ name: file.name, loaded: event.loaded, total: event.total, percent });
                }
            });

            // load
            xhr.addEventListener("load", () => {
                if (xhr.status >= 200 && xhr.status < 300) {
                    resolve(xhr.responseText);
                } else {
                    reject(new Error(`HTTP ${xhr.status}: ${xhr.statusText}`));
                }
            });

            // error
            xhr.addEventListener("error", () => {
                reject(new Error("Upload failed"));
            });

            // set up form data and send the request
            xhr.open("POST", url);
            const formData = new FormData();
            formData.append("file", file);
            xhr.send(formData);
        });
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
