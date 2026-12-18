import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, before, test } from "node:test";

import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with { type: "json" };
import RepositorySchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/repository.schema.json" with { type: "json" };
import ServerSchema from "../../config/schemas/server.schema.json" with { type: "json" };
import { Validator } from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/vendor/json-schema/4.1.1/json-schema.js";
import FilesystemHttp from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-filesystem/providers/filesystem-http.js";
import AuthFetch from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts/services/auth-fetch.js";

const projectDirectory = dirname(fileURLToPath(new URL("../../src/DProjects.XShell/DProjects.XShell.csproj", import.meta.url)));
const assemblyPath = process.env.XSHELL_TEST_ASSEMBLY ?? join(projectDirectory, "bin", "Release", "net10.0", "DProjects.XShell.dll");
const env = { ...process.env, ASPNETCORE_URLS: "http://127.0.0.1:0", DOTNET_ENVIRONMENT: "Production" };
const filesystemHandler = "DProjects.XShell.Endpoints.FilesystemEndpoint";
const legacyFilesystemHandler = "DProjects.Fs.Http.FilesystemHttpMiddleware";
const webHandler = "DProjects.XShell.Middlewares.AppMiddleware";
const dynamicResourcesHandler = "DProjects.XShell.Middlewares.DevRepositoryMiddleware";
const staticFilesHandler = "DProjects.XShell.Middlewares.StaticFilesMiddleware";
const identityStoreHandler = "DProjects.XShell.Services.Auth.IdentityStore.JsonIdentityStoreRegistrar";
const apiKeyHandler = "DProjects.XShell.Services.Auth.Authentication.ApiKeyAuthentication";
const httpSignatureHandler = "DProjects.XShell.Services.Auth.Authentication.HttpSignatureAuthentication";
const httpBasicHandler = "DProjects.XShell.Services.Auth.Authentication.HttpBasicAuthentication";
const passwordVerifier = "AQAAAAIAAYagAAAAEJ/wbKCkjewyfU3SzVwsKPvD8Im44aMPU2OOwzRAqKOllsRKmpMSq0DYtIoMWIkglA==";
let directory;

before(() => {
    if (!process.env.XSHELL_TEST_ASSEMBLY) {
        const result = spawnSync("dotnet", ["build", join(projectDirectory, "DProjects.XShell.csproj"), "--configuration", "Release", "--no-restore", "-m:1",
            "-p:UseSharedCompilation=false"], { encoding: "utf8", maxBuffer: 2 * 1024 * 1024 });
        assert.equal(result.status, 0, result.stdout + result.stderr);
    }
    directory = mkdtempSync(join(projectDirectory, "obj", "server-config-"));
});

after(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
});

function command(args, options = {}) {
    return spawnSync("dotnet", [assemblyPath, "server", ...args], { encoding: "utf8", timeout: 15_000, env, ...options });
}

function writeConfig(filename, config) {
    const path = join(directory, filename);
    writeFileSync(path, JSON.stringify(config));
    return path;
}

async function readStartup(response) {
    // Decode the JSON string literal emitted in the generated application Bootstrap.
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^application\/javascript/);
    const binding = (await response.text()).match(/^const applicationJson = (.+);$/m);
    assert.ok(binding, "Missing embedded application configuration");
    return JSON.parse(JSON.parse(binding[1]));
}

function startServer(path, environment = env) {
    return new Promise((resolve, reject) => {
        const child = spawn("dotnet", [assemblyPath, "server", "--config", path], { env: environment, windowsHide: true });
        let output = "";
        const timeout = setTimeout(() => {
            child.kill();
            reject(new Error("Timed out waiting for the XShell server to listen.\n" + output));
        }, 15_000);
        const inspect = chunk => {
            output += chunk;
            const match = output.match(/Now listening on:\s+(https?:\/\/[^\s]+)/);
            if (match) {
                clearTimeout(timeout);
                resolve({ child, url: match[1] });
            }
        };
        child.stdout.on("data", inspect);
        child.stderr.on("data", inspect);
        child.once("error", error => {
            clearTimeout(timeout);
            reject(error);
        });
        child.once("exit", code => {
            clearTimeout(timeout);
            reject(new Error(`XShell server exited with ${code}.\n${output}`));
        });
    });
}

async function stopServer(child) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise(resolve => {
        child.once("exit", resolve);
        child.kill();
        setTimeout(() => child.kill("SIGKILL"), 2000).unref();
    });
}

function initializeUpload(url, filename, size, partSize = 4) {
    return fetch(url + "/uploads", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filename, size, partSize })
    });
}

async function uploadTemp(url, filename, text) {
    const bytes = new TextEncoder().encode(text);
    const initialized = await initializeUpload(url, filename, bytes.length);
    assert.equal(initialized.status, 201);
    const { id, partSize, partCount } = await initialized.json();
    const headers = { "X-Upload-Id": id };
    for (let index = 0; index < partCount; index++) {
        const part = await fetch(url + "/uploads/parts/" + (index + 1), {
            method: "PUT", headers: { ...headers, "Content-Type": "application/octet-stream" },
            body: bytes.slice(index * partSize, (index + 1) * partSize)
        });
        assert.equal(part.status, 204);
    }
    return fetch(url + "/uploads/complete", { method: "POST", headers });
}

test("the server schema accepts optional named Login Providers with private options", () => {
    // Validate the declaration shape independently of the registrar's option schema and loading.
    const validator = new Validator(ServerSchema, "2020-12");
    const entry = { label: "Example login", description: "Use an example account", handler: "Example.LoginRegistrar, Example", options: {} };
    const accepts = providers => validator.validate({ auth: { login: { providers } } }).valid;
    assert.equal(validator.validate({ auth: {} }).valid, true);
    assert.equal(accepts({}), true);
    assert.equal(accepts({ local: entry, "second.login": { ...entry, options: { nested: { value: 1 } } } }), true);
    for (const invalid of [null, [], { "bad/id": entry }, { local: null }, { local: { ...entry, label: " " } },
        { local: { ...entry, options: [] } }, { local: { ...entry, extra: true } }, { local: { label: entry.label, handler: entry.handler, options: {} } }]) {
        assert.equal(accepts(invalid), false);
    }
});

test("the server schema requires empty options for the built-in password Login Provider", () => {
    // Apply the empty options contract only to the built-in registrar, including assembly-qualified references.
    const validator = new Validator(ServerSchema, "2020-12");
    const type = "DProjects.XShell.Services.Auth.Login.PasswordLoginProviderRegistrar";
    const accepts = (handler, options) => validator.validate({
        auth: { login: { providers: { local: { label: "Local account", description: "Use a local password", handler, options } } } }
    }).valid;
    for (const handler of [type, `${type}, DProjects.XShell`, `${type}, DProjects.XShell, Version=1.0.0.0`]) {
        assert.equal(accepts(handler, {}), true);
        assert.equal(accepts(handler, { unsupported: true }), false);
    }
    assert.equal(accepts("Example.PasswordLoginRegistrar, Example", { custom: true }), true);
});

test("the server schema accepts independent login services and rejects the former layout", () => {
    const validator = new Validator(ServerSchema, "2020-12");
    const tokenIssuer = { handler: "Example.TokenIssuerRegistrar, Example", options: { nested: { value: 1 } } };
    const providers = { local: { label: "Local login", description: "Use a local account", handler: "Example.LoginRegistrar, Example", options: {} } };
    const accepts = login => validator.validate({ auth: { login } }).valid;
    assert.equal(accepts({}), true);
    assert.equal(accepts({ tokenIssuer }), true);
    assert.equal(accepts({ tokenIssuer, providers }), true);
    const legacy = { auth: { loginProviders: providers } };
    assert.equal(validator.validate(legacy).valid, false);
    const rejected = command(["--config", writeConfig("legacy-login-providers.json", legacy)]);
    assert.equal(rejected.status, 126, rejected.error ?? rejected.stderr);
    assert.match(rejected.stderr, /\$\.auth\.loginProviders/);
    for (const invalid of [null, [], { unsupported: true }, { tokenIssuer: null }, { tokenIssuer: [] }, { tokenIssuer: {} },
        { tokenIssuer: { handler: tokenIssuer.handler } }, { tokenIssuer: { options: {} } },
        { tokenIssuer: { ...tokenIssuer, handler: " " } }, { tokenIssuer: { ...tokenIssuer, options: [] } },
        { tokenIssuer: { ...tokenIssuer, extra: true } }]) {
        assert.equal(accepts(invalid), false);
    }
});

