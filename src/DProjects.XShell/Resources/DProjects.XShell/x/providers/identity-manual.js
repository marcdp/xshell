import {identityHref} from "../utils/identity.js";

// consts
const resourceWrites = Object.freeze({
    secrets:["set", "remove"], 
    keys:["create", "update", "remove"], 
    certificates:["import", "update", "remove"], 
    connections:["create", "update", "remove"]
});

// class
export default class ManualIdentityProvider {
    // options schema
    static optionsSchema = {type:"object", additionalProperties:false};

    // fields
    #services;

    // ctor
    constructor(services, options) {
        this.#services = services;
    }

    // methods
    async create({input, signal}) {
        // Submit the same local metadata from the API or the stacked form.
        if (input?.metadata !== undefined) return {metadata:input.metadata};
        const params = typeof input?.initialName === "string" ? {"initial-name":input.initialName} : {};
        const metadata = await this.#services.resolve("navigation").navigate(
            {
                href:identityHref, 
                open:"stack", 
                waitForClose:true,
                nav:{title:"Add Identity"}, 
                params, 
                context:{creationSignal:signal}
            });
        if (metadata != null) return {metadata};
    }

    async manage(identity, {signal, input}) {
        // Apply an editor's submitted change inside the provider workflow.
        if (input?.edit !== undefined) return this.#edit(identity, input.edit, signal);

        // Open a stacked editor using the same route as a reload.
        const navigation = this.#services.resolve("navigation");
        const params = {"identity-id":identity.id};
        if (input?.resource === "connection") {
            // A caller can suggest a Connection definition. Its owner still comes from the current workflow.
            const vault = this.#services.resolve("vault");
            await vault.ready();
            if (vault.status !== "unlocked" && vault.options.pageUnlock) {
                await this.#services.resolve("dialog").open({href:vault.options.pageUnlock});
            }
            signal.throwIfAborted();
            if (vault.status !== "unlocked") return;
            if (typeof input.initialName === "string") params["initial-name"] = input.initialName;
            if (typeof input.initialRealm === "string") params["initial-realm"] = input.initialRealm;
            return navigation.navigate({href:"page:x:/pages/preferences/vault-connection.js", open:"stack", waitForClose:true, params});
        }
        return navigation.navigate({href:identityHref, open:"stack", waitForClose:true, nav:{title:"Manage Identity"}, params});
    }

    // methods private
    async #edit(identity, {collection, method, args}, signal) {
        // Admit only the editor's mutations. The scoped APIs validate the operation and its preconditions.
        if (!Array.isArray(args)) throw new TypeError("Invalid Manual Identity edit.");
        const metadata = collection === undefined && method === "update";
        const resource = typeof collection === "string" && Object.hasOwn(resourceWrites, collection) && resourceWrites[collection].includes(method);
        if (!metadata && !resource) throw new TypeError("Unsupported Manual Identity edit.");
        try {
            signal.throwIfAborted();
            const value = metadata ? await identity.update(...args) : await identity[collection][method](...args);
            return {ok:true, value};
        } catch (error) {
            // Return actionable validation and conflict errors to the submitting editor.
            return {ok:false, error};
        }
    }
}
