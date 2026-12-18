import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {composeModuleIndexes, fillModuleDefaults, fillResolverRules, normalizeConfiguration} from "./helpers/module-index-composition.mjs";
import {optionsSchema, providerInfo, resolveProviders} from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/accounts/providers/registry.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import Resolver from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/resolver.js";
import EsmLoader from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/loaders/esm-js.js";
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with {type:"json"};
import ModuleSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/module.schema.json" with {type:"json"};

const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
const reference = "esm:x-accounts-login-native:/utils/login-client.js";
const providerReference = "esm:x-accounts-login-native:/providers/account-login.js";

test("the optional x-accounts-login-native module resolves its Page, clients and explicitly configured Account Provider", async t => {
    globalThis.location = {href:"https://app.example.test/mount/"};
    t.after(() => delete globalThis.location);
    const make = (id, index) => {
        const {version = "1.0.0", dependencies = {}} = index;
        const module = {name:id, version, dependencies, assetsPath:"/_assets/" + id + "/" + version + ".dev",
            indexUrl:"https://app.example.test/" + id + "/index.json", assetsUrl:"https://app.example.test/" + id + "/"};
        return {...module, manifest:normalizeConfiguration(index, module)};
    };
    const [framework, core, oidc, login, accounts] = await Promise.all(["xshell", "x", "x-accounts-login-oidc", "x-accounts-login-native", "x-accounts"].map(async id => {
        const source = await readFile(new URL(id + "/index.jsonc", root), "utf8");
        return make(id, JSON.parse(source.replace(/^\s*\/\/[^\r\n]*/gm, "")));
    }));
    assert.deepEqual(login.dependencies, {x:"module:x:latest", "x-accounts":"module:x-accounts:latest"});
    assert.deepEqual(oidc.dependencies, login.dependencies);
    assert.ok(![framework, core, oidc].some(module => Object.hasOwn(module.dependencies, "x-accounts-login-native")));
    assert.ok(![framework, core, login].some(module => Object.hasOwn(module.dependencies, "x-accounts-login-oidc")));
    // Supply the virtual file paths that Bootstrap derives from the selected generation.
    login.manifest.files = await Promise.all([
        "/pages/login.js", "/providers/account-login.js", "/utils/me-client.js", "/utils/login-client.js"
    ].map(async path => {
        const content = await readFile(new URL("x-accounts-login-native" + path, root));
        return {path:login.assetsPath + path, size:content.length, hash:createHash("sha256").update(content).digest("hex")};
    }));
    const compose = (dependencies, applicationXShell) => {
        const app = make("demo-product", {type:"module", id:"demo-product", dependencies:{x:"module:x:latest", ...dependencies}});
        const config = fillModuleDefaults(composeModuleIndexes([framework, core, oidc, login, accounts, app], app, applicationXShell));
        config.app = {baseUrl:"https://app.example.test/mount/", basePath:"/mount", environment:"Development"};
        fillResolverRules(config);
        return config;
    };
    const without = compose({"x-accounts-login-oidc":"module:x-accounts-login-oidc:latest"});
    assert.equal(without.modules["x-accounts-login-native"], undefined);
    assert.equal(without.xshell.services.login, undefined);
    assert.equal(without.xshell.resolver.contract.login, undefined);
    assert.equal(without.xshell.resolver.esm["x-accounts-login-native:/{path}.js"], undefined);
    assert.ok(without.modules["x-accounts-login-oidc"]);

    const withLogin = compose({"x-accounts-login-native":"module:x-accounts-login-native:latest"});
    assert.equal(withLogin.modules["x-accounts-login-oidc"], undefined);
    assert.ok(withLogin.modules["x-accounts"]);
    const validator = new JsonValidator();
    const result = validator.validate(withLogin.modules["x-accounts-login-native"], ModuleSchema, {[ContractSchema.$id]:ContractSchema});
    assert.equal(result.valid, true, JSON.stringify(result.errors));
    const resolver = new Resolver({config:withLogin});
    assert.equal(resolver.resolve("page:x-accounts-login-native:/pages/login.js").url, "https://app.example.test/mount/_assets/x-accounts-login-native/0.9.0.dev/pages/login.js");
    const resolved = resolver.resolve(reference);
    assert.equal(resolved.url, "https://app.example.test/mount/_assets/x-accounts-login-native/0.9.0.dev/utils/login-client.js");
    assert.equal(resolved.definition.loader, "esm-js");
    const sourcePath = new URL(resolved.url).pathname.split("/0.9.0.dev/")[1];
    const Client = await new EsmLoader().load(new URL("x-accounts-login-native/" + sourcePath, root).href);
    assert.equal(Client.name, "LoginClient");

    const loginAssets = "https://app.example.test/mount/_assets/x-accounts-login-native/0.9.0.dev/";
    assert.equal(withLogin.xshell.services.login, undefined);
    assert.equal(withLogin.xshell.resolver.contract.login, undefined);
    assert.equal(resolver.resolve(providerReference).url, loginAssets + "providers/account-login.js");
    assert.equal(resolver.resolve("esm:x-accounts-login-native:/utils/me-client.js").url, loginAssets + "utils/me-client.js");
    const both = compose({"x-accounts-login-native":"module:x-accounts-login-native:latest", "x-accounts-login-oidc":"module:x-accounts-login-oidc:latest"});
    const bothResolver = new Resolver({config:both});
    assert.equal(both.xshell.services.login, undefined);
    assert.equal(bothResolver.resolve(reference).url, resolved.url);
    assert.ok(both.modules["x-accounts"]);
    const oidcAssets = "https://app.example.test/mount/_assets/x-accounts-login-oidc/0.9.0.dev/";
    for (const [locator, path] of [
        ["esm:x-accounts-login-oidc:/providers/account-oidc.js", "providers/account-oidc.js"],
        ["page:x-accounts-login-oidc:/pages/account-oidc.js", "pages/account-oidc.js"],
        ["bytes:x-accounts-login-oidc:/callback/return.htm", "callback/return.htm"],
        ["esm:x-accounts-login-oidc:/callback/return.js", "callback/return.js"]
    ]) assert.equal(bothResolver.resolve(locator).url, oidcAssets + path);

    // Resolve the effective registration and keep Page metadata in document-side discovery.
    const page = "page:x-accounts-login-native:/pages/login.js";
    const remote = {label:"Remote account", implementation:providerReference, page, options:{
        endpoint:"https://server.example.test/api/login", meEndpoint:"https://server.example.test/api/me", resource:"https://server.example.test/api/"
    }};
    const configured = compose({"x-accounts-login-native":"module:x-accounts-login-native:latest"}, {services:{accounts:{options:{providers:{remote}}}}});
    const options = {providers:configured.xshell.services.accounts.options.providers};
    const configuredResolver = new Resolver({config:configured});
    const locator = {resolve:resource => ({url:new URL(configuredResolver.resolve(resource).url)})};
    const registrations = resolveProviders(options, locator, validator);
    assert.deepEqual(providerInfo(registrations).slice(1), [{id:"remote", label:remote.label, page}]);
    assert.equal(registrations[0].url, loginAssets + "providers/account-login.js");
    const Provider = await new EsmLoader().load(new URL("x-accounts-login-native/providers/account-login.js", root).href);
    assert.equal(validator.validate(remote.options, Provider.optionsSchema).valid, true);
    for (const invalid of ["https://elsewhere.test", "page:x-accounts-login-native:/pages/login.js?tokens=bad"]) {
        assert.equal(validator.validate({providers:{remote:{...remote, page:invalid}}}, optionsSchema).valid, false);
    }

    const neither = compose({});
    assert.equal(neither.modules["x-accounts-login-native"], undefined);
    assert.equal(neither.modules["x-accounts-login-oidc"], undefined);
    assert.equal(neither.xshell.services.login, undefined);
});