test("the server schema validates built-in JWT signing options", () => {
    const validator = new Validator(ServerSchema, "2020-12");
    const handler = "DProjects.XShell.Services.Auth.Tokens.JwtTokenIssuerRegistrar";
    const signing = { algorithm: "ES256", keyId: "access-2026", privateKeyPem: "${env:XSHELL_ACCESS_PRIVATE_KEY}" };
    const options = { issuer: "https://auth.example", audience: "xshell-api", signing };
    const accepts = (options, registrar = handler) => validator.validate({ auth: { login: { tokenIssuer: { handler: registrar, options } } } }).valid;
    for (const lifetime of [undefined, "00:00:01", "00:15:00", "01:00:00"]) {
        assert.equal(accepts(lifetime === undefined ? options : { ...options, accessTokenLifetime: lifetime }), true);
    }
    for (const lifetime of [null, 900, "00:00:00", "00:00:01.5", "00:00:60", "01:00:01", "1.00:00:00"]) {
        assert.equal(accepts({ ...options, accessTokenLifetime: lifetime }), false);
    }
    for (const value of [{ ...options, audience: " " }, { ...options, issuer: "LOCAL AUTHORITY" }, { ...options, extra: true },
        { ...options, signing: { ...signing, algorithm: "HS256" } }, { ...options, signing: { ...signing, keyId: "bad/id" } },
        { ...options, signing: { ...signing, privateKeyPem: "" } }, { ...options, signing: { algorithm: "ES256", keyId: signing.keyId } }]) {
        assert.equal(accepts(value, `${handler}, DProjects.XShell`), false);
    }
    assert.equal(accepts({ custom: true }, "Example.TokenIssuer, Example"), true);
});

test("the server schema validates optional JWT refresh settings", () => {
    const validator = new Validator(ServerSchema, "2020-12");
    const handler = "DProjects.XShell.Services.Auth.Tokens.JwtTokenIssuerRegistrar";
    const signing = { algorithm: "ES256", keyId: "access-2026", privateKeyPem: "${env:XSHELL_ACCESS_PRIVATE_KEY}" };
    const options = { issuer: "https://auth.example", audience: "xshell-api", signing };
    const refresh = { audience: "xshell-refresh", signing: { ...signing, keyId: "refresh-2026", privateKeyPem: "${env:XSHELL_REFRESH_PRIVATE_KEY}" } };
    const accepts = options => validator.validate({ auth: { login: { tokenIssuer: { handler, options } } } }).valid;
    assert.equal(accepts(options), true);
    assert.equal(accepts({ ...options, refresh }), true);
    for (const lifetime of ["00:15:00", "23:59:59", "7.00:00:00", "30.00:00:00"]) {
        assert.equal(accepts({ ...options, refresh: { ...refresh, lifetime } }), true);
    }
    for (const lifetime of [null, 900, "00:00:00", "00:00:00.1", "00:60:00", "07.00:00:00", "30.00:00:01", "31.00:00:00"]) {
        assert.equal(accepts({ ...options, refresh: { ...refresh, lifetime } }), false);
    }
    for (const invalid of [null, {}, { signing: refresh.signing }, { audience: refresh.audience }, { ...refresh, audience: " " },
        { ...refresh, unknown: true }, { ...refresh, signing: { ...refresh.signing, algorithm: "ES384" } },
        { ...refresh, signing: { algorithm: "ES256", keyId: "refresh-2026" } },
        { ...refresh, signing: { ...refresh.signing, privateKeyPem: "" } }]) {
        assert.equal(accepts({ ...options, refresh: invalid }), false);
    }
});

test("the server schema requires exactly one JWT Bearer trust mode", () => {
    const validator = new Validator(ServerSchema, "2020-12");
    const handler = "DProjects.XShell.Services.Auth.Authentication.JwtBearerAuthentication";
    const verification = { algorithm: "ES256", keyId: "access-2026", publicKeyPem: "${env:XSHELL_ACCESS_PUBLIC_KEY}" };
    const external = { authority: "https://identity.example", audience: "xshell-api" };
    const local = { issuer: "https://auth.example", audience: "xshell-api", verification };
    const accepts = options => validator.validate({ auth: { authentication: { schemes: { jwt: { handler, options } } } } }).valid;
    assert.equal(accepts(external), true);
    assert.equal(accepts(local), true);
    for (const options of [{ ...external, issuer: local.issuer }, { ...external, verification }, { ...local, ...external }, { ...local, extra: true },
        { ...local, authority: null }, { issuer: local.issuer, audience: local.audience }, { audience: local.audience, verification },
        { ...local, verification: { ...verification, algorithm: "ES384" } }, { ...local, verification: { ...verification, privateKeyPem: "private" } },
        { ...local, verification: { algorithm: "ES256", keyId: verification.keyId } },
        { ...local, verification: { ...verification, publicKeyPem: "-----BEGIN PRIVATE KEY-----\nAA==\n-----END PRIVATE KEY-----" } }]) {
        assert.equal(accepts(options), false);
    }
});

test("the server schema places boolean OpenAPI exposure on endpoint declarations", () => {
    const validator = new Validator(ServerSchema, "2020-12");
    const endpoint = { handler: "DProjects.XShell.Endpoints.TempEndpoint", path: "/api/temp", options: { directory: "./temp" } };
    for (const exposure of [{}, { openApi: false }, { openApi: true }]) {
        assert.equal(validator.validate({ endpoints: [{ ...endpoint, ...exposure }] }).valid, true);
    }
    assert.equal(validator.validate({ endpoints: [{ ...endpoint, openApi: "true" }] }).valid, false);
    assert.equal(validator.validate({ server: { openApi: true } }).valid, false);
    assert.equal(validator.validate({ endpoints: [{ ...endpoint, options: { ...endpoint.options, openApi: true } }] }).valid, false);
    const rejected = command(["--config", writeConfig("legacy-openapi.jsonc", { server: { openApi: true } })]);
    assert.equal(rejected.status, 126, rejected.error ?? rejected.stderr);
    assert.match(rejected.stderr, /\$\.server\.openApi/);
});

test("the server schema validates LoginEndpoint body limits", () => {
    const validator = new Validator(ServerSchema, "2020-12");
    const settings = { handler: "DProjects.XShell.Endpoints.LoginEndpoint", path: "/api/login", openApi: true };
    const config = options => ({ endpoints: [{ ...settings, options }] });
    assert.equal(validator.validate({ endpoints: [settings] }).valid, true);
    assert.equal(validator.validate(config({})).valid, true);
    for (const limit of [1, 65536, 1048576]) assert.equal(validator.validate(config({ maxRequestBodyBytes: limit })).valid, true);
    for (const limit of [0, -1, 1.5, 1048577, "65536", null]) assert.equal(validator.validate(config({ maxRequestBodyBytes: limit })).valid, false);
    assert.equal(validator.validate(config({ unsupported: true })).valid, false);
    assert.equal(ServerSchema.$defs.loginEndpoint.properties.maxRequestBodyBytes.default, 65536);
    const rejected = command(["--config", writeConfig("invalid-login-limit.json", config({ maxRequestBodyBytes: 0 }))]);
    assert.equal(rejected.status, 126, rejected.error ?? rejected.stderr);
    assert.match(rejected.stderr, /options\.maxRequestBodyBytes/);
});

test("the server schema validates Temp names and limits and the host rejects impossible limits", () => {
    const validator = new Validator(ServerSchema, "2020-12");
    const settings = { handler: "DProjects.XShell.Endpoints.TempEndpoint", path: "/temp" };
    const config = partSizeLimit => ({ endpoints: [{ ...settings, options: {
        directory: "./temp", fileSizeLimit: 100, ...(partSizeLimit === undefined ? {} : { partSizeLimit })
    } }] });
    for (const limit of [undefined, 1, 100, 4194304, 2147483647]) assert.equal(validator.validate(config(limit)).valid, true);
    for (const limit of [0, -1, 1.5, 2147483648, "4194304", null]) assert.equal(validator.validate(config(limit)).valid, false);
    for (const name of ["large", "Images_1"]) {
        const named = config(undefined);
        named.endpoints[0].options.name = name;
        assert.equal(validator.validate(named).valid, true);
    }
    for (const name of [null, "", "with.dot", "large\n", "__proto__", "prototype", "constructor"]) {
        const named = config(undefined);
        named.endpoints[0].options.name = name;
        assert.equal(validator.validate(named).valid, false);
    }
    const invalidName = config(1);
    invalidName.endpoints[0].options.name = "with.dot";
    const invalid = command(["--config", writeConfig("invalid-temp-name.json", invalidName)]);
    assert.equal(invalid.status, 126, invalid.error ?? invalid.stderr);
    assert.match(invalid.stderr, /endpoints\[0\]\.GetXShellConfiguration/);
    assert.equal(ServerSchema.$defs.tempEndpoint.properties.fileSizeLimit.default, 1024 ** 3);
    const impossible = config(1);
    impossible.endpoints[0].options.fileSizeLimit = 10001;
    const rejected = command(["--config", writeConfig("invalid-temp-limits.json", impossible)]);
    assert.equal(rejected.status, 126, rejected.error ?? rejected.stderr);
    assert.match(rejected.stderr, /Endpoint initialization failed/);
});

