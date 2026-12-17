import {checkAccountName} from "./accounts/metadata.js";
import {accountsError} from "./accounts/protocol.js";
import {checkResourceName, isRecord} from "./accounts/resources/protocol.js";

// class
export default class AuthFetch {

    // options schema
    static optionsSchema = {type:"object", properties:{}, additionalProperties:false};

    // fields
    #accounts;

    // ctor
    constructor({accounts}) {
        this.#accounts = accounts;
    }

    // methods
    async fetch(input, init) {
        // Require two explicit names in the same options record used by Connection Fetch.
        if (!isRecord(init)) throw new TypeError("Auth Fetch options must be an object with Account and Connection names.");
        const {account, ...options} = Object.getOwnPropertyDescriptors(init);
        const name = checkAccountName(account?.enumerable ? account.value : undefined);
        const connection = options.connection;
        checkResourceName(connection?.enumerable ? connection.value : undefined, "Connection");

        // Resolve the current Account and preserve option descriptors for Connection Fetch validation.
        const owner = await this.#accounts.getByName(name);
        if (!owner) throw accountsError("account-not-found", "Account not found.");
        return owner.connections.fetch(input, Object.defineProperties({}, options));
    }
}
