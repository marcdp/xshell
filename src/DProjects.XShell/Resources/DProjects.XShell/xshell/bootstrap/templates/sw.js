{
    // The host (or static deployment) embeds the application repository index URLs here.
    const repositories = /* xshell-repositories */ [];
    const ambiguousPathEscape = /%(?![\da-f]{2})|%(?:0[\da-f]|1[\da-f]|25|2e|2f|5c|7f)/i;
    const registration = new URL(self.location.href);
    const params = registration.searchParams;
    const source = params.get("src");
    const worker = source && URL.parse(source);
    const generation = /\/xshell\/((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(dev|[0-9a-f]{64}))\/bootstrap\/sw\.js$/.exec(worker?.pathname);
    const development = generation?.[2] === "dev";
    const local = /^(?:localhost|.+\.localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i.test(worker?.hostname);

    // Validate the canonical artifact URL and registration parameters before executing any code.
    if (!worker || !generation || worker.href !== source || /[?#\\\s]/.test(source) ||
        ambiguousPathEscape.test(worker.pathname) ||
        worker.username || worker.password || !(worker.protocol === "https:" || development && local && worker.protocol === "http:") ||
        params.size !== (development ? 1 : 2) ||
        (!development && !/^[0-9a-f]{64}(?![\s\S])/.test(params.get("hash")))) {
        throw new Error("Invalid XShell Service Worker source or registration.");
    }

    // Authorize an exact origin and artifact path beneath a configured repository index.
    const artifact = `xshell/${generation[1]}/bootstrap/sw.js`;
    if (!repositories.some(reference => {
        const catalog = resolveRepositoryIndex(reference, registration);
        return catalog !== null && new URL(artifact, catalog).href === worker.href;
    })) {
        throw new Error("XShell Service Worker source is outside the configured executable repositories.");
    }
    importScripts(worker.href);

    // Keep catalog URL validation aligned with the self-contained host and framework Bootstraps.
    function resolveRepositoryIndex(reference, baseUrl) {
        // Check the authored spelling before URL normalization can remove ambiguous escapes.
        if (typeof reference !== "string" || reference !== reference.trim() || /[\\?#\x00-\x1f\x7f-\x9f]/.test(reference) ||
            ambiguousPathEscape.test(reference) || (reference !== "index.json" && !reference.endsWith("/index.json"))) return null;
        const authority = /^(?:[a-z][a-z0-9+.-]*:|(?=\/\/))(?:\/\/([^/]*))?/i.exec(reference);
        if (authority && (!authority[1] || /[@%\s]/.test(authority[1]))) return null;

        // Apply the same rules to the resolved catalog path, including any inherited mount segments.
        const catalog = URL.parse(reference, baseUrl);
        return catalog && ["http:", "https:"].includes(catalog.protocol) && !catalog.username && !catalog.password &&
            !/[?#]/.test(catalog.href) && catalog.pathname.endsWith("/index.json") && !ambiguousPathEscape.test(catalog.pathname) ? catalog : null;
    }
}
