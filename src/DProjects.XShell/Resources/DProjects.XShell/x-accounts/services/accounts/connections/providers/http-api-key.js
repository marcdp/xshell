import {reservedApiKeyHeader} from "../transport.js";

// class
export default class HttpApiKeyProvider {
    // options schema
    static optionsSchema = {
        type:"object", required:["headerName", "apiKey"], additionalProperties:false,
        properties:{
            headerName:{type:"string", title:"Header name", pattern:"^[Xx]-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?![\\s\\S])", minLength:3,
                description:"Use a custom X- header with letters or digits separated by single hyphens. Headers reserved for routing, authentication, or browser behavior are prohibited.",
                examples:["X-API-Key", "X-Access-Key"]},
            apiKey:{type:"string", title:"API key", minLength:1, pattern:"^[!-~](?:[ -~]*[!-~])?(?![\\s\\S])", writeOnly:true,
                description:"Enter only the confidential value expected by the remote service. Use printable ASCII without leading or trailing spaces."}
        }
    };

    // methods
    static validate({headerName}) {
        // Disallow custom names used for browser policy, routing, authentication conflicts, or method overrides.
        if (reservedApiKeyHeader(headerName)) throw new TypeError("This header is reserved and cannot carry a Connection API key.");
    }

    static async fetch(request, {headerName, apiKey}, context) {
        // Never overwrite a caller header with the configured credential.
        if (request.headers.has(headerName)) throw new TypeError("Request already has the configured Connection authentication header.");
        request.headers.set(headerName, apiKey);
        return context.fetch(request);
    }
}
