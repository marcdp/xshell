import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {composeModuleIndexes, fillModuleDefaults, fillResolverRules, normalizeConfiguration} from "./helpers/module-index-composition.mjs";
import Services from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services.js";
import Contracts from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/contracts.js";
import Identities from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/identities/identities.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import Resolver from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/resolver.js";
import EsmLoader from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/loaders/esm-js.js";
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with {type:"json"};
import ModuleSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/module.schema.json" with {type:"json"};
import ServiceSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/service.schema.json" with {type:"json"};

const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
const reference = "esm:x-login:/utils/login-client.js";
const providerReference = "esm:x-login:/providers/identity-login.js";

test("the optional x-login module composes its service and resolves an explicitly configured Identity Provider", async () => {
    const make = (id, index) => {
        const {version = "1.0.0", dependencies = {}} = index;
        const module = {name:id, version, dependencies, assetsPath:"/_assets/" + id + "/" + version + ".dev",
            indexUrl:"https://app.example.test/" + id + "/index.json", assetsUrl:"https://app.example.test/" + id + "/"};
        return {...module, manifest:normalizeConfiguration(index, module)};
    };
    const [framework, core, oidc, login] = await Promise.all(["xshell", "x", "x-login-oidc", "x-login"].map(async id => {
        const source = await readFile(new URL(id + "/index.jsonc", root), "utf8");
        return make(id, JSON.parse(source.replace(/^\s*\/\/[^\r\n]*/gm, "")));
    }));
    assert.deepEqual(login.dependencies, {x:"module:x:latest"});
    assert.deepEqual(oidc.dependencies, {x:"module:x:latest"});
    assert.ok(![framework, core, oidc].some(module => Object.hasOwn(module.dependencies, "x-login")));
    assert.ok(![framework, core, login].some(module => Object.hasOwn(module.dependencies, "x-login-oidc")));
    // Supply the virtual file paths that Bootstrap derives from the selected generation.
    login.manifest.files = await Promise.all([
        "/contracts/login.json", "/services/login.js", "/pages/login.js", "/providers/identity-login.js", "/utils/me-client.js",
        "/utils/login-client.js"
    ].map(async path => {
        const content = await readFile(new URL("x-login" + path, root));
        return {path:login.assetsPath + path, size:content.length, hash:createHash("sha256").update(content).digest("hex")};
    }));
    const compose = (dependencies, applicationXShell) => {
        const app = make("demo-product", {type:"module", id:"demo-product", dependencies:{x:"module:x:latest", ...dependencies}});
        const config = fillModuleDefaults(composeModuleIndexes([framework, core, oidc, login, app], app, applicationXShell));
        config.app = {baseUrl:"https://app.example.test/mount/", basePath:"/mount", environment:"Development"};
        fillResolverRules(config);
        return config;
    };
    const without = compose({"x-login-oidc":"module:x-login-oidc:latest"});
    assert.equal(without.modules["x-login"], undefined);
    assert.equal(without.xshell.services.login, undefined);
    assert.equal(without.xshell.resolver.contract.login, undefined);
    assert.equal(without.xshell.resolver.esm["x-login:/{path}.js"], undefined);
    assert.ok(without.xshell.resolver.esm["x-login-oidc:identity-provider"]);

    const withLogin = compose({"x-login":"module:x-login:latest"});
    assert.equal(withLogin.modules["x-login-oidc"], undefined);
    assert.deepEqual(Object.keys(withLogin.xshell.services.identities.options.providers), ["manual"]);
    const validator = new JsonValidator();
    const result = validator.validate(withLogin.modules["x-login"], ModuleSchema, {[ContractSchema.$id]:ContractSchema});
    assert.equal(result.valid, true, JSON.stringify(result.errors));
    const resolver = new Resolver({config:withLogin});
    assert.equal(resolver.resolve("page:x-login:/pages/login.js").url, "https://app.example.test/mount/_assets/x-login/0.9.0.dev/pages/login.js");
    const resolved = resolver.resolve(reference);
    assert.equal(resolved.url, "https://app.example.test/mount/_assets/x-login/0.9.0.dev/utils/login-client.js");
    assert.equal(resolved.definition.loader, "esm-js");
    const sourcePath = new URL(resolved.url).pathname.split("/0.9.0.dev/")[1];
    const Client = await new EsmLoader().load(new URL("x-login/" + sourcePath, root).href);
    assert.equal(Client.name, "LoginClient");

    // Load the service through the real Contracts and Services registries using composed resources.
    const definition = withLogin.xshell.services.login;
    const loginAssets = "https://app.example.test/mount/_assets/x-login/0.9.0.dev/";
    assert.deepEqual(definition, {contract:"login", implementation:"/_assets/x-login/0.9.0.dev/services/login.js", lifetime:"singleton"});
    assert.equal(resolver.resolve("contract:login").url, loginAssets + "contracts/login.json");
    assert.equal(resolver.resolve(providerReference).url, loginAssets + "providers/identity-login.js");
    assert.equal(resolver.resolve("esm:x-login:/utils/me-client.js").url, loginAssets + "utils/me-client.js");
    assert.equal(resolver.resolve("esm:" + withLogin.xshell.assets.path + "/services/vault/connections/realm.js").url,
        "https://app.example.test/mount/_assets/xshell/0.9.0.dev/services/vault/connections/realm.js");
    const implementation = "esm:" + definition.implementation;
    assert.equal(resolver.resolve(implementation).url, loginAssets + "services/login.js");
    const config = {...withLogin, modules:{"x-login":withLogin.modules["x-login"]}, xshell:{...withLogin.xshell, services:{login:definition}}};
    const loader = {async load(resource) {
        if (resource === "schema:service") return {...ServiceSchema, $defs:{[ContractSchema.$id]:ContractSchema}};
        const path = resolver.resolve(resource).url.slice(loginAssets.length);
        const url = new URL("x-login/" + path, root);
        if (resource === "contract:login") return JSON.parse(await readFile(url, "utf8"));
        assert.equal(resource, implementation);
        return new EsmLoader().load(url.href);
    }};
    const contracts = new Contracts({config, loader}, {});
    await contracts.init();
    assert.equal(contracts.getContractItemById("login").moduleId, "x-login");
    const services = new Services({config, loader, contracts, resolver});
    services.register("navigation", {navigate: async () => undefined});
    await services.init();
    const service = services.resolve("login");
    assert.strictEqual(services.beginScope().resolve("login", {type:"page", id:"demo"}), service);
    assert.equal(await service.authenticate({endpoint:"https://login.example.test/account"}), undefined);
    assert.equal(services.getServiceInfo("login").moduleId, "x-login");
    await services.dispose();

    const both = compose({"x-login":"module:x-login:latest", "x-login-oidc":"module:x-login-oidc:latest"});
    const bothResolver = new Resolver({config:both});
    assert.deepEqual(both.xshell.services.login, definition);
    assert.equal(bothResolver.resolve("contract:login").url, loginAssets + "contracts/login.json");
    assert.equal(bothResolver.resolve(reference).url, resolved.url);
    assert.deepEqual(Object.keys(both.xshell.services.identities.options.providers), ["manual"]);
    const oidcAssets = "https://app.example.test/mount/_assets/x-login-oidc/0.9.0.dev/";
    for (const [locator, path] of [
        ["esm:x-login-oidc:identity-provider", "providers/identity-oidc.js"],
        ["page:x-login-oidc:/pages/identity-oidc.js", "pages/identity-oidc.js"],
        ["bytes:x-login-oidc:/callback/return.htm", "callback/return.htm"],
        ["esm:x-login-oidc:/callback/return.js", "callback/return.js"]
    ]) assert.equal(bothResolver.resolve(locator).url, oidcAssets + path);

    // Load the provider through the real registry only after the application explicitly configures it.
    const configured = compose({"x-login":"module:x-login:latest"}, {services:{identities:{options:{providers:{
        remote:{label:"Remote account", implementation:providerReference, options:{
            endpoint:"https://server.example.test/api/login", meEndpoint:"https://server.example.test/api/me", resource:"https://server.example.test/api/"
        }}
    }}}}});
    const configuredResolver = new Resolver({config:configured});
    const identityLoader = {async load(resource) {
        const {url} = configuredResolver.resolve(resource);
        const [, moduleId, relative] = /\/_assets\/([^/]+)\/[^/]+\.dev\/(.+)$/u.exec(new URL(url).pathname);
        return new EsmLoader().load(new URL(moduleId + "/" + relative, root).href);
    }};
    const remote = configured.xshell.services.identities.options.providers.remote;
    assert.ok(remote);
    const Provider = await identityLoader.load(remote.implementation);
    assert.equal(validator.validate(remote.options, Provider.optionsSchema).valid, true);
    const identities = new Identities({config:configured, loader:identityLoader, jsonValidator:validator, bus:{emit() {}}, services:{}},
        configured.xshell.services.identities.options);
    try {
        const registrations = await identities.listProviders();
        assert.deepEqual(registrations.map(({id}) => id), ["manual", "remote"]);
    } finally { identities.dispose(); }

    const neither = compose({});
    assert.equal(neither.modules["x-login"], undefined);
    assert.equal(neither.modules["x-login-oidc"], undefined);
    assert.equal(neither.xshell.services.login, undefined);
});
