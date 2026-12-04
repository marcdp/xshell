const encoder = new TextEncoder();

export function base64(bytes) {
    // Encode only small cryptographic values and public-key exports.
    return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function base64url(bytes) {
    return base64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export async function fingerprint(publicKey) {
    // RFC 7638 uses the required EC JWK members in lexicographic order and UTF-8.
    const {crv, kty, x, y} = await crypto.subtle.exportKey("jwk", publicKey);
    return base64url(await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify({crv, kty, x, y}))));
}
