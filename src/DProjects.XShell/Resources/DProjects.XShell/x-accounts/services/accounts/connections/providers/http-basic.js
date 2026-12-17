import {base64Encode, ENCODER} from "../../vault/crypto.js";

const controls = /[\x00-\x1f\x7f]/;

// class
export default class HttpBasicProvider {
    // static
    static allowHttpLocalhost = true;

    // options schema
    static optionsSchema = {
        type:"object", required:["username", "password"], additionalProperties:false,
        properties:{
            username:{type:"string", title:"Username", minLength:1,
                description:"The username supplied by the remote service. Colons are not allowed. Avoid ASCII control characters.",
                examples:["service-user", "api-client"]},
            password:{type:"string", title:"Password", minLength:1, writeOnly:true,
                description:"Enter a nonempty password supplied by the remote service. Spaces and colons are allowed. ASCII control characters are prohibited."}
        }
    };

    // methods
    static validate({username, password}) {
        // Keep spaces and password colons while rejecting invalid Basic delimiters and character data.
        if (username.includes(":") || controls.test(username) || controls.test(password) ||
            !username.isWellFormed() || !password.isWellFormed()) {
            throw new TypeError("HTTP Basic requires a valid username and password.");
        }
    }

    static async fetch(request, {username, password}, context) {
        // Apply the same UTF-8/NFC convention as Identity, then clear the encoded credential bytes.
        const bytes = ENCODER.encode(`${username}:${password}`.normalize("NFC"));
        try { request.headers.set("Authorization", `Basic ${base64Encode(bytes)}`); }
        finally { bytes.fill(0); }
        return context.fetch(request);
    }
}
