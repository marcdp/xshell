const utcTimestamp = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,7}))?Z$(?![\s\S])/u;
const expiresAtSchema = {type:"string", title:"Expiration (UTC)", pattern:utcTimestamp.source};

// class
export default class HttpBearerProvider {
    // options schema
    static optionsSchema = {
        type:"object", required:["token"], additionalProperties:false, dependentRequired:{refresh:["expiresAt"]},
        properties:{
            token:{type:"string", title:"Access token", minLength:1, pattern:"^[A-Za-z0-9._~+\\/\\-]+=*(?![\\s\\S])", writeOnly:true,
                description:"Enter the access token itself, without the Bearer prefix or whitespace."},
            expiresAt:expiresAtSchema,
            refresh:{type:"object", title:"Refresh credential", required:["value", "expiresAt"], additionalProperties:false, properties:{
                value:{type:"string", title:"Refresh credential value", maxLength:128 * 1024, pattern:"\\S", writeOnly:true},
                expiresAt:expiresAtSchema
            }}
        }
    };

    // methods
    static validate({expiresAt, refresh}) {
        // Check the issued deadlines without using them to authorize or schedule requests.
        if (expiresAt === undefined) return;
        const access = HttpBearerProvider.#expiryKey(expiresAt);
        if (refresh && HttpBearerProvider.#expiryKey(refresh.expiresAt) < access) {
            throw new TypeError("The Bearer refresh expiration cannot precede the access expiration.");
        }
    }

    static async fetch(request, {token}, context) {
        // Apply the validated RFC 6750 bearer token only to the guarded request.
        request.headers.set("Authorization", `Bearer ${token}`);
        return context.fetch(request);
    }

    // methods private
    static #expiryKey(value) {
        // Validate the calendar date and compare without dropping fractional precision.
        const match = utcTimestamp.exec(value);
        if (match) {
            const [, seconds, fraction = ""] = match;
            const instant = new Date(seconds + "Z");
            if (!seconds.startsWith("0000") && Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 19) === seconds) {
                return seconds + fraction.padEnd(7, "0");
            }
        }
        throw new TypeError("Invalid Bearer credential expiration.");
    }
}
