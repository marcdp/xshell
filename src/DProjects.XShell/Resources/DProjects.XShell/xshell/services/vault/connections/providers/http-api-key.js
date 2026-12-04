import {reservedApiKeyHeader} from "../transport.js";

// class
export default class HttpApiKeyProvider {
    // options schema
    static optionsSchema = {
        type:"object", required:["headerName", "apiKey"], additionalProperties:false,
        properties:{
            headerName:{type:"string", title:"Header name", description:"A custom X- header, such as X-API-Key.",
                pattern:"^[Xx]-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?![\\s\\S])", minLength:3},
            apiKey:{type:"string", title:"API key", minLength:1, pattern:"^[!-~](?:[ -~]*[!-~])?(?![\\s\\S])", writeOnly:true}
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
