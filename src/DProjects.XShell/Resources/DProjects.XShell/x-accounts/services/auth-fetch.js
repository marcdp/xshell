import {accountsError} from "./accounts/protocol.js";
import {isRecord} from "./accounts/resources/protocol.js";

// class
export default class AuthFetch {

    // options schema
    static optionsSchema = {type:"object", properties:{}, additionalProperties:false};

    // fields
    #accounts;
    #config;
    #resolver;

    // ctor
    constructor({accounts, config, resolver}) {
        this.#accounts = accounts;
        this.#config = config;
        this.#resolver = resolver;
    }

    // methods
    async fetch(input, init) {
        // Native Fetch handles requests without a Connection reference.
        if (init == null) return fetch(input, init);
        if (!isRecord(init) || Object.hasOwn(init, "account")) throw new TypeError("Auth Fetch options must use connection as the only selection option.");
        const {connection: reference, ...options} = Object.getOwnPropertyDescriptors(init);
        if (reference && (!reference.enumerable || !Object.hasOwn(reference, "value"))) {
            throw new TypeError("Auth Fetch connection must be an enumerable data property.");
        }
        if (reference?.value == null || reference.value === "") return fetch(input, init);

        // Keep Request options intact for Connection Fetch and forward only the local Connection name.
        const {url} = this.#resolver.resolve("esm:" + this.#config.xshell.assets.path + "/utils/connection.js");
        const {parseAccountConnectionReference} = await import(url);
        const {account, connection} = parseAccountConnectionReference(reference.value);
        const owner = await this.#accounts.getByName(account);
        if (!owner) throw accountsError("account-not-found", "Account not found.");
        const forwarded = Object.defineProperties({}, options);
        if (connection !== undefined) forwarded.connection = connection;
        return owner.connections.fetch(input, forwarded);
    }
}
