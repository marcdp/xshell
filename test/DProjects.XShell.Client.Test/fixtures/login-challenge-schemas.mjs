// PasswordLoginProvider.FormResponse, with the length limits from PasswordValidator.
export const passwordSchema = {
    type: "object",
    properties: {
        username: {type: "string", title: "Username", minLength: 1, maxLength: 256},
        password: {type: "string", title: "Password", writeOnly: true, minLength: 1, maxLength: 512}
    },
    required: ["username", "password"],
    additionalProperties: false
};

export const verificationSchema = {
    type: "object",
    properties: {
        code: {type: "string", title: "Verification code", description: "Enter the six-character verification code.",
            writeOnly: true, autocomplete: "one-time-code", minLength: 6, maxLength: 6}
    },
    required: ["code"],
    additionalProperties: false
};
