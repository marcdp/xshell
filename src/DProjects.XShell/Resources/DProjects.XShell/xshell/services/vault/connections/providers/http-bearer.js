// class
export default class HttpBearerProvider {
    // options schema
    static optionsSchema = {
        type:"object", required:["token"], additionalProperties:false,
        properties:{
            token:{type:"string", title:"Access token", minLength:1, pattern:"^[A-Za-z0-9._~+\\/\\-]+=*(?![\\s\\S])", writeOnly:true,
                description:"Enter the access token itself, without the Bearer prefix or whitespace."}
        }
    };

    // methods
    static async fetch(request, {token}, context) {
        // Apply the validated RFC 6750 bearer token only to the guarded request.
        request.headers.set("Authorization", `Bearer ${token}`);
        return context.fetch(request);
    }
}
