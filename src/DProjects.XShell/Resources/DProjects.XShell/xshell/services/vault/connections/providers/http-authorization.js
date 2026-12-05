// HTTP authentication schemes reserved for dedicated or interactive authentication mechanisms.
const reservedSchemes = new Set(["basic", "bearer", "digest", "ntlm", "negotiate", "kerberos", "scram-sha-1", "scram-sha-256",
    "mutual", "hoba", "vapid", "dpop", "privatetoken", "signature", "aws4-hmac-sha256", "oauth", "gnap", "concealed"]);

// class
export default class HttpAuthorizationProvider {
    // options schema
    static optionsSchema = {
        type:"object", required:["scheme", "token"], additionalProperties:false,
        properties:{
            scheme:{type:"string", title:"Scheme", minLength:1, pattern:"^[!#$%&'*+.^_`\\x7c~0-9A-Za-z\\-]+(?![\\s\\S])",
                description:"Use the custom scheme required by the remote API. Choose a single HTTP token. Schemes such as Basic, Bearer, and Digest are reserved.",
                examples:["Token", "ApiKey", "Custom"]},
            token:{type:"string", title:"Credential", minLength:1, pattern:"^[!-~](?:[ -~]*[!-~])?(?![\\s\\S])", writeOnly:true,
                description:"Enter only the credential, without repeating the authentication scheme. Use printable ASCII without leading or trailing spaces."}
        }
    };

    // methods
    static validate({scheme}) {
        // Restrict the provider to preconfigured credentials for custom schemes.
        if (reservedSchemes.has(scheme.toLowerCase())) throw new TypeError("This HTTP authentication scheme is reserved.");
    }

    static async fetch(request, {scheme, token}, context) {
        // Use the ordinary transfer path without accessing or buffering the request body.
        request.headers.set("Authorization", `${scheme} ${token}`);
        return context.fetch(request);
    }
}
