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
        async read(names, read, check, signal, missing) {
            const result = await storage.inspect(names, batch(names, read, null, check, check && track), signal);
            return result ?? missing;
        },
        write(names, read, write, check, signal) {
            return storage.write(names, batch(names, read, write, check, track), signal);
        },
        async drain() {
            // By invocation time revocation has prevented any more transactions on the retired signal.
            await Promise.all(active);
        }
    };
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
