// class
export default class {
    // options schema
    static optionsSchema = {type:"object", additionalProperties:false, required:["label"], properties:{label:{type:"string"}}};

    // fields
    #label;
    #retired;

    // ctor
    constructor(services, options) {
        if (!services.has("jsonValidator")) throw new Error("Missing worker dependency");
        this.#label = options.label;
    }

    // methods
    create({input}) {
        // Provision through the worker capability and optionally hold publication for a visibility check.
        if (!input) return;
        return {metadata:{name:input.name, label:this.#label}, provision:async account => {
            this.#retired = account;
            if (account.update || account.connections.fetch) throw new Error("Pending authority exceeds its scope");
            await account.secrets.set("example", "private fixture value");
            if (!input.pause) return;
            const channel = new BroadcastChannel("accounts-service-provider");
            await new Promise(resolve => {
                channel.onmessage = ({data}) => { if (data === account.id) resolve(); };
                channel.postMessage({id:account.id});
            }).finally(() => channel.close());
        }};
    }

    async manage(account, {input}) {
        // Check a retained provisioning capability separately from the fresh management capability.
        if (input === "check-retired") {
            try { await this.#retired.secrets.set("stale", true); }
            catch (error) { return error.code; }
            throw new Error("Retired authority was accepted");
        }
        return account.update({label:input.label});
    }
}
