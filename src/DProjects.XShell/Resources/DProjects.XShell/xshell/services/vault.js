// Document-side adapter for the XShell Vault Service.

import {indexedDBName} from "../utils/urls.js";
import VaultCore, {checkName} from "./vault/core.js";
import {vaultAuthentication} from "./vault/authentication.js";
import VaultStorage from "./vault/storage.js";

const DEFAULT_IDLE_LOCK_MINUTES = 15;
const DEFAULT_MAX_SESSION_MINUTES = 60;
const MAX_IDLE_LOCK_MINUTES = 1_440;
const MAX_SESSION_MINUTES = 43_200;

function effectiveOptions(options = {}) {
    // Accept canonical Page references and paths produced by manifest URL normalization.
    if (Object.keys(options).some(name => !["idleLockMinutes", "maxSessionMinutes", "pageUnlock", "pageManager"].includes(name))) {
        throw new TypeError("xshell.services.vault.options contains an unknown option.");
    }
    for (const name of ["pageUnlock", "pageManager"]) {
        const page = options[name] ?? null;
        if (page !== null && (typeof page !== "string" || !page.trim() ||
            !(/^(?:page:[^:\s]+:\/\S+|\/\S+|https?:\/\/\S+)$/u).test(page))) {
            throw new TypeError(`xshell.services.vault.options.${name} must be a non-empty Page resource reference or null.`);
        }
    }
    const maxSessionMinutes = options.maxSessionMinutes === undefined ? DEFAULT_MAX_SESSION_MINUTES : options.maxSessionMinutes;
    const idleLockMinutes = options.idleLockMinutes === undefined ? DEFAULT_IDLE_LOCK_MINUTES : options.idleLockMinutes;
    if (!Number.isSafeInteger(maxSessionMinutes) || maxSessionMinutes < 0 || maxSessionMinutes > MAX_SESSION_MINUTES) {
        throw new TypeError(`xshell.services.vault.options.maxSessionMinutes must be an integer from 0 through ${MAX_SESSION_MINUTES}.`);
    }
    if (!Number.isSafeInteger(idleLockMinutes) || idleLockMinutes < 0 || idleLockMinutes > MAX_IDLE_LOCK_MINUTES) {
        throw new TypeError(`xshell.services.vault.options.idleLockMinutes must be an integer from 0 through ${MAX_IDLE_LOCK_MINUTES}.`);
    }
    return Object.freeze({ idleLockMinutes, maxSessionMinutes,
        pageUnlock: options.pageUnlock ?? null, pageManager: options.pageManager ?? null });
}

function interactiveAccess(options) {
    // Validate the interactive access preference.
    if (options === undefined) return true;
    if (!options || typeof options !== "object" || Array.isArray(options)) {
        throw new TypeError("Secret access options must be an object.");
    }
    if (Object.keys(options).some(key => key !== "interactive")) {
        throw new TypeError("Secret access options contain an unknown property.");
    }
    if (options.interactive !== undefined && typeof options.interactive !== "boolean") {
        throw new TypeError("Secret access interactive must be a boolean.");
    }
    return options.interactive !== false;
}

// class
export default class Vault {
    // options schema
    static optionsSchema = {
        type: "object",
        properties: {
            idleLockMinutes: {type:"integer", minimum:0, maximum:MAX_IDLE_LOCK_MINUTES, default:DEFAULT_IDLE_LOCK_MINUTES},
            maxSessionMinutes: {type:"integer", minimum:0, maximum:MAX_SESSION_MINUTES, default:DEFAULT_MAX_SESSION_MINUTES},
            pageUnlock: {anyOf:[{type:"string", pattern:"^(?:page:[^:\\s]+:/\\S+|/\\S+|https?://\\S+)$"}, {type:"null"}]},
            pageManager: {anyOf:[{type:"string", pattern:"^(?:page:[^:\\s]+:/\\S+|/\\S+|https?://\\S+)$"}, {type:"null"}]}
        },
        additionalProperties: false
    };

