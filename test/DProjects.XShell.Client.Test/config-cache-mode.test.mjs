import assert from "node:assert/strict";
import test from "node:test";
import { fillResolverRules } from "./helpers/module-index-composition.mjs";

import ConfigSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/config.schema.json" with { type: "json" };
import { Validator } from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/vendor/json-schema/4.1.1/json-schema.js";

const validator = new Validator(ConfigSchema.$defs.resolverEntry, "2020-12");
const configValidator = new Validator(ConfigSchema, "2020-12");

function effectiveConfig() {
    return {
        app: { id: "test", label: "Test", version: "1.0.0", copyright: "", icon: "", basePath: "/", baseUrl: "https://example.test/", params: {} },
        modules: {},
        xshell: {
            version: "1.0.0",
            assets: { basePath: "/_assets", path: "/_assets/xshell", url: "https://example.test/xshell/" },
            resolver: {},
            services: {
                navigation: { contract: "navigation", implementation: "/services/navigation.js", lifetime: "singleton", options: { mode: "path" } },
                vault: {
                    contract: "vault", implementation: "/services/vault/vault.js", lifetime: "singleton",
                    options: {
                        pageUnlock: "page:x:/pages/preferences/vault-unlock.js", pageManager: "page:x:/pages/preferences/vault.js"
                    }
                }
            },
            ui: { layouts: {}, components: {} },
            configUrl: "https://example.test/xshell/index.json",
            serviceWorker: { mappings: [] },
            files: []
        }
    };
}

test("resolver schema accepts the supported cache modes", () => {
    const defaultResult = validator.validate({ src: "/resource", loader: "test", cache: true, options: {timeout: 30000} });
    assert.equal(defaultResult.valid, true, JSON.stringify(defaultResult.errors));
    for (const cacheMode of ["full", "path"]) {
        const result = validator.validate({ src: "/resource", loader: "test", cache: true, cacheMode });
        assert.equal(result.valid, true, JSON.stringify(result.errors));
    }
});

test("resolver schema accepts only object-valued loader options", () => {
    // Keep provider-specific fields open while rejecting non-object configuration at the generic boundary.
    assert.equal(validator.validate({src: "/provider.js", loader: "custom-js", options: {timeout: 30000}}).valid, true);
    for (const options of [null, [], "invalid", 1, false]) {
        assert.equal(validator.validate({src: "/provider.js", loader: "custom-js", options}).valid, false);
    }
});

test("resolver schema rejects unsupported cache modes", () => {
    const result = validator.validate({ src: "/resource", loader: "test", cache: true, cacheMode: "whatever" });

    assert.equal(result.valid, false);
    assert.match(JSON.stringify(result.errors), /cacheMode|whatever|enum/);
});

test("resolver schema requires src and rejects the former url field", () => {
    const valid = validator.validate({ src: "/_assets/x/file.js", loader: "test", cache: true });
    const invalid = validator.validate({ url: "/_assets/x/file.js", loader: "test", cache: true });

    assert.equal(valid.valid, true, JSON.stringify(valid.errors));
    assert.equal(invalid.valid, false);
});

test("conventional defaults leave invalid explicit values for schema validation", () => {
    for (const explicit of [
        { src: null }, { loader: null }, { cache: 0 }, { cacheMode: "invalid" }, { options: [] }
    ]) {
        const config = effectiveConfig();
        config.modules.test = { assets: { path: "/_assets/test/1.0.0.dev" }, files: [] };
        config.xshell.resolver.page = { "test:/{path}.js": { ...explicit } };
        fillResolverRules(config);

        const rule = config.xshell.resolver.page["test:/{path}.js"];
        for (const [key, value] of Object.entries(explicit)) assert.deepEqual(rule[key], value);
        const validation = validator.validate(rule);
        assert.equal(validation.valid, false, JSON.stringify(explicit));
    }
});

test("effective configuration treats Vault options like other service options", () => {
    const config = effectiveConfig();
    assert.equal(configValidator.validate(config).valid, true, JSON.stringify(configValidator.validate(config).errors));

    config.xshell.vault = config.xshell.services.vault.options;
    assert.equal(configValidator.validate(config).valid, false);
});