test("named Temp endpoints publish independent providers, capabilities, and OpenAPI documents", async () => {
    const handler = "DProjects.XShell.Endpoints.TempEndpoint";
    const config = writeConfig("named-temp.json", {
        endpoints: [
            {handler, path: "/small", openApi: true, options: {name: "default", directory: "./small", fileSizeLimit: 12, partSizeLimit: 3}},
            {handler, path: "/large", openApi: true, options: {name: "large", directory: "./large", fileSizeLimit: 60, partSizeLimit: 8,
                expirationTime: "00:02:00"}}
        ],
        middlewares: [{handler: webHandler, path: "/", options: {
            root: "module:x-demo:0.9.0", repositories: ["/repository/index.json"], xshell: {services: {temp: {options: {default: "large"}}}}
        }}]
    });
    const {child, url} = await startServer(config);
    try {
        const startup = await readStartup(await fetch(url + "/index.js"));
        assert.equal(startup.xshell.services.temp.options.default, "large");
        for (const [name, path, fileSizeLimit, partSizeLimit, expirationTime] of [
            ["default", "/small", 12, 3, 3600], ["large", "/large", 60, 8, 120]
        ]) {
            assert.equal(startup.xshell.services.temp.options.providers[name].implementation, "esm:x-temp:/providers/temp-http.js");
            assert.equal(startup.xshell.services.temp.options.providers[name].options.url, path);
            const response = await fetch(url + path + "/capabilities");
            assert.equal(response.status, 200);
            assert.equal(response.headers.get("cache-control"), "no-store");
            assert.deepEqual(await response.json(), {protocolVersion: "2.0.0", fileSizeLimit, partSizeLimit, expirationTime, maxParts: 10000});
            const document = await (await fetch(url + path + "/openapi.json")).json();
            assert.deepEqual(document.servers, [{url: path}]);
            assert.ok(document.paths["/capabilities"].get.responses["200"].content["application/json"].schema);
        }
        assert.doesNotMatch(JSON.stringify(startup), /fileSizeLimit|partSizeLimit|maxParts|expirationTime/);
        assert.equal((await initializeUpload(url + "/small", "too-large.txt", 13)).status, 413);
        const uploaded = await uploadTemp(url + "/large", "large.txt", "a longer file");
        assert.equal(uploaded.status, 201);
        const reference = new URL(await uploaded.text());
        assert.equal(reference.searchParams.get("provider"), null);
        assert.equal((await fetch(url + "/small" + reference.pathname)).status, 404);
        assert.equal(await (await fetch(url + "/large" + reference.pathname)).text(), "a longer file");
    } finally {
        await stopServer(child);
    }
});

test("Temp rejects linked storage aliases before initializing either endpoint", t => {
    const handler = "DProjects.XShell.Endpoints.TempEndpoint";
    for (const existing of [true, false]) {
        const storage = join(directory, existing ? "temp-existing-root" : "temp-future-root");
        const alias = storage + "-alias";
        if (existing) mkdirSync(storage);
        try {
            symlinkSync(storage, alias, process.platform === "win32" ? "junction" : "dir");
        } catch (error) {
            if (!["EACCES", "ENOTSUP", "EPERM"].includes(error.code)) throw error;
            return t.skip("Creating directory links requires privileges on this host");
        }
        try {
            const config = writeConfig("temp-alias-" + existing + ".json", {endpoints: [
                {handler, path: "/first", options: {name: "first", directory: storage}},
                {handler, path: "/second", options: {name: "second", directory: alias}}
            ]});
            const rejected = command(["--config", config]);
            assert.equal(rejected.status, 126, rejected.error ?? rejected.stderr);
            assert.match(rejected.stderr, /Temp endpoint storage directories must be separate and non-overlapping/);
        } finally {
            unlinkSync(alias);
        }
    }
});

test("the server schema validates the Me endpoint claim allowlist", () => {
    const validator = new Validator(ServerSchema, "2020-12");
    const endpoint = { handler: "DProjects.XShell.Endpoints.MeEndpoint", path: "/api/auth/me", openApi: true };
    assert.equal(validator.validate({ endpoints: [endpoint] }).valid, true);
    assert.equal(validator.validate({ endpoints: [{ ...endpoint, options: { claims: ["name", "role"] } }] }).valid, true);
    for (const claims of [null, "name", ["name", "name"], [" "], [null]]) {
        assert.equal(validator.validate({ endpoints: [{ ...endpoint, options: { claims } }] }).valid, false);
    }
});

test("the server schema validates filesystem options and rejects legacy filesystem middleware", () => {
    const validator = new Validator(ServerSchema, "2020-12");
    const endpoint = { handler: filesystemHandler, path: "/filesystems", authorization: null, openApi: true };
    for (const mode of ["readOnly", "readWrite", "writeOnly"]) {
        assert.equal(validator.validate({ endpoints: [{ ...endpoint, options: {
            filesystemUrl: "mem:", filesystemPath: "/public", mode, allowIfNotModifiedHeader: false, allowDefaultDocument: true
        } }] }).valid, true);
    }
    assert.equal(validator.validate({ endpoints: [endpoint] }).valid, false);
    for (const handler of [filesystemHandler, filesystemHandler + ", DProjects.XShell"]) {
        for (const options of [{}, { filesystemUrl: "" }, { filesystemUrl: " " }, { filesystemUrl: null },
            ...[{ mode: "unsupported" }, { mode: 1 }, { filesystemPath: false }, { allowIfNotModifiedHeader: "true" },
                { allowDefaultDocument: null }, { allowAnonymous: true }, { authorizationPolicy: "legacy" }, { other: true }]
                .map(option => ({ filesystemUrl: "mem:", ...option }))]) {
            assert.equal(validator.validate({ endpoints: [{ ...endpoint, handler, options }] }).valid, false, JSON.stringify(options));
        }
    }
    for (const handler of [legacyFilesystemHandler, legacyFilesystemHandler + ", DProjects.Fs.Http"]) {
        assert.equal(validator.validate({ middlewares: [{ handler }] }).valid, false);
    }
});

test("server requires one explicit configuration path and retains command help", () => {
    writeConfig("server.jsonc", { middlewares: [] });
    const help = command(["--help"]);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /server --config <file>/);

    for (const [args, error] of [
        [[], /--config.*required/],
        [["--config"], /--config.*value required/],
        [["--config", "server.jsonc", "--config", "server.jsonc"], /--config is invalid/],
        [["--config", "server.jsonc", "extra.jsonc"], /argument .* is not expected/],
        [["--config", "server.jsonc", "--environment", "legacy-value"], /--environment is invalid/],
        [["--config", "missing.jsonc"], /does not exist/],
        [["--config", "."], /readable file/],
        [["--config", " "], /requires a filesystem path/]
    ]) {
        const result = command(args, { cwd: directory });
        assert.equal(result.status, 126, result.error ?? result.stderr);
        assert.match(result.stderr, error);
        assert.doesNotMatch(result.stdout + result.stderr, /Now listening on:|legacy-value/);
    }
});

test("server rejects obsolete and invalid auth declarations before listening", () => {
    for (const [config, path] of [
        [{ authentication: {} }, "$.authentication"],
        [{ auth: {}, authorization: {} }, "$.authorization"],
        [{ auth: null }, "$.auth"],
        [{ auth: [] }, "$.auth"],
        [{ auth: { authentication: null } }, "$.auth.authentication"],
        [{ auth: { authorization: { policies: null } } }, "$.auth.authorization.policies"],
        [{ auth: { loginProvider: {} } }, "$.auth.loginProvider"],
        [{ auth: { authentication: { defaultScheme: "missing" } } }, "auth.authentication.defaultScheme"],
        [{ auth: { authentication: { schemes: { demo: { handler: apiKeyHandler, options: {} } } } } }, "options: A required IIdentityStore service"],
        [{ auth: { authentication: { schemes: { demo: { handler: httpSignatureHandler, options: { origin: "https://identity.test" } } } } } },
            "options: A required IIdentityStore service"],
        [{ auth: { authentication: { schemes: { demo: { handler: httpBasicHandler, options: {} } } } } }, "options: A required IIdentityStore service"],
        [{ auth: { authentication: { schemes: { demo: { handler: apiKeyHandler, options: { credentialSource: "identityStore" } } } } } }, "options.credentialSource"],
        [{ auth: { authentication: { schemes: { demo: { implementation: "api-key", options: {} } } } } }, "$.auth.authentication.schemes.demo.implementation"],
        [{ auth: { authentication: { schemes: { demo: { handler: "NoSuchRegistrar, MissingAssembly", options: {} } } } } }, "auth.authentication.schemes.demo.handler"]
    ]) {
        const result = command(["--config", writeConfig("invalid-auth.jsonc", config)]);
        assert.equal(result.status, 126, result.error ?? result.stderr);
        assert.ok(result.stderr.includes(path), result.stderr);
        assert.doesNotMatch(result.stdout + result.stderr, /Now listening on:/);
    }
});

