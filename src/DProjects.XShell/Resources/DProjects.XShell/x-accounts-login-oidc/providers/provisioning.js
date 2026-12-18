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

export async function provisioning(url, {accessToken, tokenType, expiresAt}, validator, signal) {
    try {
        // Request resources for the configured API audience via the intended endpoint only.
        if (typeof accessToken !== "string" || !/^[A-Za-z0-9._~+/-]+=*$(?![\s\S])/u.test(accessToken) ||
            typeof tokenType !== "string" || tokenType.toLowerCase() !== "bearer" ||
            (expiresAt !== undefined && (!Number.isFinite(expiresAt) || expiresAt <= Date.now() / 1000))) {
            throw new Error();
        }
        const response = await fetch(url, {method:"GET", headers:{Accept:"application/json", Authorization:"Bearer " + accessToken},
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

        // Write through the pending Account handle so Accounts can publish or roll back the complete owner.
        return async (account, {signal}) => {
            for (const {name, value} of secrets) {
                signal.throwIfAborted();
                await account.secrets.set(name, value, {createOnly:true});
            }
            for (const {name, ...options} of connections) {
                signal.throwIfAborted();
                await account.connections.create(name, options);
            }
        };
    } catch {
        signal.throwIfAborted();
        throw new Error("The provisioning endpoint did not return authorized Account resources.");
    }
}
