import aes from "../utils/aes.js";
import {getPathExtension} from "../utils/path.js";

const IMAGE_TYPES = {png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", svg: "image/svg+xml", webp: "image/webp"};

export default class FilesystemFilterAes {
    #dialog;
    #password;

    constructor({dialog}) {
        this.#dialog = dialog;
    }

    match({extension}) {
        return extension.toLowerCase() === "aes";
    }

    async load({name, content, editor, signal}) {
        // Ask once per session and retain the password only after decryption succeeds.
        const password = await this.#dialog.prompt({title: "Enter password", inputType: "password", required: true});
        signal?.throwIfAborted();
        if (!password) throw new DOMException("Password entry was cancelled.", "AbortError");

        let plaintext;
        try {
            const stored = content instanceof Blob ? await content.arrayBuffer() : content;
            const input = editor === "image" && typeof stored === "string" ? new TextEncoder().encode(stored) : stored;
            signal?.throwIfAborted();
            plaintext = await aes.decrypt(input, password, {verifySalt: true});
        } catch {
            signal?.throwIfAborted();
            throw new Error("Unable to decrypt file. Check the password and file format.");
        }
        signal?.throwIfAborted();
        this.#password = password;

        // Unwrap only the final suffix while keeping the stored path in the session.
        const effectiveName = name.replace(/\.aes$/i, "");
        const extension = effectiveName === name ? "" : getPathExtension(effectiveName).slice(1).toLowerCase();
        const metadata = {name: effectiveName, extension};
        if (editor !== "image") {
            const text = typeof plaintext === "string" ? plaintext : new TextDecoder().decode(plaintext);
            return {...metadata, contentType: "text/plain;charset=utf-8", content: text};
        }

        // Preserve legacy image data URLs and expose encrypted raw images as typed bytes.
        const decoder = new TextDecoder();
        const dataType = /^data:(image\/[a-z0-9.+-]+)[;,]/i.exec(decoder.decode(plaintext.subarray(0, 160)))?.[1];
        if (dataType) return {...metadata, contentType: dataType.toLowerCase(), content: decoder.decode(plaintext)};
        const contentType = Object.hasOwn(IMAGE_TYPES, extension) ? IMAGE_TYPES[extension] : "application/octet-stream";
        return {...metadata, contentType, content: new Blob([plaintext], {type: contentType})};
    }

    async save({content}) {
        // Preserve the existing folded Base64 representation.
        return {content: await aes.encrypt(content, this.#password, {encoding: "Base64", fold: 76})};
    }

    dispose() {
        // Release session credentials and service references.
        this.#password = undefined;
        this.#dialog = undefined;
    }
}
