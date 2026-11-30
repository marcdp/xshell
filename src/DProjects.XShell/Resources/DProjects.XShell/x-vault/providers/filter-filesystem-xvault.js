import { XVaultDocumentSyntaxError } from "../js/handlers/base.js";
import { getHandler } from "../js/handlers/index.js";

export default class FilesystemFilterXVault {
    #services;
    #xvault;
    #context;
    #password;

    constructor(services) {
        this.#services = services;
    }

    match({extension, content}) {
        // Use the document format's metadata rules before opening or prompting for a vault.
        if (typeof content !== "string") return false;
        const Handler = getHandler(extension)?.Handler;
        if (!Handler) return false;
        try {
            return new Handler().parse(content).metadata !== null;
        } catch (error) {
            // Let ordinary files with incomplete syntax open for editing.
            if (error instanceof XVaultDocumentSyntaxError && !(content.includes("_xvault") && content.includes("xvault:"))) return false;
            throw error;
        }
    }

    async load({extension, content, signal}) {
        // Authenticate the vault and retain the editing context only for this session.
        const {dialog, xvault} = this.#services;
        const password = await dialog.prompt({title: "Enter XVault password", inputType: "password", required: true});
        signal?.throwIfAborted();
        if (!password) throw new DOMException("XVault password entry was cancelled.", "AbortError");
        const {text, context} = await xvault.decrypt(content, password, {format: extension});
        signal?.throwIfAborted();
        this.#xvault = xvault;
        this.#context = context;
        this.#password = password;
        return {content: text};
    }

    async save({content}) {
        // Encrypt using the last persisted context and stage the exact bytes for the commit hook.
        const encrypted = await this.#xvault.encrypt(content, this.#password, this.#context);
        return {content: encrypted, commit: encrypted};
    }

    async afterSave(encrypted) {
        // Refresh the editing context only after the new encrypted document reaches storage.
        if (encrypted === this.#context.originalText) return;
        const {context} = await this.#xvault.decrypt(encrypted, this.#password, {format: this.#context.format});
        this.#context = context;
    }

    dispose() {
        // Release credentials and document context when the editor session closes.
        this.#password = undefined;
        this.#context = undefined;
        this.#xvault = undefined;
        this.#services = undefined;
    }
}
