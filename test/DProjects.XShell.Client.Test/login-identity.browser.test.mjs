import assert from "node:assert/strict";
import {execFileSync, spawn} from "node:child_process";
import {createHash, generateKeyPairSync, pbkdf2Sync, randomBytes, X509Certificate} from "node:crypto";
import {once} from "node:events";
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {basename, dirname, join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {fileURLToPath} from "node:url";
import test from "node:test";
import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";

const repo = new URL("../../", import.meta.url);
const project = fileURLToPath(new URL("src/DProjects.XShell/", repo));
const resources = join(project, "Resources", "DProjects.XShell");
const framework = "/_assets/xshell/1.0.0.dev/";
const login = "/_assets/x-login/1.0.0.dev/";
const password = "  fixture:密碼  ";

function passwordHash(password) {
    // Generate the same ASP.NET Identity V3 verifier shape used by the server fixture.
    const header = Buffer.alloc(13), salt = randomBytes(16);
    header[0] = 1;
    header.writeUInt32BE(2, 1);
    header.writeUInt32BE(100_000, 5);
    header.writeUInt32BE(salt.length, 9);
    return Buffer.concat([header, salt, pbkdf2Sync(password, salt, 100_000, 32, "sha512")]).toString("base64");
}

async function exercise({framework, login, password}) {
    const load = path => import(path);
    const [{default:Identities}, {default:Vault}, {default:JsonValidator}, {default:LoginClient},
        {default:Provider}, {default:normalizeRealm}, {default:Services}] = await Promise.all([
        framework + "services/identities/identities.js", framework + "services/vault/vault.js", framework + "services/json-validator.js",
        login + "utils/login-client.js", login + "providers/identity-login.js",
        framework + "services/vault/connections/realm.js", framework + "services.js"
    ].map(load));
    const assert = (condition, message) => { if (!condition) throw new Error(message); };
    const reject = async (operation, message) => {
        try { await operation; } catch { return; }
        throw new Error(message);
    };
    const endpoint = location.origin + "/api/login", me = location.origin + "/api/me";
    const options = {endpoint, meEndpoint:me, resource:me};
    const providers = {
        login:{label:"Fixture Login", implementation:"esm:x-login:/providers/identity-login.js", options},
        denied:{label:"Fixture denied", implementation:"esm:x-login:/providers/identity-login.js",
            options:{...options, meEndpoint:location.origin + "/api/admin/me"}},
        failed:{label:"Fixture rollback", implementation:"esm:failed-fixture", options}
    };
    const config = {app:{}, xshell:{assets:{path:framework.slice(0, -1)}, services:{identities:{options:{providers}}}}};
    const activity = [], bus = {emit(event, detail) { activity.push({event, detail}); }};
    const localPassword = "Synthetic local Vault passphrase";
    let unlocks = 0, allowUnlock = false;
    const vaultServices = new Services();
    vaultServices.register("dialog", {async open() {
        unlocks++;
        if (allowUnlock) await vault.unlock({password:localPassword});
    }});
    const vault = new Vault({config, bus, services:vaultServices}, {pageUnlock:"page:x:/pages/preferences/vault-unlock.js"});
    let issued, username = "test-user", closeSignIn = false;

    // Replace only the interactive navigation step. LoginClient and MeClient use the real TLS host.
    const navigation = {async navigate({href, open, params, context, ...rest}) {
        assert(href === "page:x-login:/pages/login.js" && open === "dialog" && !Object.keys(rest).length &&
            context.providerId === params.provider && Object.hasOwn(providers, params.provider),
            "The provider did not open the ordinary Login workflow");
        assert(!Object.hasOwn(context, "endpoint") && !Object.hasOwn(context, "label"), "Public registration fields were copied into context");
        if (closeSignIn) return;
        const client = new LoginClient({endpoint:providers[params.provider].options.endpoint});
        const catalog = await client.listProviders({signal:context.signal});
        const providerId = catalog[0].id;
        const challenge = await client.exchange(providerId, {}, {signal:context.signal});
        assert(challenge.challenge?.type === "form", "The server did not issue a password challenge");
        const response = await client.exchange(providerId, {data:{username, password}}, {signal:context.signal});
        assert(response.status === "success", "The server did not issue fixture credentials");
        issued = response.tokens;
        const delivery = new AbortController();
        assert(context.onAuthenticated({providerId, response}, {signal:delivery.signal}), "Private result delivery failed");
        delivery.abort();
        return true;
    }};
    // class
    class FailedProvision extends Provider {
        // methods
        async create(context) {
            const draft = await super.create(context);
            return {...draft, provision:async (...args) => {
                await draft.provision(...args);
                throw new Error("Intentional fixture failure after writing the resources");
            }};
        }
    }
    const loader = {async load(reference) {
        if (reference === "esm:x-login:/providers/identity-login.js") return Provider;
        if (reference === "esm:failed-fixture") return FailedProvision;
        if (reference === "esm:" + framework + "services/vault/connections/realm.js") return normalizeRealm;
        throw new Error("Unexpected resource");
    }};
    const services = {resolve:name => ({config, loader, vault, navigation})[name]};
    const identities = new Identities({config, bus, services, loader, jsonValidator:new JsonValidator()}, {providers});
    try {
        await vault.ready();
        await vault.initialize({password:localPassword});
        await vault.lock();
        closeSignIn = true;
        assert(await identities.createWithProvider("login") === undefined && unlocks === 0, "Sign-in cancellation accessed Vault");
        closeSignIn = false;
        await reject(identities.createWithProvider("denied"), "A failed account lookup published an Identity");
        assert(unlocks === 0 && (await identities.list()).length === 0, "A failed account lookup accessed Vault or provisioned an Identity");
        await reject(identities.createWithProvider("login"), "Cancelling Vault unlock published an Identity");
        assert(!await identities.list().then(items => items.length) && unlocks === 1 && vault.status === "locked",
            "Cancelling local unlock exposed pending resources");

        allowUnlock = true;
        const identity = await identities.createWithProvider("login");
        const info = await identity.getInfo();
        assert(info.subject === "test-user" && info.issuer === "https://localhost:7443" && info.label === "Test User",
            "The browser did not associate the authenticated server account");
        const connection = await identity.connections.getInfo("login-bearer");
        const firstTokens = issued;
        assert(connection.authType === "httpBearer" && connection.identityId === info.id && !Object.hasOwn(connection, "authInfo"),
            "The Connection was improperly scoped or exposed its credentials");
        assert(!connection.description && (await identity.secrets.list()).length === 0,
            "The Connection referenced or created a separate credential Secret");
        const selection = info.name + ":login-bearer";
        const fetchIdentity = async () => {
            const response = await identity.connections.fetch(me, {connection:selection});
            assert(response.ok, "The existing Bearer Connection could not access MeEndpoint");
            return response.json();
        };
        assert((await fetchIdentity()).subject === "test-user", "Authenticated Connection used the wrong account");
        await reject(identity.connections.fetch(location.origin + "/fixture/", {connection:selection}),
            "The Connection fetched a destination outside its realm");

        // Let the real issuer's deadlines drive renewal and the subsequent need for reauthentication.
        const expire = timestamp => new Promise(resolve => setTimeout(resolve, Math.max(0, Date.parse(timestamp) - Date.now() + 25)));
        await expire(firstTokens.access.expiresAt);
        assert((await fetchIdentity()).subject === "test-user", "Renewal did not resume authenticated access");
        const renewed = await identity.connections.getInfo("login-bearer");
        assert(renewed.id === connection.id && renewed.revision === connection.revision + 1 &&
            (await fetchIdentity()).subject === "test-user" &&
            (await identity.connections.getInfo("login-bearer")).revision === renewed.revision,
            "The subsequent request did not reuse the committed credential");
        await expire(firstTokens.refresh.expiresAt);
        try {
            await fetchIdentity();
            throw new Error("An expired refresh credential remained usable");
        } catch (error) {
            assert(error.code === "connection-authentication-required", "Refresh expiration did not require authentication");
        }

        username = "other-user";
        await reject(identities.manage(info.id), "Management accepted the wrong account");
        assert((await identity.connections.getInfo("login-bearer")).revision === renewed.revision, "Wrong-account sign-in replaced resources");
        username = "test-user";
        assert(await identities.manage(info.id) === true, "Reauthentication failed");
        const replacement = await identity.connections.getInfo("login-bearer");
        assert(replacement.id === connection.id && replacement.revision === renewed.revision + 1 &&
            (await identity.connections.list()).length === 1 && (await identity.secrets.list()).length === 0 &&
            (await fetchIdentity()).subject === "test-user", "Reauthentication did not switch the committed credentials");
        await reject(identities.createWithProvider("failed"), "A failed provisioning callback published an Identity");
        assert((await identities.list()).length === 1 && (await vault.orphans.list()).length === 0,
            "Rollback left an incomplete Identity or unowned resource");
        const exposed = JSON.stringify([await identities.list(), activity, history.state, location.href]);
        assert(![issued.access.value, issued.refresh.value, firstTokens.access.value, firstTokens.refresh.value].some(value => exposed.includes(value)) &&
            localStorage.length === 0 && sessionStorage.length === 0, "Credentials escaped the trusted workflow");

        // Keep the ownership check in force after renewal and reauthentication, then remove the Identity and its Connection.
        const restricted = await identities.remove(info.id).then(() => null, error => error.code);
        assert(restricted === "identity-owned-resources", "Deletion did not protect the owned Connection");
        await identities.remove(info.id, {cascade:true});
        assert((await identities.list()).length === 0 && (await vault.orphans.list()).length === 0,
            "Cascade deletion left the Identity or its Connection in Vault");
        await reject(vault.connections.fetch(me, {connection:selection, interactive:false}), "Deleted credentials still authorized a request");
    } finally { identities.dispose(); }
}

test("Chromium completes the LoginEndpoint Identity lifecycle through renewal, reauthentication and deletion",
    {...chromiumOnly, timeout:90_000}, async t => {
        const temp = await realpath(tmpdir()), workspace = await mkdtemp(join(temp, "xshell-native-login-"));
        let server;
        t.after(async () => {
            if (server && server.exitCode === null && server.signalCode === null) {
                const exited = once(server, "exit");
                server.kill();
                await exited;
            }
            const path = await realpath(workspace);
            if (dirname(path) === temp && basename(path).startsWith("xshell-native-login-")) {
                await rm(path, {recursive:true, force:true, maxRetries:3});
            }
        });
        const assembly = process.env.XSHELL_TEST_ASSEMBLY ?? join(project, "bin", "Release", "net10.0", "DProjects.XShell.dll");
        if (!process.env.XSHELL_TEST_ASSEMBLY) {
            execFileSync("dotnet", ["build", join(project, "DProjects.XShell.csproj"), "--configuration", "Release", "--no-restore", "-m:1",
                "-p:UseSharedCompilation=false"], {encoding:"utf8", windowsHide:true});
        }

        // Serve fixture code and generation-addressed modules from the same real HTTPS server as LoginEndpoint and MeEndpoint.
        const config = JSON.parse((await readFile(new URL("config/server.auth.jsonc", repo), "utf8")).replace(/^\s*\/\/[^\r\n]*/gm, ""));
        config.auth.login.tokenIssuer.options.accessTokenLifetime = "00:00:04";
        config.auth.login.tokenIssuer.options.refresh.lifetime = "00:00:10";
        const folder = join(workspace, "public");
        await mkdir(folder);
        await writeFile(join(folder, "index.html"), '<!doctype html><meta charset="utf-8"><script type="module" src="./test.js"></script>');
        await writeFile(join(folder, "test.js"), "(" + exercise + ")(" + JSON.stringify({framework, login, password}) +
            ").then(() => { globalThis.outcome = 'passed'; }, error => { globalThis.outcome = error.stack; });");
        config.middlewares = [[framework.slice(0, -1), join(resources, "xshell")], [login.slice(0, -1), join(resources, "x-login")],
            ["/fixture", folder]].map(([path, directory]) => ({
            path, handler:"DProjects.XShell.Middlewares.StaticFilesMiddleware", options:{directory}
        }));
        const store = config.auth.identityStore.options.identities;
        store["other-user"] = {...store["test-user"]};
        const settings = join(workspace, "server.json");
        await writeFile(settings, JSON.stringify(config));

        // Reuse the pinned browser TLS certificate and the checked-in authentication fixture with fresh signing keys.
        const certificate = fileURLToPath(new URL("./fixtures/vault-loopback-cert.pem", import.meta.url));
        const key = fileURLToPath(new URL("./fixtures/vault-loopback-key.pem", import.meta.url));
        const pin = createHash("sha256").update(new X509Certificate(await readFile(certificate)).publicKey.export({type:"spki", format:"der"})).digest("base64");
        const access = generateKeyPairSync("ec", {namedCurve:"P-256"});
        const refresh = generateKeyPairSync("ec", {namedCurve:"P-256"});
        const env = {...process.env, ASPNETCORE_URLS:"https://127.0.0.1:0", DOTNET_ENVIRONMENT:"Production",
            Kestrel__Certificates__Default__Path:certificate, Kestrel__Certificates__Default__KeyPath:key,
            XSHELL_AUTH_PASSWORD_HASH:passwordHash(password),
            XSHELL_AUTH_ACCESS_PRIVATE_KEY:access.privateKey.export({type:"pkcs8", format:"pem"}),
            XSHELL_AUTH_ACCESS_PUBLIC_KEY:access.publicKey.export({type:"spki", format:"pem"}),
            XSHELL_AUTH_REFRESH_PRIVATE_KEY:refresh.privateKey.export({type:"pkcs8", format:"pem"})};
        server = spawn("dotnet", [assembly, "server", "--config", settings], {env, windowsHide:true});
        const ready = Promise.withResolvers();
        let output = "";
        const inspect = chunk => {
            output += chunk;
            const origin = /Now listening on:\s+(https:\/\/127\.0\.0\.1:\d+)/u.exec(output)?.[1];
            if (origin) ready.resolve(origin);
        };
        server.stdout.on("data", inspect);
        server.stderr.on("data", inspect);
        server.once("error", ready.reject);
        server.once("exit", () => ready.reject(new Error("Fixture host exited.\n" + output)));
        const origin = await Promise.race([ready.promise, delay(15_000, undefined, {ref:false}).then(() => {
            throw new Error("TLS authentication fixture did not start.\n" + output);
        })]);
        await withChromiumPage(join(workspace, "profile"), async page => {
            await page.send("Page.navigate", {url:origin + "/fixture/"});
            for (let attempt = 0; attempt < 700; attempt++) {
                const outcome = await page.evaluate("globalThis.outcome");
                if (outcome) {
                    assert.equal(outcome, "passed");
                    return;
                }
                await delay(50);
            }
            assert.fail("Chromium did not complete the Login Identity workflow.");
        }, ["--ignore-certificate-errors-spki-list=" + pin]);
    });