test("the server schema and host enforce canonical API key hashes for both credential sources", async () => {
    // Apply the same invalid credentials to both registrations and inspect redacted startup errors.
    const validator = new Validator(ServerSchema, "2020-12");
    const digest = createHash("sha256").update("test-api-key").digest();
    const hash = digest.toString("hex");
    const inline = credential => ({ handler: apiKeyHandler, options: { credentials: { key: credential } } });
    const stored = credential => ({ handler: identityStoreHandler, options: {
        issuer: "api-test", identities: { member: { enabled: true, credentials: { apiKeys: [{ id: "key", scheme: "local", ...credential }] } } }
    } });
    const storeScheme = { handler: apiKeyHandler, options: {} };
    const inlineConfiguration = credential => ({ auth: { authentication: { schemes: { inline: inline(credential) } } } });
    const storedConfiguration = credential => ({ auth: { identityStore: stored(credential), authentication: { schemes: { local: storeScheme } } } });
    const variable = "XSHELL_TEST_API_KEY_HASH";
    const reference = "${env:" + variable + "}";
    const fullConfiguration = { auth: { identityStore: stored({ hash: reference }), authentication: { schemes: {
        inline: inline({ hash }), local: storeScheme
    } } } };
    assert.equal(validator.validate(fullConfiguration).valid, true);
    const path = writeConfig("valid-api-key.jsonc", fullConfiguration);
    const { child } = await startServer(path, { ...env, [variable]: hash });
    await stopServer(child);

    const invalidHashes = [digest.toString("base64"), hash.toUpperCase(), hash.replace(/[a-f]/, letter => letter.toUpperCase()),
        hash.slice(1), hash + "0", "g" + hash.slice(1), " " + hash, hash + " ", hash + "\n", "0x" + hash];
    for (const [configure, field] of [[inlineConfiguration, "auth.authentication.schemes.inline.options.credentials"],
        [storedConfiguration, "auth.identityStore.options"]]) {
        assert.equal(validator.validate(configure({ hash })).valid, true);
        for (const [credential, privateValue] of [...invalidHashes.map(value => [{ hash: value }, value.trim()]),
            [{ secretHash: hash }, hash], [{ hash, secretHash: "private-marker" }, "private-marker"]]) {
            const config = configure(credential);
            assert.equal(validator.validate(config).valid, false, JSON.stringify(credential));
            const result = command(["--config", writeConfig("invalid-api-key.jsonc", config)]);
            assert.equal(result.status, 126, result.error ?? result.stderr);
            assert.ok(result.stderr.includes(field), result.stderr);
            assert.ok(!(result.stdout + result.stderr).includes(privateValue), "Startup output disclosed a credential value");
        }
    }
    const badEnvironment = command(["--config", path], { env: { ...env, [variable]: hash + "\n" } });
    assert.equal(badEnvironment.status, 126, badEnvironment.error ?? badEnvironment.stderr);
    assert.match(badEnvironment.stderr, /auth\.identityStore\.options\.identities\.credentials\.apiKeys/);
    assert.ok(!(badEnvironment.stdout + badEnvironment.stderr).includes(hash), "Startup output disclosed the resolved hash");
});

test("the server schema and host enforce algorithm-specific HTTP Signature credentials", async () => {
    // Apply each declaration to both registration paths through the production schema and CLI.
    const validator = new Validator(ServerSchema, "2020-12");
    const ecdsa = "ecdsa-p256-sha256";
    const hmac = "hmac-sha256";
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1", publicKeyEncoding: { type: "spki", format: "pem" } });
    const shared = Buffer.alloc(32, 255).toString("base64");
    const ecdsaKey = { algorithm: ecdsa, publicKeyPem: publicKey };
    const hmacKey = { algorithm: hmac, secretKey: shared };
    const signatureScheme = options => ({ handler: httpSignatureHandler, options: { origin: "https://identity.test", ...options } });
    const inline = credential => ({ auth: { authentication: { schemes: { signed: signatureScheme({ credentials: { client: credential } }) } } } });
    const stored = credential => ({ auth: {
        identityStore: { handler: identityStoreHandler, options: {
            issuer: "signature-test", identities: { member: { enabled: true, credentials: {
                httpSignatures: [{ keyId: "client", scheme: "signed", ...credential }]
            } } }
        } },
        authentication: { schemes: { signed: signatureScheme({}) } }
    } });
    const invalid = [
        { algorithm: "ml-dsa-65", publicKeyPem: publicKey }, { algorithm: ecdsa }, { algorithm: hmac },
        { algorithm: ecdsa, publicKeyPem: null }, { algorithm: hmac, secretKey: null },
        { algorithm: ecdsa, publicKeyPem: "" }, { algorithm: hmac, secretKey: "" },
        { algorithm: ecdsa, secretKey: shared }, { algorithm: hmac, publicKeyPem: publicKey },
        { ...ecdsaKey, secretKey: shared }, { ...hmacKey, publicKeyPem: publicKey },
        { ...ecdsaKey, secretKey: null }, { ...hmacKey, publicKeyPem: null },
        { ...hmacKey, key: "private-marker" }, { ...ecdsaKey, publicKeyPem: publicKey.replace(/-----[^\n]+-----|\s/g, "") },
        { ...ecdsaKey, publicKeyPem: publicKey + publicKey },
        ...[Buffer.alloc(31).toString("base64"), Buffer.alloc(3073).toString("base64"), shared + "\n",
            shared.replaceAll("/", "_"), "A".repeat(42) + "B=", "A".repeat(45) + "B=="].map(secretKey => ({ ...hmacKey, secretKey }))
    ];
    for (const [configure, field] of [[inline, "auth.authentication.schemes.signed.options.credentials"],
        [stored, "auth.identityStore.options"]]) {
        for (const [index, credential] of invalid.entries()) {
            const config = configure(credential);
            assert.equal(validator.validate(config).valid, false, "Invalid declaration " + index);
            const result = command(["--config", writeConfig("invalid-signature.jsonc", config)]);
            assert.equal(result.status, 126, result.error ?? result.stderr);
            assert.ok(result.stderr.includes(field), result.stderr);
            for (const value of [credential.secretKey, credential.publicKeyPem, credential.key]) {
                if (value) assert.ok(!(result.stdout + result.stderr).includes(value.trim()), "Startup output disclosed key material");
            }
        }
        for (const length of [32, 33, 34, 3070, 3071, 3072]) {
            assert.equal(validator.validate(configure({ ...hmacKey, secretKey: Buffer.alloc(length, 255).toString("base64") })).valid, true);
        }
        assert.equal(validator.validate(configure(ecdsaKey)).valid, true);
    }

    // Keep environment references usable with both key representations.
    const config = stored({ ...hmacKey, secretKey: "${env:XSHELL_TEST_SIGNATURE_SECRET_KEY}" });
    config.auth.identityStore.options.identities.member.credentials.httpSignatures.push({
        keyId: "maximum", scheme: "signed", algorithm: hmac, secretKey: Buffer.alloc(3072, 255).toString("base64")
    });
    config.auth.authentication.schemes.inline = signatureScheme({
        credentials: { client: { ...ecdsaKey, publicKeyPem: "${env:XSHELL_TEST_SIGNATURE_PUBLIC_KEY}" } }
    });
    assert.equal(validator.validate(config).valid, true);
    const runtimeEnv = { ...env, XSHELL_TEST_SIGNATURE_SECRET_KEY: shared, XSHELL_TEST_SIGNATURE_PUBLIC_KEY: publicKey };
    const { child } = await startServer(writeConfig("valid-signature.jsonc", config), runtimeEnv);
    await stopServer(child);
});

test("password hash provisioning requires a terminal and emits no verifier on redirected input", () => {
    const result = spawnSync("dotnet", [assemblyPath, "hash-password"], { input: "private-marker\nprivate-marker\n", encoding: "utf8", timeout: 5000 });
    assert.equal(result.status, 126, result.error ?? result.stderr);
    assert.match(result.stderr, /interactive terminal/);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /private-marker/);
});

test("the optional authentication demo validates and starts with independently provisioned keys", async () => {
    const configPath = fileURLToPath(new URL("../../config/server.auth.jsonc", import.meta.url));
    const config = JSON.parse(readFileSync(configPath, "utf8").replace(/^\s*\/\/.*$/gm, ""));
    assert.equal(new Validator(ServerSchema, "2020-12").validate(config).valid, true);
    const keyOptions = { namedCurve: "prime256v1", publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: { type: "pkcs8", format: "pem" } };
    const access = generateKeyPairSync("ec", keyOptions);
    const refresh = generateKeyPairSync("ec", keyOptions);
    const { child, url } = await startServer(configPath, { ...env, XSHELL_AUTH_PASSWORD_HASH: passwordVerifier,
        XSHELL_AUTH_ACCESS_PRIVATE_KEY: access.privateKey, XSHELL_AUTH_ACCESS_PUBLIC_KEY: access.publicKey,
        XSHELL_AUTH_REFRESH_PRIVATE_KEY: refresh.privateKey });
    try {
        assert.equal((await fetch(url + "/api/login/providers")).status, 403);
        assert.equal((await fetch(url + "/api/me")).status, 401);
        assert.equal((await fetch(url + "/protected/status.json")).status, 401);
        assert.equal((await fetch(url + "/api/admin/me")).status, 401);
    } finally {
        await stopServer(child);
    }
});

