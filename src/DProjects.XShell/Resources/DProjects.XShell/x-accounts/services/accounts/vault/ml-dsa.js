// Registered HTTP identifiers and their native Web Crypto parameters.
export const ML_DSA_HTTP = Object.freeze({
    "ml-dsa-44":Object.freeze({name:"ML-DSA-44", signatureLength:2420}),
    "ml-dsa-65":Object.freeze({name:"ML-DSA-65", signatureLength:3309}),
    "ml-dsa-87":Object.freeze({name:"ML-DSA-87", signatureLength:4627})
});

export const ML_DSA_KEYS = Object.freeze(Object.values(ML_DSA_HTTP).map(({name}) => name));
export const ML_DSA_SEED_LENGTH = 32;

// class
export class MlDsaUnsupportedError extends Error {
    // fields
    code = "vault-algorithm-unsupported";

    // ctor
    constructor(algorithm) {
        super(`This browser does not support the required Web Crypto operation for ${algorithm}.`);
    }
}

export async function runMlDsaOperation(name, execute) {
    // Check the actual operation so partial implementations and runtimes without SubtleCrypto.supports work correctly.
    try { return await execute(); }
    catch (error) {
        if (error?.name === "NotSupportedError") throw new MlDsaUnsupportedError(name);
        throw error;
    }
}
