import {serviceForConsumer} from "../services.js";

// class
export default class AuthenticatedFetch {

    // options schema
    static optionsSchema = {
        type:"object", 
        properties:{}, 
        additionalProperties:false
    };

    // fields
    #vault;
    #fetch;

    // ctor
    constructor({vault}) {
        // Keep one callable capability without exposing Vault to the consumer.
        this.#vault = vault;
        this.#fetch = (input, init) => this.fetch(input, init);
    }

    // methods
    fetch(input, init) {
        return this.#vault.connections.fetch(input, init);
    }

    [serviceForConsumer]() {
        return this.#fetch;
    }
}
