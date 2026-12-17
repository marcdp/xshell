import {requireAccount} from "../registry.js";
import {ACCOUNT_STORE} from "../storage.js";
import {shouldUpdateLastUsedAt} from "../resources/records.js";

export default function vaultStorage(storage) {
    // Track native transaction settlement separately from the request and its asynchronous cryptography.
    const active = new Set();
    const track = transaction => {
        const {promise, resolve} = Promise.withResolvers();
        active.add(promise);
        const settle = () => {
            transaction.removeEventListener("complete", settle);
            transaction.removeEventListener("abort", settle);
            active.delete(promise);
            resolve();
        };
        transaction.addEventListener("complete", settle);
        transaction.addEventListener("abort", settle);
    };
    return {
        track,
        async read(names, read, check, signal, missing) {
            const result = await storage.inspect(names, batch(names, read, null, check, check && track), signal);
            return result ?? missing;
        },
        write(names, read, write, check, signal) {
            return storage.write(names, batch(names, read, write, check, track), signal);
        },
        readOwned(name, read, check, session) {
            return storage.inspect([name, ACCOUNT_STORE], owned(name, read, null, check, session), session.signal);
        },
        writeOwned(name, read, write, check, session, usedAt) {
            return storage.write([name, ACCOUNT_STORE], owned(name, read, write, check, session, usedAt), session.signal);
        },
        async drain() {
            // By invocation time revocation has prevented any more transactions on the retired signal.
            await Promise.all(active);
        }
    };

    function owned(name, read, write, check, session, usedAt) {
        // The Account and its resource participate in the same native transaction.
        return (transaction, observe, result) => {
            track(transaction);
            check();
            const accounts = transaction.objectStore(ACCOUNT_STORE);
            observe(accounts.get(session.accountId), record => {
                const account = requireAccount(record, undefined, session.workflow);
                const trackUsage = usedAt !== undefined && shouldUpdateLastUsedAt(account.lastUsedAt, usedAt);
                batch(name, read, trackUsage ? (store, current) => {
                    // Attribute qualifying usage to its Account in the same commit as the resource update.
                    const saved = write(store, current);
                    return saved && [saved, accounts.put({...record, lastUsedAt:new Date(usedAt).toISOString()})];
                } : write, check)(transaction, observe, result);
            });
        };
    }
}

function batch(names, read, write, check, track) {
    // Read every input and run the commit guard while the same native transaction is active.
    return (transaction, observe, result) => {
        track?.(transaction);
        check?.();
        const store = transaction.objectStore(Array.isArray(names) ? names[0] : names);
        const accept = value => {
            check?.();
            if (!write) return result(value);
            for (const request of [].concat(write(store, value, transaction) ?? [])) observe(request, check);
        };
        if (!read) return accept();
        const requests = read(store, transaction);
        if (!Array.isArray(requests)) return observe(requests, accept);
        const values = [];
        let remaining = requests.length;
        for (const [index, request] of requests.entries()) observe(request, value => {
            values[index] = value;
            if (--remaining === 0) accept(values);
        });
    };
}
