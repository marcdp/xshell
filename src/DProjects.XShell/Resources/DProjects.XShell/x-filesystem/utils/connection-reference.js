export async function readConnectionReference(value, config, resolver) {
    // Load the shared parser from the active framework generation.
    const url = resolver.resolve(`esm:${config.xshell.assets.path}/utils/connection-reference.js`).url;
    const {parseConnectionReference} = await import(url);
    return parseConnectionReference(value);
}
