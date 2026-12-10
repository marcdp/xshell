const slug = {type:"string", pattern:"^[a-z0-9]+(?:-[a-z0-9]+)*$(?![\\s\\S])"};
const secret = {type:"object", additionalProperties:false, required:["name", "value"],
    properties:{name:slug, value:{type:"string"}}};
const connection = {type:"object", additionalProperties:false, required:["name", "realm", "authType", "authInfo"], properties:{
    name:slug, realm:{type:"string", minLength:1}, authType:{type:"string", minLength:1}, authInfo:{type:"object"},
    label:{type:"string"}, description:{type:"string"}
}};
const schema = {type:"object", additionalProperties:false, required:["version"], properties:{
    version:{const:1}, secrets:{type:"array", maxItems:100, items:secret}, connections:{type:"array", maxItems:100, items:connection}
}};

export async function provisioning(url, user, validator, signal) {
    try {
        // Request resources for the configured API audience via the intended endpoint only.
        if (typeof user.access_token !== "string" || !user.access_token || user.expired || user.token_type?.toLowerCase() !== "bearer") {
            throw new Error();
        }
        const response = await fetch(url, {method:"GET", headers:{Accept:"application/json", Authorization:"Bearer " + user.access_token},
            credentials:"omit", redirect:"error", cache:"no-store", referrerPolicy:"no-referrer",
            signal:AbortSignal.any([signal, AbortSignal.timeout(15_000)])});
        if (!response.ok || response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
            throw new Error();
        }
        const data = await response.json();
        signal.throwIfAborted();
        if (!validator.validate(data, schema).valid) throw new Error();
        const {secrets = [], connections = []} = data;
        for (const entries of [secrets, connections]) {
            if (new Set(entries.map(({name}) => name)).size !== entries.length) throw new Error();
        }
        if (!secrets.length && !connections.length) return;

        // Publish via the Identities service's pending owner. Vault validates each Connection and its credentials.
        return async (identity, {signal}) => {
            for (const {name, value} of secrets) {
                signal.throwIfAborted();
                await identity.secrets.set(name, value, {createOnly:true});
            }
            for (const {name, ...options} of connections) {
                signal.throwIfAborted();
                await identity.connections.create(name, options);
            }
        };
    } catch {
        signal.throwIfAborted();
        throw new Error("The provisioning endpoint did not return authorized Identity resources.");
    }
}
