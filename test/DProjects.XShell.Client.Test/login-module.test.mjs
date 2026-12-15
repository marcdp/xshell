import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {composeModuleIndexes, fillModuleDefaults, fillResolverRules, normalizeConfiguration} from "./helpers/module-index-composition.mjs";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import Resolver from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/resolver.js";
import EsmLoader from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/loaders/esm-js.js";
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with {type:"json"};
import ModuleSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/module.schema.json" with {type:"json"};

const root = new URL("../../src/DProjects.XShell/Resources/DProjects.XShell/", import.meta.url);
const reference = "esm:x-login:/utils/login-client.js";

test("the optional x-login module uses the ordinary module graph and ESM resolver", async () => {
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
    // Populate the fixture with the module inventory that Development serves.
    login.manifest.files = await Promise.all(["/pages/login.js", "/utils/login-client.js", "/utils/authentication-challenge-schema.js"].map(async path => {
        const content = await readFile(new URL("x-login" + path, root));
        return {path, size:content.length, hash:createHash("sha256").update(content).digest("hex")};
    }));
    const compose = dependencies => {
        const app = make("demo-product", {type:"module", id:"demo-product", dependencies:{x:"module:x:latest", ...dependencies}});
        const config = fillModuleDefaults(composeModuleIndexes([framework, core, oidc, login, app], app));
        config.app = {baseUrl:"https://app.example.test/mount/", basePath:"/mount", environment:"Development"};
        fillResolverRules(config);
        return config;
    };
    const without = compose({"x-login-oidc":"module:x-login-oidc:latest"});
    assert.equal(without.modules["x-login"], undefined);
    assert.ok(without.xshell.resolver.esm["x-login-oidc:identity-provider"]);

    const withLogin = compose({"x-login":"module:x-login:latest"});
    assert.equal(withLogin.modules["x-login-oidc"], undefined);
    assert.equal(withLogin.xshell.resolver.esm["x-login:identity-provider"], undefined);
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

    const both = compose({"x-login":"module:x-login:latest", "x-login-oidc":"module:x-login-oidc:latest"});
    const bothResolver = new Resolver({config:both});
    assert.equal(bothResolver.resolve(reference).url, resolved.url);
    assert.deepEqual(Object.keys(both.xshell.services.identities.options.providers), ["manual"]);
    const oidcAssets = "https://app.example.test/mount/_assets/x-login-oidc/0.9.0.dev/";
    for (const [locator, path] of [
        ["esm:x-login-oidc:identity-provider", "providers/identity-oidc.js"],
        ["page:x-login-oidc:/pages/identity-oidc.js", "pages/identity-oidc.js"],
        ["bytes:x-login-oidc:/callback/return.htm", "callback/return.htm"],
        ["esm:x-login-oidc:/callback/return.js", "callback/return.js"]
    ]) assert.equal(bothResolver.resolve(locator).url, oidcAssets + path);

    const neither = compose({});
    assert.equal(neither.modules["x-login"], undefined);
    assert.equal(neither.modules["x-login-oidc"], undefined);
});