test("the checked-in demo starts with its repository and API mounts", async () => {
    // Keep the checked-in demo's routing and run its write tests against isolated storage.
    const demo = new URL("../../config/server.demo.jsonc", import.meta.url);
    const config = JSON.parse(readFileSync(demo, "utf8").replace(/^\s*\/\/[^\r\n]*/gm, ""));
    const endpoint = path => config.endpoints.find(endpoint => endpoint.path === path);
    endpoint("/api/filesystems/documents").options.filesystemUrl = "mem:";
    endpoint("/api/temp").options.directory = join(directory, "demo-temp");
    const repository = config.middlewares.find(item => item.path === "/_repositories/xshell-dev");
    repository.options.directory = fileURLToPath(new URL(repository.options.directory, demo));
    const apiKey = randomBytes(32).toString("hex");
    config.auth.identityStore.options.identities["admin-user"].credentials.apiKeys[0].hash = createHash("sha256").update(apiKey).digest("hex");

    // The configured schemes accept credentials only over HTTPS. Trust the loopback fixture certificate for this test.
    const cert = fileURLToPath(new URL("./fixtures/vault-loopback-cert.pem", import.meta.url));
    const key = fileURLToPath(new URL("./fixtures/vault-loopback-key.pem", import.meta.url));
    const trust = getCACertificates("default");
    let child;
    try {
        setDefaultCACertificates([...trust, readFileSync(cert, "utf8")]);
        const host = await startServer(writeConfig("checked-in-demo.json", config), {
            ...env, ASPNETCORE_URLS: "https://127.0.0.1:0",
            Kestrel__Certificates__Default__Path: cert, Kestrel__Certificates__Default__KeyPath: key
        });
        child = host.child;
        const { url } = host;
        const authenticated = { "X-API-Key": apiKey };

        // Validate the catalog and follow the selected manifests for the demo and its dependencies.
        const catalogUrl = url + "/_repositories/xshell-dev/index.json";
        const catalog = await (await fetch(catalogUrl)).json();
        const repositoryValidator = new Validator(RepositorySchema, "2020-12");
        repositoryValidator.addSchema(ContractSchema, ContractSchema.$id);
        const catalogResult = repositoryValidator.validate(catalog);
        assert.equal(catalogResult.valid, true, JSON.stringify(catalogResult.errors));
        const { modules, ...metadata } = catalog;
        for (const id of ["x-demo", "xshell", "x-temp", "x-accounts-login-native"]) {
            const entry = modules[id].versions["0.9.0"];
            assert.equal(entry.baseUrl, id + "/0.9.0.dev/");
            assert.deepEqual(entry.files.find(file => file.path === "/index.json"), { path: "/index.json", size: null, hash: null });
            const response = await fetch(new URL(entry.baseUrl + "index.json", catalogUrl));
            assert.equal(response.status, 200);
            const definition = await response.json();
            assert.equal(definition.id, id);
            assert.equal(definition.version, "0.9.0");
            if (id === "xshell") {
                assert.equal(Object.hasOwn(definition, "xshell"), false);
                assert.equal(Object.hasOwn(definition, "assets"), false);
                assert.equal(definition.resolver.esm.xshell.src, "/xshell.js");
                assert.equal(definition.services.temp, undefined);
            } else if (id === "x-temp") {
                assert.equal(definition.xshell.services.temp.implementation, "/services/temp.js");
                for (const path of ["/contracts/temp.json", "/services/temp.js", "/providers/temp-http.js"])
                    assert.ok(definition.files.some(file => file.path === path), path);
            } else if (id === "x-demo") {
                assert.ok(definition.xshell.services);
                assert.equal(definition.dependencies["x-temp"], "module:x-temp:latest");
                assert.equal(definition.dependencies["x-accounts-login-native"], "module:x-accounts-login-native:latest");
            } else {
                assert.equal(definition.icon, "x-accounts-login-native");
                for (const path of ["/providers/account-login.js", "/pages/login.js", "/icons/x-accounts-login-native.svg"])
                    assert.ok(definition.files.some(file => file.path === path), path);
            }
            assert.deepEqual(Object.entries(entry.dependencies), Object.entries(definition.dependencies ?? {}));
            assert.equal((await fetch(new URL(entry.baseUrl + "manifest.json", catalogUrl))).status, 404);
        }
        assert.deepEqual(metadata, {
            type: "repository",
            id: "xshell",
            label: "XShell",
            description: "XShell framework and modules.",
            author: "Marc Delos Poch",
            website: "https://github.com/marcdp/xshell",
            icon: "x-xshell",
            tags: ["framework"]
        });
        const startup = await readStartup(await fetch(url + "/index.js"));
        assert.equal(startup.root, "module:x-demo:0.9.0");
        assert.deepEqual(startup.repositories, ["/_repositories/xshell-dev/index.json"]);
        assert.equal(startup.xshell.services.temp.options.providers.default.options.url, "/api/temp");
        const login = startup.xshell.services.accounts.options.providers["local-login"];
        assert.equal(login.implementation, "esm:x-accounts-login-native:/providers/account-login.js");
        assert.equal(login.page, "page:x-accounts-login-native:/pages/login.js");
        assert.equal(login.icon, "x-accounts-login-native");
        // The Temp catch-all belongs to the protected route group, as does a valid but missing download.
        for (const path of ["/api/temp/missing.txt", "/api/temp/" + randomUUID() + "/missing.txt"]) {
            const denied = await fetch(url + path);
            assert.equal(denied.status, 401);
            assert.match(denied.headers.get("cache-control"), /private, no-store/);
            assert.equal((await fetch(url + path, { headers: authenticated })).status, 404);
        }
        assert.equal((await fetch(url + "/api/temp/openapi.json")).status, 401);
        const document = await (await fetch(url + "/api/temp/openapi.json", { headers: authenticated })).json();
        assert.deepEqual(document.servers, [{ url: "/api/temp" }]);
        assert.deepEqual(Object.keys(document.paths).sort(), ["/capabilities", "/uploads", "/uploads/complete", "/uploads/parts/{number}", "/{id}/{filename}"]);
        for (const path of ["/api/me", "/api/me/openapi.json"]) {
            const denied = await fetch(url + path);
            assert.equal(denied.status, 401);
            assert.match(denied.headers.get("cache-control"), /private, no-store/);
            assert.equal(await denied.text(), "");
        }
        const filesystemUrl = url + "/api/filesystems/documents";
        assert.equal((await fetch(filesystemUrl + "/openapi.json")).status, 401);
        const filesystemDocument = await (await fetch(filesystemUrl + "/openapi.json", { headers: authenticated })).json();
        assert.deepEqual(filesystemDocument.servers, [{ url: "/api/filesystems/documents" }]);
        assert.deepEqual(Object.keys(filesystemDocument.paths), ["/{filesystemPath}"]);
        assert.deepEqual(Object.keys(filesystemDocument.paths["/{filesystemPath}"]).sort(), ["delete", "get", "head", "options", "patch", "put"]);

        // Use the ordinary JavaScript provider against the configured server and exercise its Fetch streaming transport.
        const authFetch = new AuthFetch({});
        const filesystem = new FilesystemHttp({ authFetch: { fetch(input, init) {
            const headers = new Headers(init?.headers ?? input.headers);
            headers.set("X-API-Key", apiKey);
            return authFetch.fetch(input, { ...init, headers });
        } } }, FilesystemHttp.optionsDefinition.parseUrl(filesystemUrl));
        await filesystem.createDirectory("/reports");
        const entries = [];
        for await (const entry of filesystem.getEntries("/")) entries.push(entry.path);
        assert.deepEqual(entries, ["/reports"]);
        const file = "/reports/demo.txt";
        await filesystem.saveFile(file, new Blob(["demo document"]).stream());
        assert.equal(await filesystem.exists(file), true);
        assert.equal(await new Response(await filesystem.loadReadStream(file)).text(), "demo document");
        assert.equal(await new Response(await filesystem.loadReadStream(file, { offset: 5, length: 8 })).text(), "document");
        await filesystem.setMetadata(file, { source: "cookbook" });
        assert.deepEqual(await filesystem.getMetadata(file), { source: "cookbook" });
        await filesystem.copy(file, "/reports/copy.txt");
        await filesystem.move("/reports/copy.txt", "/reports/moved.txt");
        await filesystem.createDirectory("/archive");
        await filesystem.sync("/reports", "/archive");
        assert.equal(await new Response(await filesystem.loadReadStream("/archive/moved.txt")).text(), "demo document");
        await filesystem.deleteFile(file);
        await filesystem.deleteDirectory("/reports");
        assert.equal(await filesystem.getEntry(file), null);
    } finally {
        if (child) await stopServer(child);
        setDefaultCACertificates(trust);
    }
});

