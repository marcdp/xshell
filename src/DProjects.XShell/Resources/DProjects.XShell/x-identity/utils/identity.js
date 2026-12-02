export function identityMetadata(options, realm) {
    // Copy only the common fields so providers and persisted claims share the same validation rules.
    const {authenticationType, claims = []} = options;
    if (typeof authenticationType !== "string" || !authenticationType) throw new TypeError("Identity authenticationType is required.");
    if (!Array.isArray(claims)) throw new TypeError("Identity claims must be an array.");
    const copy = Array.from(claims, claim => {
        if (!claim || typeof claim.type !== "string" || typeof claim.value !== "string") {
            throw new TypeError("Identity claims require string types and values.");
        }
        return Object.freeze({type: claim.type, value: claim.value});
    });
    return Object.freeze({realm, authenticationType, claims: Object.freeze(copy)});
}
