import {accountsError, writerLockName} from "../protocol.js";
import {hasOnlyAccountFields} from "../metadata.js";
import {clearVaultStorage} from "../storage.js";
import {RESET_PHASES} from "./protocol.js";

const lockName = database => "xshell:accounts-reset:" + database;

export function checkReset(options) {
    // Require the single own enumerable data property specified by the contract.
    if (!hasOnlyAccountFields(options, ["confirm"]) || Object.keys(options).length !== 1 || options.confirm !== true) {
        throw new TypeError("Accounts reset requires explicit {confirm:true}.");
    }
}

export function observeReset(scope, signal, observe) {
    // Broadcasts report progress only. Locks and Profile admission remain authoritative.
    const name = lockName(scope.name);
    const channel = new BroadcastChannel(name);
    let active;
    channel.onmessage = ({data}) => {
        if (!data || typeof data.id !== "string" || !["accounts", "vault"].includes(data.scope) || !RESET_PHASES.includes(data.phase)) return;
        const {id, scope, phase} = data;
        if (active && active.id !== id && phase !== "preparing") return;
        const detail = {scope, phase, ...(typeof data.code === "string" && {code:data.code})};
        observe(detail);
        if (!["preparing", "deleting", "blocked"].includes(phase)) { active = undefined; return; }
        if (active?.id === id) return;
        const watch = active = {id};
        // An initiating tab can disappear without publishing a terminal progress notification.
        void navigator.locks.request(name, {mode:"shared", signal}, () => {
            if (active === watch) {
                active = undefined;
                observe({scope, phase:"idle"});
            }
        }).catch(() => {});
    };
    signal.addEventListener("abort", () => channel.close(), {once:true});
}

export async function resetStorage(scope, kind, signal, observe, invalidateAccounts) {
    // Lock order: Profile, reset intent, worker writer, and then the document storage barrier for full reset.
    const {name, maintenance} = scope;
    const failure = () => accountsError("vault-reset-preparation-failed", "Could not drain Accounts storage for reset.");
    if (!maintenance.storageMaintenanceAvailable()) throw failure();
    const reset = lockName(name);
    return scope.inProfile(() => navigator.locks.request(reset, {ifAvailable:true}, async lock => {
        signal.throwIfAborted();
        if (!lock) throw accountsError("vault-reset-busy", "Accounts storage maintenance is already in progress.");
        const channel = new BroadcastChannel(reset);
        const id = crypto.randomUUID();
        const progress = (phase, code) => {
            const detail = {scope:kind, phase, ...(code && {code})};
            observe(detail);
            try { channel.postMessage({id, ...detail}); } catch { /* Notification failure cannot change the operation's outcome. */ }
        };
        progress("preparing");
        try {
            const full = kind === "accounts";
            await maintenance.maintainStorage(full ? [name] : [], signal, async () => {
                // Once submitted, wait for the real native outcome and retain every maintenance lock.
                signal.throwIfAborted();
                if (full) invalidateAccounts();
                progress("deleting");
                const settled = new AbortController().signal;
                if (full) await maintenance.deleteDatabase(name, () => progress("blocked", "vault-reset-blocked"));
                else await clearVaultStorage(name, settled);
            }, failure, {vault:writerLockName(name)});
            progress("completed");
        } catch (error) {
            progress("failed", error.code ?? "vault-reset-failed");
            if (error.code || signal.aborted) throw error;
            throw accountsError("vault-reset-failed", "Accounts storage reset could not be confirmed.");
        } finally { channel.close(); }
    }), signal);
}
