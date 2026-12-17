import {accountSnapshot, accountMetadata, accountRemovalOptions, accountRevisionPreconditions, checkAccountName, checkAccountProvider, validAccountId} from "./metadata.js";
import {accountsError} from "./protocol.js";
import {ACCOUNT_STORE, OWNER_INDEX, RESOURCE_STORES} from "./storage.js";

export function checkAccountId(id) {
    // Reject malformed UUIDs before producing untyped IndexedDB lookup errors.
    if (!validAccountId(id)) throw new TypeError("Invalid Account UUID.");
    return id;
}

function readAccount(record, includePending = false) {
    // Validate the complete record before excluding a pending Account from discovery.
    if (record === undefined) return;
    if (record?.pending === true) {
        const {pending, ...metadata} = record;
        const account = accountSnapshot(metadata);
        return includePending ? account : undefined;
    }
    return accountSnapshot(record);
}

export function requireAccount(record, revision, workflow) {
    // Compare the revision against the authoritative record in the writing transaction.
    workflow?.check();
    const account = readAccount(record, workflow?.pending === true);
    if (!account) throw accountsError("account-not-found", "Account not found.");
    if (workflow && (account.id !== workflow.id || account.provider !== workflow.provider ||
        (record.pending === true) !== workflow.pending)) throw accountsError("account-management-required", "Account Provider authority changed.");
    if (revision !== undefined && account.revision !== revision) {
        throw accountsError("account-conflict", "The Account changed. Refresh its metadata and retry.");
    }
    return account;
}

export function readAccounts(storage, signal, lookup, key) {
    // Keep metadata operations independent of worker availability and Vault authentication.
    return storage.read((transaction, observe, result) => {
        const store = transaction.objectStore(ACCOUNT_STORE);
        if (lookup === "list") {
            observe(store.getAll(), records => result(records.map(readAccount).filter(Boolean).sort((a, b) => a.name < b.name ? -1 : 1)));
        } else {
            const request = lookup === "name" ? store.index("name").get(checkAccountName(key)) : store.get(checkAccountId(key));
            observe(request, record => result(readAccount(record)));
        }
    }, signal);
}

export async function createAccount(storage, signal, provider, options, workflow) {
    // Allocate UUID, revision and timestamps in the worker and leave name uniqueness to the database.
    const metadata = accountMetadata(options, true);
    const date = new Date().toISOString();
    const account = accountSnapshot({id:crypto.randomUUID(), ...metadata, provider:checkAccountProvider(provider),
        createdAt:date, modifiedAt:date, lastUsedAt:null, revision:1});
    if (workflow) workflow.id = account.id;
    await storage.write(ACCOUNT_STORE, (transaction, observe) => {
        workflow?.track(transaction);
        const store = transaction.objectStore(ACCOUNT_STORE);
        observe(store.get(account.id), current => {
            workflow?.check();
            if (current !== undefined) throw accountsError("account-id-conflict", "Account UUID collision. Retry creation.");
            observe(store.add(workflow?.pending ? {...account, pending:true} : account), workflow?.check, error => error.name === "ConstraintError"
                ? accountsError("account-name-conflict", "The Account name is already in use.") : error);
        });
    }, signal);
    return {account, change:{id:account.id, action:"created"}};
}

export async function publishAccount(storage, signal, workflow) {
    // Publish the reservation only while the original workflow is still admitted.
    return storage.write(ACCOUNT_STORE, (transaction, observe, result) => {
        workflow.track(transaction);
        const store = transaction.objectStore(ACCOUNT_STORE);
        observe(store.get(workflow.id), record => {
            const account = requireAccount(record, undefined, workflow);
            observe(store.put(account), workflow.check);
            result({account, change:{id:account.id, action:"created"}});
        });
    }, signal);
}

export async function updateAccount(storage, signal, workflow, options, preconditions) {
    // Apply validated partial edits without accepting changes to the immutable fields.
    const {id} = workflow;
    const changes = accountMetadata(options, false);
    const revision = accountRevisionPreconditions(preconditions)?.expectedRevision;
    return storage.write(ACCOUNT_STORE, (transaction, observe, result) => {
        workflow.track(transaction);
        const store = transaction.objectStore(ACCOUNT_STORE);
        observe(store.get(id), record => {
            const current = requireAccount(record, revision, workflow);
            const changed = Object.entries(changes).some(([key, value]) => key === "claims"
                ? JSON.stringify(value) !== JSON.stringify(current.claims) : value !== current[key]);
            if (!changed) return result({account:current});
            const modifiedAt = new Date(Math.max(Date.now(), Date.parse(current.modifiedAt) + 1)).toISOString();
            const account = accountSnapshot({...current, ...changes, modifiedAt, revision:current.revision + 1});
            observe(store.put(account), workflow.check);
            result({account, change:{id, action:"updated"}});
        });
    }, signal);
}

export async function removeAccount(storage, signal, id, options, check, track, pending = false) {
    // Serialize the owning Account and all resource-store checks in one transaction.
    checkAccountId(id);
    const {cascade, expectedRevision} = accountRemovalOptions(options);
    const removed = [];
    await storage.write([ACCOUNT_STORE, ...RESOURCE_STORES], (transaction, observe) => {
        track(transaction);
        const store = transaction.objectStore(ACCOUNT_STORE);
        observe(store.get(id), record => {
            check?.();
            if (pending && record?.pending !== true) return;
            if (pending) readAccount(record, true);
            else requireAccount(record, expectedRevision);
            let remaining = RESOURCE_STORES.length;
            for (const name of RESOURCE_STORES) {
                const owned = transaction.objectStore(name);
                const index = owned.index(OWNER_INDEX);
                observe(cascade ? index.getAllKeys(id) : index.count(id), matches => {
                    check?.();
                    if (!cascade && matches) throw accountsError("account-has-resources", "The Account owns resources.");
                    if (cascade && matches.length) {
                        removed.push(name);
                        for (const key of matches) observe(owned.delete(key), check);
                    }
                    if (--remaining === 0) observe(store.delete(id), check);
                });
            }
        });
    }, signal);
    return {change:{id, action:"removed"}, removed};
}

export function pendingAccounts(storage, signal) {
    // Recovery only considers validated, hidden reservations.
    return storage.read((transaction, observe, result) => {
        observe(transaction.objectStore(ACCOUNT_STORE).getAll(), rows =>
            result(rows.filter(row => row?.pending === true).map(row => readAccount(row, true).id)));
    }, signal).then(ids => ids ?? []);
}
