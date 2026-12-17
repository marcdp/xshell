import {awaitVaultUnlockDialog} from "../../utils/vault-unlock-dialog.js";

export const manualProvider = "manual";
export const MIN_PASSWORD_LENGTH = 12;

const errors = new Map([
    ["account-not-found", "This Account no longer exists."],
    ["account-provider-unavailable", "The Account Provider is unavailable."],
    ["account-provider-mismatch", "The Account belongs to a different Provider."],
    ["account-name-conflict", "This Account name is already in use."],
    ["account-has-resources", "This Account owns resources. Remove them first or select the option to remove them with the Account."],
    ["account-conflict", "This Account changed. Reopen it before making further changes."],
    ["vault-resource-conflict", "This record changed or was replaced. Reopen it before making further changes."],
    ["vault-passkey-conflict", "This passkey changed or was replaced. Reopen it before making further changes."],
    ["accounts-context-invalid", "This Accounts Profile is no longer active. Reopen Preferences in an active Profile."],
    ["accounts-worker-disconnected", "The Accounts Vault worker disconnected. Reopen the editor before continuing."],
    ["stale-session", "The Accounts Vault session ended or changed. Unlock it and reopen the editor."],
    ["authentication-required", "Unlock Accounts Vault to continue."],
    ["account-removal-locked", "Unlock Accounts Vault before removing this Account."],
    ["vault-algorithm-unsupported", "This browser does not support the selected signing algorithm."],
    ["vault-webauthn-failed", "The passkey interaction failed or was canceled."],
    ["vault-webauthn-unavailable", "Passkeys require a secure context and browser credential support."],
    ["connection-realm-mismatch", "The test URL must be within the Connection's realm."],
    ["accounts-mutation-indeterminate", "The change may already have completed. Check the current records before submitting it again."],
    ["connection-outcome-indeterminate", "The server may already have received the test request. Check the current test status before testing again."]
]);
const safeMessages = new Set([
    "A secret with this name already exists.",
    "Certificate requires a safe original filename.",
    "Check the provider configuration.",
    "Enter a secret value.",
    "Enter the master password.",
    "Select a certificate file.",
    "Select a file between 1 byte and 10 MiB.",
    "Select a hash algorithm.",
    "Select a key algorithm.",
    "Select a key size.",
    "Select a named curve.",
    "Select a provider and enter a realm URL.",
    "Test URL must be within the Connection's realm.",
    "The value must contain valid JSON.",
    "This Account is read-only in Preferences.",
    "This Connection provider requires an HTTPS realm.",
    "Vault is not initialized."
]);

export function accountPage(name) {
    return "page:x-accounts:/pages/preferences/" + name + ".js";
}

export function accountError(error, fallback) {
    // Present safe diagnostics for protected operations and keep request data out of errors.
    if (error?.name === "AbortError" || error?.name === "NotAllowedError") return fallback;
    return errors.get(error?.code) ?? (safeMessages.has(error?.message) ? error.message : fallback);
}

export function displayDate(value) {
    return value == null ? "Never" : new Date(value).toLocaleDateString();
}

export function displayDateTime(value, options) {
    return value == null ? "Never" : new Date(value).toLocaleString(undefined, options);
}