    // fields
    #core;
    #dialog;
    #options;
    #secrets;
    #unlockPromise = null;
    #removeActivityListeners = null;

    // ctor
    constructor({bus, dialog, config, logger} = {}, options) {
        // Bind the internal core to the application database, WebAuthn, and XShell integrations.
        this.#dialog = dialog;
        this.#options = effectiveOptions(options);
        const diagnostic = (level, message) => {
            try { logger?.[level](message); } catch { /* Diagnostics cannot fail Vault operations. */ }
        };
        const storage = new VaultStorage(indexedDBName("vault", config?.app?.basePath ?? ""));
        this.#core = new VaultCore({storage, authentication:vaultAuthentication, notify:(event, detail) => {
            if (event === "vault:status-changed") this.#trackActivity(detail.status === "unlocked");
            try { bus?.emit(event, detail); }
            catch { diagnostic("warn", event === "vault:changed" ? "Vault: change notification failed" : "Vault: status notification failed"); }
        }}, this.#options);

        // Project the same stable entity APIs, intercepting only interactive Secret access.
        this.#secrets = Object.freeze({...this.#core.secrets, get:(name, options) => this.#getSecret(name, options)});
        void this.#core.ready().catch(() => diagnostic("error", "Vault: storage initialization failed"));
    }

    // props
    get status() { return this.#core.status; }
    get options() { return this.#options; }
    get sessionExpiresAt() { return this.#core.sessionExpiresAt; }
    get secrets() { return this.#secrets; }
    get keys() { return this.#core.keys; }
    get certificates() { return this.#core.certificates; }
    get passkeys() { return this.#core.passkeys; }

    // methods
    async ready() { return this.#core.ready(); }
    async initialize({password} = {}) { return this.#core.initialize({password}); }
    async unlock({password} = {}) { return this.#core.unlock({password}); }
    async unlockWithPasskey({id} = {}) { return this.#core.unlockWithPasskey({id}); }
    async lock() { this.#core.lock(); }

    // methods private
    async #getSecret(name, options) {
        // Non-interactive callers must not open or wait for a dialog.
        checkName(name);
        if (!interactiveAccess(options)) return this.#core.secrets.get(name);
        await this.#core.ready();
        let epoch = this.#core.sessionEpoch();
        if (epoch === null) {
            if (this.#options.pageUnlock === null) throw new Error("Vault is locked.");
            if (!this.#dialog || typeof this.#dialog.open !== "function") {
                throw new Error("Vault authentication requires the Dialog service.");
            }
            // Share only the authentication step; each retrieval remains independently guarded.
            if (!this.#unlockPromise) this.#unlockPromise = this.#authenticate();
            epoch = await this.#unlockPromise;
        }
        return this.#core.secrets.get(name, epoch);
    }

    async #authenticate() {
        // Settle all waiters with the same authenticated session or cancellation.
        try {
            await Promise.resolve().then(() => this.#dialog.open({href:this.#options.pageUnlock, context:{}}));
            const epoch = this.#core.sessionEpoch();
            if (epoch === null) throw new DOMException("Vault access cancelled.", "AbortError");
            return epoch;
        } finally {
            this.#unlockPromise = null;
        }
    }

    #trackActivity(unlocked) {
        // Listen only for trusted input while the inactivity policy is in effect.
        if (!unlocked) {
            this.#removeActivityListeners?.();
            this.#removeActivityListeners = null;
            return;
        }
        const document = globalThis.document;
        if (!this.#options.idleLockMinutes || !document || this.#removeActivityListeners) return;
        const types = typeof globalThis.PointerEvent === "function" ? ["keydown", "pointerdown"] : ["keydown", "mousedown", "touchstart"];
        const onActivity = event => { if (event.isTrusted) this.#core.recordActivity(); };
        for (const type of types) document.addEventListener(type, onActivity, {capture:true, passive:true});
        this.#removeActivityListeners = () => {
            for (const type of types) document.removeEventListener(type, onActivity, true);
        };
    }
}
