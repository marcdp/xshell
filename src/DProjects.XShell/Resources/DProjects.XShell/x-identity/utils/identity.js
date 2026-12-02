export function createClaimsSnapshot(claims) {
    // Copy caller-owned values into a frozen array of frozen claim records.
    if (!Array.isArray(claims)) throw new TypeError("Identity claims must be an array.");
    const copy = Array.from(claims, claim => {
        if (!claim || typeof claim.type !== "string" || typeof claim.value !== "string") {
            throw new TypeError("Identity claims require string types and values.");
        }
        return Object.freeze({type: claim.type, value: claim.value});
    });
    return Object.freeze(copy);
}

export function isClaimsSnapshot(claims) {
    // Accept provider-managed snapshots whose array entries and string fields cannot be reassigned.
    if (!Array.isArray(claims) || !Object.isFrozen(claims)) return false;
    for (let index = 0; index < claims.length; index++) {
        const claim = Object.getOwnPropertyDescriptor(claims, index)?.value;
        if (!claim || typeof claim !== "object" || !Object.isFrozen(claim) || Reflect.ownKeys(claim).length !== 2 ||
            typeof Object.getOwnPropertyDescriptor(claim, "type")?.value !== "string" ||
            typeof Object.getOwnPropertyDescriptor(claim, "value")?.value !== "string") return false;
    }
    return true;
}

export function identityMetadata({authenticationType, claims = []}, realm) {
    // Keep persisted initial claims independent of provider-managed snapshots.
    if (typeof authenticationType !== "string" || !authenticationType) throw new TypeError("Identity authenticationType is required.");
    return Object.freeze({realm, authenticationType, claims: createClaimsSnapshot(claims)});
}
