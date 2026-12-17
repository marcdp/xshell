import {checkCredentials, checkPasskeyArguments, DEFAULT_SESSION_MINUTES, validSnapshot, STATUS_EVENT, SETTINGS_EVENT,
    RESOURCES_EVENT, GENERATION_EVENT, RESET_EVENT} from "./protocol.js";
import {validAccountId} from "../metadata.js";

const initial = Object.freeze({status:"unknown", sessionExpiresAt:null, sessionMinutes:DEFAULT_SESSION_MINUTES, epoch:0});

export function accountsVault(request, reset, notify, options) {
    // The facade holds only public metadata; transport callbacks are internal to the Accounts client.
    let snapshot = initial, generation = new AbortController(), session = new AbortController(), resetProgress = null;
    const call = (name, args) => request("vault." + name, structuredClone(args));
    const credential = (method, value) => {
        checkCredentials(method, value);
        return call(method, [value]);
    };
    const protect = async (method, args) => {
        // Pin the observed worker and epoch before a protected call can yield to transport admission.
        const values = structuredClone(args);
        if (snapshot === initial || snapshot.status === "unknown") await call("ready", []);
        const {instance, epoch} = snapshot;
        return request("vault." + method, values, {instance, epoch});
    };
    const passkeys = Object.freeze({
        add(options) {
            // Validate enrollment credentials before passing them to the worker.
            checkCredentials("passkeys.add", options);
            return protect("passkeys.add", [options]);
        },
        list() { return call("passkeys.list", []); },
        update(id, options, preconditions) {
            // Keep the conditional registration snapshot intact through admission.
            const args = [id, options, preconditions];
            checkPasskeyArguments("passkeys.update", args);
            return protect("passkeys.update", args);
        },
        remove(id, preconditions) {
            // Reject incomplete revision preconditions before submission.
            const args = [id, preconditions];
            checkPasskeyArguments("passkeys.remove", args);
            return protect("passkeys.remove", args);
        }
    });
    const settings = Object.freeze({pageUnlock:options?.pageUnlock ?? null, pageManager:options?.pageManager ?? null});
    for (const page of Object.values(settings)) {
        if (page !== null && (typeof page !== "string" || !page.length)) throw new TypeError("Invalid Accounts Vault Page reference.");
    }
    const api = Object.freeze({
        get status() { return snapshot.status; },
        get options() { return settings; },
        get generationSignal() { return generation.signal; },
        get sessionSignal() { return session.signal; },
        get sessionMinutes() { return snapshot.sessionMinutes; },
        get sessionExpiresAt() { return snapshot.sessionExpiresAt; },
        get resetProgress() { return resetProgress; },
        passkeys,
        ready() { return call("ready", []); },
        initialize(options) { return credential("initialize", options); },
        unlock(options) { return credential("unlock", options); },
        unlockWithPasskey(options = {}) { return credential("unlockWithPasskey", options); },
        lock() { return call("lock", []); },
        changePassword(options) {
            // Password changes require an admitted authenticated session.
            checkCredentials("changePassword", options);
            return protect("changePassword", [options]);
        },
        setSessionMinutes(minutes) { return protect("setSessionMinutes", [minutes]); },
        reset(options) { return reset("vault", options); }
    });

    return {
        api,
        async admission() {
            if (snapshot === initial || snapshot.status === "unknown") await call("ready", []);
            const {instance, epoch, status} = snapshot;
            return {instance, epoch, status};
        },
        observe(value, event, detail) {
            // MessagePort ordering and worker epoch prevent old sessions from replacing newer state.
            if (!validSnapshot(value) || (snapshot.instance && value.instance !== snapshot.instance) || value.epoch < snapshot.epoch) return;
            const statusChanged = value.status !== snapshot.status || value.sessionExpiresAt !== snapshot.sessionExpiresAt;
            if (value.epoch !== snapshot.epoch) {
                session.abort();
                session = new AbortController();
            }
            snapshot = Object.freeze(value);
            if (event === STATUS_EVENT || statusChanged) notify(STATUS_EVENT, {status:snapshot.status, sessionExpiresAt:snapshot.sessionExpiresAt});
            if (event === SETTINGS_EVENT) notify(event, {sessionMinutes:snapshot.sessionMinutes});
            if (event === RESOURCES_EVENT && detail?.kind === "passkey" && ["saved", "removed"].includes(detail.action)) {
                notify(event, {kind:"passkey", action:detail.action});
            } else if (event === RESOURCES_EVENT && validAccountId(detail?.accountId) &&
                ["secret", "key", "certificate", "connection"].includes(detail.kind) &&
                (["saved", "removed"].includes(detail.action) || (detail.kind === "connection" && detail.action === "tested"))) {
                notify(event, {kind:detail.kind, action:detail.action, accountId:detail.accountId});
            }
        },
        invalidate() {
            // Transport loss affects only worker and session lifetimes.
            const changed = snapshot.status !== "unknown";
            snapshot = initial;
            generation.abort();
            session.abort();
            generation = new AbortController();
            session = new AbortController();
            notify(GENERATION_EVENT, {});
            if (changed) notify(STATUS_EVENT, {status:"unknown", sessionExpiresAt:null});
        },
        progress(detail) {
            // The Vault progress property follows Vault-only maintenance.
            if (detail.scope === "vault") resetProgress = ["preparing", "deleting", "blocked"].includes(detail.phase) ? detail.phase : null;
            notify(RESET_EVENT, detail);
        }
    };
}
