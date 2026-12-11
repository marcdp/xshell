import {accessIdentityResource} from "./vault.mjs";
import {indexedDBName} from "../../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/utils/storage-names.js";
import {isResourceMutation, resourceOptionSpecs} from "../../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/vault/protocol.js";

export function withTestIdentityProvider(Identities, dependencies) {
    // Let existing lifecycle and transport fixtures provide their edits through a configured workflow.
    const waiting = new Map();
    class FixtureProvider {
        static optionsSchema = {type:"object", additionalProperties:false};
        create({input}) { return {metadata:input.metadata ?? input}; }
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

export function managedVaultFixture(vault, manage, defaultOwner, config, profileId) {
    // Exercise the real document and worker validation with explicitly owned fixture resources.
    const options = {...resourceOptionSpecs, "connections.create":[1], "connections.has":[1], "connections.getInfo":[1],
        "connections.list":[0], "connections.update":[2], "connections.remove":[1], "connections.test":[0]};
    const database = indexedDBName("identities", config?.app?.basePath ?? "", profileId);
    const groups = {secrets:{}, keys:{}, certificates:{}, connections:{...vault.connections}};
    for (const [operation, [index]] of Object.entries(options)) {
        const [collection, method] = operation.split(".");
        groups[collection][method] = async (...args) => {
            const scope = args[index];
            const owner = scope && Object.getOwnPropertyDescriptor(scope, "identityId");
            const fallback = typeof defaultOwner === "function" ? defaultOwner() : defaultOwner;
            const id = owner?.value ?? (!owner && fallback);
            let fields = scope && typeof scope === "object" ? Object.getOwnPropertyDescriptors(scope) : undefined;
            const interaction = fields?.interactive;
            const interactive = interaction?.value ?? (operation === "secrets.get");
            if (interaction && typeof interaction.value === "boolean") delete fields.interactive;
            if (isResourceMutation(operation) && typeof id === "string" && /^[0-9a-f-]{36}$/u.test(id) && (!owner || owner.enumerable)) {
                if (fields) delete fields.identityId;
                args[index] = Object.defineProperties({interactive:false}, fields ?? {});
                return manage(id, identity => identity[collection][method](...args));
            }
            if (fallback && !owner && (scope === undefined || fields)) {
                fields = {...fields, identityId:{value:id, enumerable:true}};
            }
            args[index] = fields ? Object.defineProperties({}, fields) : scope;
            const signal = method === "test" ? args[1]?.signal ?? new AbortController().signal : undefined;
            if (method === "test") args.length = 1;
            return accessIdentityResource(vault, database, operation, args, {identityId:id, binding:{}, interactive, signal});
        };
    }
    return new Proxy(vault, {get(target, key) {
        if (Object.hasOwn(groups, key)) return groups[key];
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
