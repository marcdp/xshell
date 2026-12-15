import LoginClient from "../utils/login-client.js";

// class
export default class Login {
    // options schema
    static optionsSchema = {type:"object", additionalProperties:false};

    // fields
    #navigation;

    // ctor
    constructor({navigation}) {
        this.#navigation = navigation;
    }

    // methods
    async authenticate(options) {
        // Validate the trusted input before opening a Page or dispatching a request.
        let endpoint, label, signal;
        try {
            const prototype = options && Object.getPrototypeOf(options);
            if (!options || (prototype !== Object.prototype && prototype !== null) || !Object.hasOwn(options, "endpoint") ||
                !Reflect.ownKeys(options).every(key => ["endpoint", "label", "signal"].includes(key))) throw new TypeError();
            ({endpoint, label, signal} = options);
            if ((label !== undefined && typeof label !== "string") || (signal !== undefined && !(signal instanceof AbortSignal))) {
                throw new TypeError();
            }
            new LoginClient({endpoint});
        } catch {
            throw new TypeError("Invalid login authentication options.");
        }
        if (signal?.aborted) return;

        // Each invocation owns its result until acknowledgment, cancellation or failure.
        let active = true;
        let authentication;
        const retire = () => {
            active = false;
            authentication = undefined;
        };
        signal?.addEventListener("abort", retire, {once:true});
        try {
            const completed = await this.#navigation.navigate({
                href:"page:x-login:/pages/login.js",
                open:"stack",
                waitForClose:true,
                context:{
                    endpoint, label, signal,
                    onAuthenticated(result, {signal:deliverySignal}) {
                        // Accept one result while both the caller and the Page still permit delivery.
                        if (!active || signal?.aborted || authentication !== undefined) return;
                        deliverySignal.throwIfAborted();
                        authentication = result;
                    }
                }
            });

            // Navigation acknowledges after disposal, when the Page delivery signal has already aborted.
            if (completed !== true || signal?.aborted) return;
            if (authentication === undefined) throw new Error();
            return authentication;
        } catch {
            // Keep Navigation exceptions and their causes outside the caller-facing error.
            if (signal?.aborted) return;
            throw new Error("The sign-in workflow could not be completed.");
        } finally {
            signal?.removeEventListener("abort", retire);
            retire();
        }
    }
}