export function formatSessionDuration(minutes) {
    // Show durations exactly, including values outside the available presets.
    if (minutes % 1440 === 0) return minutes === 1440 ? "1 day" : `${minutes / 1440} days`;
    if (minutes % 60 === 0) return minutes === 60 ? "1 hour" : `${minutes / 60} hours`;
    return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

export function meetsPasswordMinimum(password) {
    // Count Unicode code points without transforming the password.
    let length = 0;
    for (const character of password) if (++length === MIN_PASSWORD_LENGTH) return true;
    return false;
}

export function passkeyEnrollmentSupported() {
    // Both registration and authentication require browser credential support.
    const credentials = globalThis.navigator?.credentials;
    return globalThis.isSecureContext === true && typeof credentials?.create === "function" && typeof credentials?.get === "function";
}

export function connectionTestDisplay({lastTestedAt, lastTestSucceeded}) {
    return {lastTested:displayDateTime(lastTestedAt), lastTestSucceeded,
        lastTestResult:lastTestSucceeded === true ? "Successful" : lastTestSucceeded === false ? "Failed" : "Not tested"};
}

export async function getAccount(accounts, id, signal) {
    // Never admit a missing or invalid UUID as a creation route.
    signal.throwIfAborted();
    if (typeof id !== "string" || id.length !== 36 || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(id)) {
        throw new Error("The Page requires a valid Account UUID.");
    }
    const account = await accounts.get(id);
    const info = await account?.getInfo();
    signal.throwIfAborted();
    if (!info) throw Object.assign(new Error(), {code:"account-not-found"});
    return {account, info};
}

export function editManualAccount(accounts, id, edit, signal) {
    // Signals belong in the public workflow options. The worker clones the edit payload.
    signal.throwIfAborted();
    return accounts.manage(id, {edit}, {provider:manualProvider, signal});
}

export function recordPreconditions(record) {
    return {expectedId:record.id, expectedRevision:record.revision};
}

export async function confirmResourceRemoval(dialog, kind, record, signal) {
    // Keep the observed record and session through confirmation before allowing a write.
    signal.throwIfAborted();
    const result = await dialog.confirm({title:"Remove " + kind + "?", variant:"yesno",
        message:"Permanently remove " + kind + " '" + record.name + "'?"});
    if (result !== "yes") return false;
    signal.throwIfAborted();
    return true;
}

export async function watchVaultResource(bus, {accountId, kind, resources, id, signal}, invalidate) {
    // Listen before loading the original snapshot so changes in flight are also checked.
    const changed = "accounts:resources-changed";
    const removed = "This record was removed or replaced. Close this editor.";
    let original, pending, changedDuringLoad = false;
    const refresh = async ({detail}) => {
        if (signal.aborted || detail?.accountId !== accountId || detail.kind !== kind) return;
        if (!original) {
            changedDuringLoad = true;
            return;
        }

        // Supersede older checks and read metadata in the admitted Account and session.
        pending?.abort();
        pending = new AbortController();
        const check = AbortSignal.any([signal, pending.signal]);
        let records;
        try {
            records = await resources.list({interactive:false, signal:check});
        } catch {
            if (!check.aborted) invalidate("Unable to verify this record. Reopen it before making further changes.");
            return;
        }
        if (check.aborted) return;
        const current = records.find(item => item.id === id);
        const named = records.find(item => item.name === original.name);
        if (!current || (named && named.id !== id)) invalidate(removed);
        else if (current.revision !== original.revision) invalidate(errors.get("vault-resource-conflict"));
    };
    const stop = () => bus.removeEventListener(changed, refresh);
    signal.throwIfAborted();
    bus.addEventListener(changed, refresh);
    signal.addEventListener("abort", stop, {once:true});
    try {
        const records = await resources.list({interactive:false, signal});
        signal.throwIfAborted();
        original = records.find(item => item.id === id);
        if (!original) invalidate(removed);
        else if (changedDuringLoad) await refresh({detail:{accountId, kind}});
        signal.throwIfAborted();
        return original;
    } catch (error) {
        stop();
        signal.removeEventListener("abort", stop);
        throw error;
    }
}

export function watchVaultSession(accounts, lifetime, invalidate) {
    // Watch only the session observed after Vault admission, and release the listener at disposal.
    const vault = accounts.vault;
    const signal = AbortSignal.any([lifetime, accounts.generationSignal, vault.generationSignal, vault.sessionSignal]);
    signal.throwIfAborted();
    signal.addEventListener("abort", () => {
        if (!lifetime.aborted) invalidate(accountError(signal.reason, "The Accounts Vault session ended or changed. Reopen this editor."));
    }, {once:true, signal:lifetime});
    return signal;
}

export async function vaultEditorAccess(accounts, collection, id, lifetime, invalidate) {
    // Admit the original Account and the exact unlocked worker session before loading protected data.
    const vault = accounts.vault;
    const generation = vault.generationSignal;
    await vault.ready();
    generation.throwIfAborted();
    if (vault.status !== "unlocked") throw Object.assign(new Error(), {code:"authentication-required"});
    const signal = watchVaultSession(accounts, lifetime, invalidate);
    const {account, info} = await getAccount(accounts, id, signal);
    if (info.provider !== manualProvider) throw new Error("This Account is read-only in Preferences.");
    return {resources:account[collection], accountDisplay:info.label === info.name ? info.name : info.name + " · " + info.label, signal,
        write:(method, ...args) => editManualAccount(accounts, id, {collection, method, args}, signal)};
}

export async function openUnlock(accounts, dialog, signal) {
    // Share explicit Preferences prompts and verify the Vault state after the dialog closes.
    const vault = accounts.vault;
    const generation = vault.generationSignal;
    await vault.ready();
    generation.throwIfAborted();
    signal.throwIfAborted();
    if (vault.status === "unlocked") return true;
    const href = vault.options.pageUnlock;
    if (!href) throw new Error("Accounts Vault unlock Page is not configured.");
    await awaitVaultUnlockDialog(dialog, href, generation, AbortSignal.any([signal, generation]));
    signal.throwIfAborted();
    generation.throwIfAborted();
    await vault.ready();
    signal.throwIfAborted();
    generation.throwIfAborted();
    return vault.status === "unlocked";
}
