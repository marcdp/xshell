export default function vaultStorage(storage) {
    // Adapt the legacy Vault's synchronous request batches to the Accounts transaction runner.
    return {
        async read(names, read, check, signal, missing) {
            const result = await storage.inspect(names, batch(names, read, null, check), signal);
            return result ?? missing;
        },
        write(names, read, write, check, signal) {
            return storage.write(names, batch(names, read, write, check), signal);
        }
    };
}

function batch(names, read, write, check) {
    // Read every input and run the commit guard while the same native transaction is active.
    return (transaction, observe, result) => {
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
