export function withTestIdentityProvider(Identities, dependencies) {
    // Let existing lifecycle and transport fixtures provide their edits through a configured workflow.
    const waiting = new Map();
    class FixtureProvider {
        static optionsSchema = {type:"object", additionalProperties:false};
        create({input, stage}) { return stage(input.metadata ?? input); }
        async manage(identity) {
            const queue = waiting.get(identity.id);
            const {operation, result} = queue.shift();
            try { result.resolve(await operation(identity)); }
            catch (error) { result.reject(error); }
        }
    }
    const service = new Identities({...dependencies, loader:{load:async () => FixtureProvider},
        jsonValidator:{validate:() => ({valid:true})}}, {providers:{manual:{label:"Fixture", implementation:"/fixture-provider.js"}}});
    async function manage(id, operation) {
        const result = Promise.withResolvers();
        void result.promise.catch(() => {});
        const queue = waiting.get(id) ?? [];
        waiting.set(id, queue);
        const task = {operation, result};
        queue.push(task);
        try {
            await service.manage(id);
            return await result.promise;
        } finally {
            const index = queue.indexOf(task);
            if (index >= 0) queue.splice(index, 1);
            if (!queue.length) waiting.delete(id);
        }
    }
    return {service, manage};
}

export function managedVaultFixture(vault, manage) {
    // Keep malformed requests on the public proxy and route valid fixture edits to the test workflow.
    const methods = {
        secrets:{set:2, remove:1}, keys:{create:1, update:2, remove:1},
        certificates:{import:2, update:2, remove:1}, connections:{create:1, update:2, remove:1}
    };
    const collections = Object.fromEntries(Object.entries(methods).map(([collection, operations]) => {
        const group = {...vault[collection]};
        for (const [method, index] of Object.entries(operations)) group[method] = async (...args) => {
            const scope = args[index], owner = scope && Object.getOwnPropertyDescriptor(scope, "identityId");
            if (!owner || !owner.enumerable || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(owner.value)) {
                return vault[collection][method](...args);
            }
            const fields = Object.getOwnPropertyDescriptors(scope);
            delete fields.identityId;
            fields.interactive = {value:false, enumerable:true};
            args[index] = Object.defineProperties({}, fields);
            return manage(owner.value, identity => identity[collection][method](...args));
        };
        return [collection, group];
    }));
    return new Proxy(vault, {get(target, key) {
        if (Object.hasOwn(collections, key)) return collections[key];
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    }});
}

export function managedFixtureHandle(handle, manage) {
    // Older fixtures use the same local facade for read and write scenarios. Open a workflow for each fixture write.
    if (!handle) return handle;
    const groups = {
        secrets:["set", "remove"], keys:["create", "update", "remove"],
        certificates:["import", "update", "remove"], connections:["create", "update", "remove"]
    };
    const owned = Object.fromEntries(Object.entries(groups).map(([collection, methods]) => [collection, Object.freeze({
        ...handle[collection], ...Object.fromEntries(methods.map(method => [method, (...args) => {
            if (method === "import" && args[1] instanceof Uint8Array) args[1] = args[1].slice();
            return manage(handle.id, identity => identity[collection][method](...args));
        }]))
    })]));
    return Object.freeze({...handle, ...owned});
}
