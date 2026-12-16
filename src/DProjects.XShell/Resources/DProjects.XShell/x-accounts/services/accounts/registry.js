import {accountSnapshot, accountMetadata, accountRemovalOptions, accountRevisionPreconditions, checkAccountName, checkAccountProvider, validAccountId} from "./metadata.js";
import {accountsError} from "./protocol.js";
import {ACCOUNT_STORE, OWNER_INDEX, RESOURCE_STORES} from "./storage.js";

export function checkAccountId(id) {
    // Reject malformed UUIDs before producing untyped IndexedDB lookup errors.
    if (!validAccountId(id)) throw new TypeError("Invalid Account UUID.");
    return id;
}

function readAccount(record) {
    // Validate the complete record before excluding a pending Account from discovery.
    if (record === undefined) return;
    if (record?.pending === true) {
        const {pending, ...metadata} = record;
        accountSnapshot(metadata);
        return;
    }
    return accountSnapshot(record);
}

function requireAccount(record, revision) {
    // Compare the revision against the authoritative record in the writing transaction.
    const account = readAccount(record);
    if (!account) throw accountsError("account-not-found", "Account not found.");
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

export async function createAccount(storage, signal, provider, options) {
    // Allocate UUID, revision and timestamps in the worker and leave name uniqueness to the database.
    const metadata = accountMetadata(options, true);
    const date = new Date().toISOString();
    const account = accountSnapshot({id:crypto.randomUUID(), ...metadata, provider:checkAccountProvider(provider),
        createdAt:date, modifiedAt:date, lastUsedAt:null, revision:1});
    await storage.write(ACCOUNT_STORE, (transaction, observe) => {
        const store = transaction.objectStore(ACCOUNT_STORE);
        observe(store.get(account.id), current => {
            if (current !== undefined) throw accountsError("account-id-conflict", "Account UUID collision. Retry creation.");
            observe(store.add(account), undefined, error => error.name === "ConstraintError"
                ? accountsError("account-name-conflict", "The Account name is already in use.") : error);
        });
    }, signal);
    return {account, change:{id:account.id, action:"created"}};
}

export async function updateAccount(storage, signal, id, provider, options, preconditions) {
    // Apply validated partial edits without accepting changes to the immutable fields.
    checkAccountId(id);
    checkAccountProvider(provider);
    const changes = accountMetadata(options, false);
    const revision = accountRevisionPreconditions(preconditions)?.expectedRevision;
    return storage.write(ACCOUNT_STORE, (transaction, observe, result) => {
        const store = transaction.objectStore(ACCOUNT_STORE);
        observe(store.get(id), record => {
            const current = requireAccount(record, revision);
            // This equality check protects persisted ownership. Milestone C must authenticate the Provider workflow before dispatch.
            if (current.provider !== provider) throw accountsError("account-provider-mismatch", "The Account belongs to a different provider.");
            const changed = Object.entries(changes).some(([key, value]) => key === "claims"
                ? JSON.stringify(value) !== JSON.stringify(current.claims) : value !== current[key]);
            if (!changed) return result({account:current});
            const modifiedAt = new Date(Math.max(Date.now(), Date.parse(current.modifiedAt) + 1)).toISOString();
            const account = accountSnapshot({...current, ...changes, modifiedAt, revision:current.revision + 1});
            observe(store.put(account));
            result({account, change:{id, action:"updated"}});
        });
    }, signal);
}

export async function removeAccount(storage, signal, id, options) {
    // Serialize the owning Account and all resource-store checks in one transaction.
    checkAccountId(id);
    const {cascade, expectedRevision} = accountRemovalOptions(options);
    await storage.write([ACCOUNT_STORE, ...RESOURCE_STORES], (transaction, observe) => {
        const store = transaction.objectStore(ACCOUNT_STORE);
        observe(store.get(id), record => {
            requireAccount(record, expectedRevision);
            let remaining = RESOURCE_STORES.length;
            for (const name of RESOURCE_STORES) {
                observe(transaction.objectStore(name).index(OWNER_INDEX).count(id), count => {
                    // Authenticated cascade deletion is admitted only after the Vault and resource integration.
                    if (count) throw cascade
                        ? accountsError("accounts-cascade-unavailable", "Removing owned resources requires Accounts Vault integration.")
                        : accountsError("account-has-resources", "The Account owns resources.");
                    if (--remaining === 0) observe(store.delete(id));
                });
            }
        });
    }, signal);
    return {change:{id, action:"removed"}};
}