test("server hosts the demo catalog, temp storage, hosted filesystems and SPA from private configuration", async () => {
    const filesystemDirectory = join(directory, "private-filesystem-location");
    mkdirSync(join(filesystemDirectory, "public", "nested"), { recursive: true });
    writeFileSync(join(filesystemDirectory, "private.txt"), "outside the virtual root");
    writeFileSync(join(filesystemDirectory, "public", "nested", "sample.txt"), "filesystem content");
    writeFileSync(join(filesystemDirectory, "public", "nested", "index.html"), "default document");
    writeFileSync(join(filesystemDirectory, "public", "index.html"), "filesystem home");
    const uploadsPath = join(directory, "uploaded-files");
    mkdirSync(join(uploadsPath, "folder"), { recursive: true });
    writeFileSync(join(uploadsPath, "folder", "safe.txt"), "safe to copy");
    writeFileSync(join(uploadsPath, "folder", "literal%20name.txt"), "literal percent");
    const repositoryDirectory = join(directory, "published-repository");
    mkdirSync(repositoryDirectory);
    writeFileSync(join(repositoryDirectory, "index.json"), '{"type":"repository","modules":{}}');
    const verifier = createHash("sha256").update("test-bootstrap-privacy").digest("hex");
    const signatureVerifier = createHash("sha256").update("test-signature-bootstrap-privacy").digest("base64");
    const config = writeConfig("private-host.jsonc", {
        server: { environment: "Development" },
        auth: {
            identityStore: { handler: identityStoreHandler, options: {
                issuer: "https://private-store-issuer.test", identities: {
                    "private-store-subject": { enabled: true, claims: [{ type: "name", value: "private-store-claim" }],
                        credentials: {
                            apiKeys: [{ id: "private-store-key-id", scheme: "local", hash: "${env:XSHELL_TEST_STORE_VERIFIER}" }],
                            httpSignatures: [{ keyId: "private-store-signature-id", scheme: "signed", algorithm: "hmac-sha256",
                                secretKey: "${env:XSHELL_TEST_SIGNATURE_VERIFIER}" }],
                            password: { hash: "${env:XSHELL_TEST_PASSWORD_VERIFIER}" }
                        }
                    }
                }
            } },
            authentication: { schemes: {
                local: { handler: apiKeyHandler, options: {} },
                signed: { handler: httpSignatureHandler, options: { origin: "https://private-store-issuer.test" } }
            } }
        },
        endpoints: [{
            handler: "DProjects.XShell.Endpoints.TempEndpoint",
            path: "/demo/api/temp",
            openApi: true,
            options: { directory: "./${env:XSHELL_TEST_TEMP_DIR}", fileSizeLimit: 100, partSizeLimit: 3 }
        }, {
            handler: filesystemHandler,
            path: "/demo/api/filesystems/documents",
            options: { filesystemUrl: "${env:XSHELL_TEST_FILESYSTEM_DIR}", filesystemPath: "/public", mode: "readOnly", allowDefaultDocument: true }
        }, {
            handler: filesystemHandler,
            path: "/filesystems",
            options: { filesystemUrl: pathToFileURL(uploadsPath).href, mode: "readWrite" }
        }],
        middlewares: [{
            handler: dynamicResourcesHandler,
            path: "/demo/_repositories/xshell-dev",
            options: { directory: relative(directory, join(projectDirectory, "Resources", "DProjects.XShell")) }
        }, {
            handler: staticFilesHandler,
            path: "/demo/published",
            options: { directory: "./published-repository" }
        }, {
            handler: webHandler, path: "/demo",
            options: {
                root: "module:x-demo:0.9.0", repositories: ["/demo/_repositories/xshell-dev/index.json"],
                description: "Hosted demo", params: { tenant: "north" }, contentSecurityPolicy: "default-src 'self'",
                unhandledPrefixes: ["/private-api", "/_", "/api"], xshell: { services: { navigation: { options: { mode: "hash" } } } }
            }
        }]
    });
    const { child, url } = await startServer(config, {
        ...env, XSHELL_TEST_TEMP_DIR: "private-storage-location", XSHELL_TEST_FILESYSTEM_DIR: pathToFileURL(filesystemDirectory).href,
        XSHELL_TEST_STORE_VERIFIER: verifier, XSHELL_TEST_PASSWORD_VERIFIER: passwordVerifier, XSHELL_TEST_SIGNATURE_VERIFIER: signatureVerifier
    });
    try {
        const base = url + "/demo";
        const redirect = await fetch(base, { redirect: "manual" });
        assert.equal(redirect.headers.get("location"), "/demo/");
        const index = await fetch(base + "/");
        assert.equal(index.status, 200);
        const html = await index.text();
        assert.match(html, /name="description" content="Hosted demo"/);
        assert.doesNotMatch(html, /name="xshell:/);
        assert.ok(html.includes('http-equiv="Content-Security-Policy" content="default-src &#39;self&#39;"'));
        const response = await fetch(base + "/index.js");
        assert.equal(response.headers.get("cache-control"), "no-store");
        const startup = await readStartup(response);
        assert.equal(startup.root, "module:x-demo:0.9.0");
        assert.equal(startup.environment, "Development");
        assert.deepEqual(startup.params, { tenant: "north" });
        assert.deepEqual(startup.repositories, ["/demo/_repositories/xshell-dev/index.json"]);
        assert.equal(startup.xshell.services.navigation.options.mode, "hash");
        assert.equal(startup.xshell.services.temp.options.providers.default.options.url, "/demo/api/temp");
        assert.equal(await (await fetch(base + "/cookbook/route")).text(), html);
        const document = await (await fetch(base + "/api/temp/openapi.json")).json();
        assert.deepEqual(document.servers, [{ url: "/demo/api/temp" }]);
        assert.ok(document.paths["/uploads"].post.requestBody.content["application/json"]);
        assert.equal(document.paths["/uploads/parts/{number}"].put.requestBody.content["application/octet-stream"].schema.format, "binary");
        assert.ok(document.paths["/{id}/{filename}"].get.responses["200"]);
        assert.equal((await fetch(url + "/openapi/v1.json")).status, 404);
        assert.equal((await fetch(base + "/private-api/missing")).status, 404);

        const resources = base + "/_repositories/xshell-dev";
        const catalog = await (await fetch(resources + "/index.json")).json();
        assert.ok(catalog.modules["x-demo"]);
        const published = await fetch(base + "/published/index.json");
        assert.equal(await published.text(), '{"type":"repository","modules":{}}');
        assert.equal(published.headers.get("cache-control"), null);
        assert.equal((await fetch(resources + "/x-demo/0.9.0.dev/index.json")).status, 200);
        assert.equal((await fetch(resources + "/private-host.jsonc")).status, 404);
        for (const body of [html, await (await fetch(base + "/index.js")).text(), await (await fetch(base + "/sw.js")).text(), JSON.stringify(catalog)]) {
            assert.doesNotMatch(body, /private-storage-location|private-filesystem-location|private-host\.jsonc|fileSizeLimit|private-store-|identityStore|"apiKeys"/);
            assert.ok(!body.includes(verifier));
            assert.ok(!body.includes(passwordVerifier));
            assert.ok(!body.includes(signatureVerifier));
        }

        const uploaded = await uploadTemp(base + "/api/temp", "test.txt", "temporary content");
        assert.equal(uploaded.status, 201);
        const temp = new URL(await uploaded.text());
        assert.match(temp.pathname, /^\/[a-f0-9]{32}\/test\.txt$/);
        assert.equal(await (await fetch(base + "/api/temp" + temp.pathname)).text(), "temporary content");
        assert.equal((await initializeUpload(base + "/api/temp", "large.bin", 101)).status, 413);
        assert.equal((await fetch(base + "/api/temp", { method: "POST", body: new FormData() })).status, 405);
        assert.equal((await fetch(base + "/api/temp/missing.txt")).status, 404);
        const filesystemUrl = base + "/api/filesystems/documents";
        const fileResponse = await fetch(filesystemUrl + "/nested/sample.txt");
        assert.equal(fileResponse.status, 200);
        assert.equal(await fileResponse.text(), "filesystem content");
        assert.equal(fileResponse.headers.get("x-dprojects-fs-path-prefix"), "/demo/api/filesystems/documents");
        assert.equal((await fetch(filesystemUrl + "/nested/sample.txt", { headers: { "if-modified-since": fileResponse.headers.get("last-modified") } })).status, 304);
        for (const relative of ["", "/nested"]) {
            const response = await fetch(filesystemUrl + relative + "?view=a%2Fb", { redirect: "manual" });
            assert.equal(response.status, 302);
            assert.equal(response.headers.get("location"), "/demo/api/filesystems/documents" + relative + "/?view=a%2Fb");
        }
        assert.equal(await (await fetch(filesystemUrl + "/")).text(), "filesystem home");
        assert.equal(await (await fetch(filesystemUrl + "/nested/")).text(), "default document");
        assert.equal((await fetch(filesystemUrl + "/private.txt")).status, 404);
        assert.equal((await fetch(filesystemUrl + "/private-host.jsonc")).status, 404);
        assert.equal((await fetch(filesystemUrl + "/%252e%252e/private.txt")).status, 400);
        assert.equal((await fetch(filesystemUrl + "/written.txt", { method: "PUT", body: "denied" })).status, 405);
        const unmatchedApi = await fetch(filesystemUrl + "-other/nested/sample.txt");
        assert.equal(unmatchedApi.status, 404);
        assert.doesNotMatch(await unmatchedApi.text(), /<script type="module"/);

        const uploads = url + "/filesystems";
        const listing = await fetch(uploads + "/folder", { headers: { accept: "application/vnd.dprojects.fs.entries+json" } });
        assert.equal(listing.status, 200);
        const entries = (await listing.text()).trim().split("\n").map(line => JSON.parse(line).path).sort();
        assert.deepEqual(entries, ["/folder/literal%20name.txt", "/folder/safe.txt"]);

        const put = await fetch(uploads + "/written.txt", { method: "PUT", body: "uploaded" });
        assert.equal(put.status, 201, await put.text());
        for (const [operation, destination, source] of [
            ["copy", "copied.txt", "/filesystems/written.txt"],
            ["move", "moved.txt", "/filesystems/copied.txt"]
        ]) {
            const result = await fetch(uploads + "/" + destination, {
                method: "PUT", headers: { "content-type": `application/vnd.dprojects.fs.${operation}+json` },
                body: JSON.stringify({ source, overwrite: true })
            });
            assert.equal(result.status, 201, await result.text());
            assert.equal(await (await fetch(uploads + "/" + destination)).text(), "uploaded");
        }
        const snapshot = await fetch(uploads + "/snapshot", {
            method: "PUT", headers: { "content-type": "application/vnd.dprojects.fs.copy+json" },
            body: JSON.stringify({ source: "/filesystems/folder", recursive: true })
        });
        assert.equal(snapshot.status, 201);
        assert.equal(await (await fetch(uploads + "/snapshot/safe.txt")).text(), "safe to copy");
        const folder = await fetch(uploads + "/synced", {
            method: "PUT", headers: { "content-type": "application/vnd.dprojects.fs.entry.directory+json" }
        });
        assert.equal(folder.status, 201);
        const sync = await fetch(uploads + "/synced", {
            method: "PUT", headers: { "content-type": "application/vnd.dprojects.fs.sync+json" },
            body: JSON.stringify({ source: "/filesystems/folder", mode: "LeftToRight" })
        });
        assert.equal(sync.status, 200);
        assert.equal(await (await fetch(uploads + "/synced/literal%2520name.txt")).text(), "literal percent");
        assert.equal((await fetch(uploads + "/snapshot", { method: "DELETE" })).status, 200);
        assert.equal((await fetch(uploads + "/folder", { method: "DELETE" })).status, 200);
        assert.equal(JSON.parse(readFileSync(config, "utf8")).middlewares.at(-1).options.root, "module:x-demo:0.9.0");
        assert.equal((await fetch(filesystemUrl + "/written.txt")).status, 404);
    } finally {
        await stopServer(child);
    }
});

test("server preserves explicit repositories and starts without a local repository in Production", async () => {
    const config = writeConfig("production.jsonc", {
        middlewares: [{
            handler: webHandler, path: "/",
            options: { root: "module:x-demo:0.9.0", repositories: ["/repository/index.json", "https://example.test/other/index.json"] }
        }]
    });
    const { child, url } = await startServer(config);
    try {
        const response = await fetch(url + "/index.js");
        assert.equal(response.headers.get("cache-control"), "no-cache");
        const startup = await readStartup(response);
        assert.equal(startup.environment, "Production");
        assert.deepEqual(startup.repositories, ["/repository/index.json", "https://example.test/other/index.json"]);
        assert.deepEqual(startup.xshell, {});
        assert.equal(Object.hasOwn(startup, "client"), false);
        assert.equal((await fetch(url + "/api/temp", { method: "POST" })).status, 404);
        assert.equal((await fetch(url + "/api/filesystems/missing.txt")).status, 404);
        assert.equal((await fetch(url + "/_repositories/xshell-dev/xshell/xshell.js")).status, 404);
    } finally {
        await stopServer(child);
    }
});

test("standalone servers serve only their configured capabilities", async () => {
    const root = join(directory, "standalone");
    mkdirSync(root);
    writeFileSync(join(root, "welcome.txt"), "static only");
    for (const [name, configuration, path, status, content] of [
        ["empty", {}, "/", 404, ""],
        ["static", { middlewares: [{ handler: staticFilesHandler, path: "/", options: { directory: "./standalone" } }] }, "/welcome.txt", 200, "static only"],
        ["repository", { middlewares: [{ handler: dynamicResourcesHandler, path: "/repository", options: { directory: "./standalone" } }] },
            "/repository/index.json", 200, { type: "repository", id: "", label: "", description: "", author: "", website: "", icon: "", tags: [], modules: {} }],
        ["filesystem", { endpoints: [{ handler: filesystemHandler, path: "/filesystems/documents", options: { filesystemUrl: "mem:" } }] },
            "/filesystems/documents/", 200, ""]
    ]) {
        const config = writeConfig(`standalone-${name}.jsonc`, configuration);
        const { child, url } = await startServer(config);
        try {
            const response = await fetch(url + path);
            assert.equal(response.status, status);
            assert.deepEqual(typeof content === "string" ? await response.text() : await response.json(), content);
            assert.equal((await fetch(url + "/index.js")).status, 404);
            assert.equal((await fetch(url + "/unhandled-client-route")).status, 404);
        } finally {
            await stopServer(child);
        }
    }
});

test("resource initialization rejects missing, nonphysical and private directories without exposing their values", () => {
    for (const handler of [dynamicResourcesHandler, staticFilesHandler]) {
        for (const options of [{}, { directory: "./private-missing-resources" }, { directory: "mem:private-provider" }, { directory: "." }]) {
            const config = writeConfig("private-resource-host.jsonc", {

                middlewares: [{ handler, path: "/repository", options }]
            });
            const result = command(["--config", config]);
            assert.equal(result.status, 126, result.error ?? result.stderr);
            assert.match(result.stderr, /middlewares\[0\]\.handler: Middleware initialization failed/);
            assert.doesNotMatch(result.stdout + result.stderr, /private-missing-resources|private-provider|private-resource-host|Now listening on:/);
        }
    }
});

test("both resource handlers reject the obsolete development option", () => {
    for (const [handler, development] of [[dynamicResourcesHandler, true], [staticFilesHandler, false]]) {
        const config = writeConfig("private-resource-host.jsonc", {

            middlewares: [{ handler, path: "/repository", options: { directory: "./private-missing-resources", development } }]
        });
        const result = command(["--config", config]);
        assert.equal(result.status, 126, result.error ?? result.stderr);
        assert.match(result.stderr, /middlewares\[0\]\.options\.development/);
        assert.doesNotMatch(result.stdout + result.stderr, /private-missing-resources|private-provider|private-resource-host|Now listening on:/);
    }
});

test("the removed ResourcesMiddleware handler no longer resolves", () => {
    const config = writeConfig("legacy-resources-handler.jsonc", {
        middlewares: [{ handler: "DProjects.XShell.Middlewares.ResourcesMiddleware", path: "/repository" }]
    });
    const result = command(["--config", config]);
    assert.equal(result.status, 126, result.error ?? result.stderr);
    assert.match(result.stderr, /middlewares\[0\]\.handler: Middleware type could not be resolved/);
    assert.doesNotMatch(result.stdout + result.stderr, /ResourcesMiddleware|Now listening on:/);
});

test("an explicit override cannot hide conflicting Temp publications", () => {
    const config = writeConfig("conflicting-temp.jsonc", {

        endpoints: ["/temp", "/demo/uploads"].map(path => ({
            handler: "DProjects.XShell.Endpoints.TempEndpoint",
            path,
            options: { directory: "./private-storage-marker" }
        })),
        middlewares: [{
            handler: webHandler, path: "/",
            options: { root: "module:x-demo:0.9.0", repositories: ["/repository/index.json"], xshell: { services: { temp: { options: { providers: { default: { options: { url: "/override" } } } } } } } }
        }]
    });
    const result = command(["--config", config]);
    assert.equal(result.status, 126, result.error ?? result.stderr);
    assert.match(result.stderr, /endpoints\[1\].GetXShellConfiguration: Conflicting contribution at 'services.temp.options.providers.default.options.url' from endpoints\[0\]/);
    assert.doesNotMatch(result.stdout + result.stderr, /private-storage-marker|Now listening on:/);
});

test("root-mounted Temp accepts uploads and serves their downloads at the origin root", async () => {
    const config = writeConfig("root-temp.jsonc", {
        endpoints: [{ handler: "DProjects.XShell.Endpoints.TempEndpoint", path: "/", options: { directory: "./root-store" } }]
    });
    const { child, url } = await startServer(config);
    try {
        const uploaded = await uploadTemp(url, "literal%20name.txt", "root-mounted content");
        assert.equal(uploaded.status, 201);
        const file = new URL(await uploaded.text());
        assert.match(file.pathname, /literal%2520name\.txt$/);
        assert.equal(await (await fetch(url + file.pathname)).text(), "root-mounted content");
        assert.equal((await fetch(url + "/index.js")).status, 404);
    } finally {
        await stopServer(child);
    }
});

test("server rejects invalid mount paths before listening", () => {
    const config = writeConfig("invalid-endpoint.jsonc", {

        endpoints: [{ handler: "DProjects.XShell.Endpoints.TempEndpoint", path: "private-options-marker", options: { directory: "./data" } }]
    });
    const result = command(["--config", config]);
    assert.equal(result.status, 126, result.error ?? result.stderr);
    assert.match(result.stderr, /endpoints\[0\]\.path: Expected a valid literal HTTP mount path/);
    assert.doesNotMatch(result.stdout + result.stderr, /private-options-marker|Now listening on:/);
});

test("server redacts invalid provider references during declarative endpoint activation", () => {
    const config = writeConfig("invalid-filesystem-options.jsonc", {

        endpoints: [{
            handler: filesystemHandler,
            path: "/filesystem",
            options: { filesystemUrl: "${env:XSHELL_TEST_FILESYSTEM_URL}" }
        }]
    });
    const result = command(["--config", config], { env: { ...env, XSHELL_TEST_FILESYSTEM_URL: "private-provider-marker:user:password" } });
    assert.equal(result.status, 126, result.error ?? result.stderr);
    assert.match(result.stderr, /endpoints\[0\]\.handler: Endpoint initialization failed/);
    assert.doesNotMatch(result.stdout + result.stderr, /private-provider-marker|password|Now listening on:/);
});

test("server refuses Temp storage that contains the selected private configuration", () => {
    const storage = join(directory, "private-config-location");
    const uploadDirectory = join(storage, "0898cb9771744ff4852d6c8528deea420");
    mkdirSync(uploadDirectory, { recursive: true });
    const config = writeConfig(join("private-config-location", "0898cb9771744ff4852d6c8528deea420", "server.jsonc"), {

        endpoints: [{ handler: "DProjects.XShell.Endpoints.TempEndpoint", path: "/temp", options: { directory: ".." } }]
    });
    const result = command(["--config", config]);
    assert.equal(result.status, 126, result.error ?? result.stderr);
    assert.match(result.stderr, /endpoints\[0\]: Temporary storage must not contain the private server configuration file/);
    assert.doesNotMatch(result.stdout + result.stderr, /private-config-location|Now listening on:/);
});

test("server rejects unknown and obsolete Temp options without echoing their values", () => {
    for (const property of ["path", "basePath", "typo"]) {
        const config = writeConfig("unknown-temp-option.jsonc", {

            endpoints: [{
                handler: "DProjects.XShell.Endpoints.TempEndpoint",
                path: "/temp",
                options: { directory: "./data", [property]: "private-options-marker" }
            }]
        });
        const result = command(["--config", config]);
        assert.equal(result.status, 126, result.error ?? result.stderr);
        assert.ok(result.stderr.includes(`endpoints[0].options.${property}`), result.stderr);
        assert.doesNotMatch(result.stdout + result.stderr, /private-options-marker|Now listening on:/);
    }
});

test("the server rejects legacy filesystem middleware handler names before listening", () => {
    const handlers = [legacyFilesystemHandler, legacyFilesystemHandler + ", DProjects.Fs.Http",
        legacyFilesystemHandler + ", DProjects.Fs.Http, Version=1.0.0.0, Culture=neutral, PublicKeyToken=null"];
    for (const declarations of ["middlewares", "endpoints"]) {
        for (const [index, handler] of handlers.entries()) {
            const config = writeConfig(`legacy-${declarations}-${index}.jsonc`, { [declarations]: [{ handler, path: "/filesystems" }] });
            const result = command(["--config", config]);
            assert.equal(result.status, 126, result.error ?? result.stderr);
            assert.match(result.stderr, /Use DProjects\.XShell\.Endpoints\.FilesystemEndpoint under endpoints/);
            assert.doesNotMatch(result.stdout + result.stderr, /Now listening on:/);
        }
    }
});

test("the removed filesystem adapter no longer resolves", () => {
    const config = writeConfig("legacy-filesystem-middleware.jsonc", {

        middlewares: [{ handler: "DProjects.XShell.Middlewares.FilesystemShareMiddleware", path: "/filesystems" }]
    });
    const result = command(["--config", config]);
    assert.equal(result.status, 126, result.error ?? result.stderr);
    assert.match(result.stderr, /middlewares\[0\]\.handler: Middleware type could not be resolved/);
    assert.doesNotMatch(result.stdout + result.stderr, /FilesystemShareMiddleware|Now listening on:/);
});

test("a root-mounted writeOnly filesystem rejects reads and routes unknown methods to 405", async () => {
    const filesystemDirectory = join(directory, "root-filesystem");
    mkdirSync(filesystemDirectory);
    const config = writeConfig("root-filesystem.jsonc", {

        endpoints: [{ handler: filesystemHandler, path: "/", options: { filesystemUrl: pathToFileURL(filesystemDirectory).href, mode: "writeOnly" } }]
    });
    const { child, url } = await startServer(config);
    try {
        const put = await fetch(url + "/draft.txt", { method: "PUT", body: "draft" });
        assert.equal(put.status, 201, await put.text());
        assert.equal(readFileSync(join(filesystemDirectory, "draft.txt"), "utf8"), "draft");
        for (const method of ["GET", "HEAD"]) {
            const response = await fetch(url + "/draft.txt", { method });
            assert.equal(response.status, 405);
            assert.deepEqual(response.headers.get("allow").split(/,\s*/).sort(), ["DELETE", "OPTIONS", "PATCH", "PUT"]);
        }
        const options = await fetch(url + "/draft.txt", { method: "OPTIONS" });
        assert.equal(options.status, 204);
        assert.equal((await fetch(url + "/draft.txt", { method: "POST" })).status, 405);
    } finally {
        await stopServer(child);
    }
});

for (const linked of [false, true]) {
    test(`filesystem storage protects private configuration and policy boundaries${linked ? " through links" : ""}`, t => {
        const label = linked ? "linked" : "direct";
        const storage = join(directory, `${label}-storage`);
        const alias = linked ? join(directory, "storage-alias") : storage;
        mkdirSync(join(storage, "public"), { recursive: true });
        if (linked) {
            try {
                symlinkSync(storage, alias, process.platform === "win32" ? "junction" : "dir");
            } catch (error) {
                if (!["EACCES", "ENOTSUP", "EPERM"].includes(error.code)) throw error;
                return t.skip("Creating directory links requires privileges on this host");
            }
        }
        const mount = (path, folder, authorization, filesystemPath = "/") => ({ handler: filesystemHandler, path, authorization,
            options: { filesystemUrl: pathToFileURL(folder).href, filesystemPath } });

        // Check the mounted directory against the private configuration even when no mount has a policy.
        const privateConfig = join(storage, "server.jsonc");
        writeFileSync(privateConfig, JSON.stringify({ endpoints: [mount("/hosted", alias, null)] }));
        const exposure = command(["--config", privateConfig]);
        assert.equal(exposure.status, 126, exposure.error ?? exposure.stderr);
        assert.match(exposure.stderr, /must not contain the private server configuration file/);

        // Compare the resolved subtree against both other endpoints and middleware storage.
        const auth = { authentication: { schemes: { key: { handler: apiKeyHandler, options: { credentials: {
            writer: { hash: createHash("sha256").update("writer-key").digest("hex") }
        } } } } }, authorization: { policies: { private: { schemes: ["key"] } } } };
        const protectedMount = mount("/private", storage, "private", "/public");
        const aliasDirectory = join(alias, "public");
        for (const [index, declaration] of [
            { endpoints: [protectedMount, mount("/alias", aliasDirectory, null)] },
            { endpoints: [protectedMount], middlewares: [{ handler: staticFilesHandler, path: "/alias", options: { directory: aliasDirectory } }] }
        ].entries()) {
            const result = command(["--config", writeConfig(`${label}-physical-alias-${index}.jsonc`, { auth, ...declaration })]);
            assert.equal(result.status, 126, result.error ?? result.stderr);
            assert.match(result.stderr, /Overlapping middleware resource directories and endpoint storage must use the same authorization policy/);
        }
    });
}
