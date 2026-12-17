import assert from "node:assert/strict";
import {execFileSync, spawn} from "node:child_process";
import {createHash, generateKeyPairSync, pbkdf2Sync, randomBytes, X509Certificate} from "node:crypto";
import {once} from "node:events";
import {mkdtemp, readFile, realpath, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {basename, dirname, join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {fileURLToPath} from "node:url";
import test from "node:test";
import {chromiumOnly, withChromiumPage} from "./helpers/chromium.mjs";

const repo = new URL("../../", import.meta.url);
const project = fileURLToPath(new URL("src/DProjects.XShell/", repo));
const resources = join(project, "Resources", "DProjects.XShell");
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

async function exercise({framework, login, accountsPath, password}) {
    const [{default:Accounts}, {default:AuthFetch}, {default:JsonValidator}, {default:LoginClient}] = await Promise.all([
        accountsPath + "services/accounts/client.js", accountsPath + "services/auth-fetch.js",
        framework + "services/json-validator.js", login + "utils/login-client.js"
    ].map(path => import(path)));
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const failed = async operation => {
        try { await operation; } catch (error) { return error.code ?? error.name; }
        throw new Error("Expected the Account workflow to fail");
    };
    const endpoint = location.origin + "/api/login", me = location.origin + "/api/me";
    const options = {endpoint, meEndpoint:me, resource:location.origin + "/api/"};
    const providerReference = "esm:x-accounts-login:/providers/account-login.js";
    const page = "page:x-accounts-login:/pages/login.js";
    const providers = {
        login:{label:"Fixture Login", implementation:providerReference, page, options},
        denied:{label:"Fixture denied", implementation:providerReference, options:{...options, meEndpoint:location.origin + "/api/admin/me"}},
        invalid:{label:"Fixture invalid", implementation:providerReference, options:{...options, resource:"https://other.invalid/api/"}}
    };
    const config = {xshell:{assets:{path:framework.slice(0, -1)}}};
    const resolver = {resolve(ref) {
        const path = ref === providerReference ? login + "providers/account-login.js" : ref.slice(4);
        return {url:new URL(path, location.origin).href};
    }};
    const passwordVault = "Synthetic local Vault passphrase";
    const activity = [], bus = {emit(event, detail) { activity.push({event, detail}); }};
    let prompt;
    const dialog = {open() { prompt.entered.resolve(); return prompt.resume.promise; }};
    const jsonValidator = new JsonValidator();
    const services = {has:id => id === "dialog", resolve:id => id === "jsonValidator" ? jsonValidator : dialog};
    const accounts = new Accounts({config, resolver, bus, services},
        {providers, vault:{pageUnlock:"page:x-accounts:/pages/preferences/accounts-vault-unlock.js"}});
    const {vault} = accounts;
    const authFetch = new AuthFetch({accounts, config, resolver});
    const credentials = [];
    async function signIn(username = "test-user") {
        // Exercise the real discovery, challenge and issuance endpoints using the document client.
        const client = new LoginClient({endpoint});
        const [provider] = await client.listProviders();
        const challenge = await client.exchange(provider.id);
        check(challenge.challenge?.type === "form", "The server did not issue a password challenge");
        const response = await client.exchange(provider.id, {data:{username, password}});
        check(response.status === "success", "The server did not issue credentials");
        credentials.push(response.tokens.access.value, response.tokens.refresh.value);
        return {tokens:response.tokens};
    }
    const unlock = () => vault.unlock({password:passwordVault});
    const newPrompt = () => ({entered:Promise.withResolvers(), resume:Promise.withResolvers()});
    const expected = (info, connection) => ({accountRevision:info.revision, connectionId:connection.id, connectionRevision:connection.revision});

    try {
        check(accounts.listProviders().find(item => item.id === "login").page === page, "The browser did not discover the configured sign-in Page");
        await vault.ready();
        await vault.initialize({password:passwordVault});
        await vault.lock();

        const issued = await signIn();
        check(await failed(accounts.createWithProvider("invalid", issued)) === "account-provider-unavailable", "Invalid destination was accepted");
        check(await failed(accounts.createWithProvider("denied", issued)) === "account-provider-failed", "MeEndpoint denial was accepted");
        check((await accounts.list()).length === 0, "A Provider failure published an Account");

        // A locked Vault leaves the reservation hidden. Cancel the workflow while it is awaiting the document.
        prompt = newPrompt();
        const abort = new AbortController();
        const pending = failed(accounts.createWithProvider("login", issued, {signal:abort.signal}));
        await prompt.entered.promise;
        check((await accounts.list()).length === 0, "An Account was visible before credentials were provisioned");
        abort.abort();
        await pending;
        prompt.resume.resolve();
        await unlock();
        check((await accounts.list()).length === 0, "Canceled provisioning published an Account");

        // Canceling the Vault prompt without granting admission also fails closed.
        await vault.lock();
        prompt = newPrompt();
        const refusing = failed(accounts.createWithProvider("login", await signIn()));
        await prompt.entered.promise;
        prompt.resume.resolve();
        check(await refusing === "account-provisioning-failed", "Locked Vault did not reject credential provisioning");
        await unlock();
        check((await accounts.list()).length === 0, "Failed provisioning published an Account");

        const first = await signIn();
        const account = await accounts.createWithProvider("login", {...first, metadata:{issuer:"forged"}, realm:"https://other.invalid/"});
        const info = await account.getInfo();
        check(info.subject === "test-user" && info.issuer === "https://localhost:7443" && info.label === "Test User" &&
            info.claims.every(claim => claim.type === "name") && info.name.startsWith("login-"),
            "The worker did not derive Account metadata from MeEndpoint");
        const connection = await account.connections.getInfo("login-bearer");
        check(connection.authType === "httpBearer" && connection.accountId === info.id && connection.realm === options.resource &&
            !Object.hasOwn(connection, "authInfo"), "The Connection was improperly scoped or exposed its credentials");
        const fetchIdentity = async () => {
            const response = await authFetch.fetch(me, {connection:info.name + ":login-bearer"});
            check(response.ok, "Auth Fetch could not access MeEndpoint");
            return response.json();
        };
        check((await fetchIdentity()).subject === "test-user", "Auth Fetch used the wrong Account");
        await failed(authFetch.fetch(location.origin + "/", {connection:info.name + ":login-bearer"}));

        // The real server renews the expired access token through the persisted refresh configuration.
        await new Promise(resolve => setTimeout(resolve, Math.max(0, Date.parse(first.tokens.access.expiresAt) - Date.now() + 30)));
        check((await fetchIdentity()).subject === "test-user", "Renewal did not resume authenticated access");
        const renewed = await account.connections.getInfo("login-bearer");
        check(renewed.id === connection.id && renewed.revision === connection.revision + 1, "Renewal did not replace credentials");

        const wrong = await signIn("other-user");
        await failed(accounts.manage(info.id, wrong));
        const reauth = await signIn();
        await failed(accounts.manage(info.id, {...reauth, expected:expected(info, connection)}));
        check((await account.connections.getInfo("login-bearer")).revision === renewed.revision, "Wrong-account or stale sign-in replaced credentials");
        const input = {...reauth, expected:expected(info, renewed)};
        const competing = await Promise.allSettled([accounts.manage(info.id, input), accounts.manage(info.id, input)]);
        check(competing.filter(result => result.status === "fulfilled" && result.value === true).length === 1 &&
            competing.filter(result => result.status === "rejected").length === 1, "Concurrent sign-ins overwrote the same Connection snapshot");
        const replaced = await account.connections.getInfo("login-bearer");
        check(replaced.id === renewed.id && replaced.revision === renewed.revision + 1 && (await fetchIdentity()).subject === "test-user",
            "Reauthentication did not replace the committed credentials");

        const exposure = JSON.stringify([await accounts.list(), activity, history.state, location.href, connection]);
        check(!credentials.some(value => exposure.includes(value)), "Credentials escaped the trusted workflow");
        check(await failed(accounts.remove(info.id)) === "account-has-resources", "Removal ignored the owned Connection");

        // Reset destroys the Connection while retaining Account metadata. Reauthentication must not recreate it.
        await vault.reset({confirm:true});
        await vault.initialize({password:passwordVault});
        await failed(accounts.manage(info.id, await signIn()));
        check(!(await account.connections.getInfo("login-bearer")), "Reauthentication recreated a missing Connection");
        await accounts.remove(info.id, {cascade:true});
        check((await accounts.list()).length === 0, "Removal left the Account visible");
    } finally { accounts.dispose(); }
}

for (const environment of ["Development", "Production"]) {
    test("Login Account lifecycle with real endpoints and worker in " + environment, {...chromiumOnly, timeout:90_000}, async t => {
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

        // Load modules through the application's Service Worker in both directory and package mode.
        const packed = environment === "Production";
        const repository = packed ? join(workspace, "repository") : resources;
        if (packed) execFileSync("dotnet", [assembly, "pack", resources, repository], {encoding:"utf8", windowsHide:true});
        const config = JSON.parse((await readFile(new URL("config/server.auth.jsonc", repo), "utf8")).replace(/^\s*\/\/[^\r\n]*/gm, ""));
        config.server = {environment};
        config.auth.login.tokenIssuer.options.accessTokenLifetime = "00:00:05";
        config.auth.login.tokenIssuer.options.refresh.lifetime = "00:01:00";
        config.middlewares = [
            {path:"/repository", handler:"DProjects.XShell.Middlewares." + (packed ? "StaticFilesMiddleware" : "DevRepositoryMiddleware"),
                options:{directory:repository}},
            {path:"/", handler:"DProjects.XShell.Middlewares.AppMiddleware",
                options:{root:"module:x-demo:0.9.0", repositories:["/repository/index.json"]}}
        ];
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
        const env = {...process.env, ASPNETCORE_URLS:"https://127.0.0.1:0", DOTNET_ENVIRONMENT:environment,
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
            await page.send("Page.navigate", {url:origin + "/"});
            let paths;
            for (let attempt = 0; attempt < 400; attempt++) {
                paths = await page.evaluate(`(async () => {
                    if (!navigator.serviceWorker.controller || !document.querySelector("x-page[layout=main]")) return;
                    const catalog = await (await fetch("/repository/index.json")).json();
                    return Object.fromEntries(["xshell", "x-accounts", "x-accounts-login"].map(id =>
                        [id, "/_assets/" + id + "/" + catalog.modules[id].versions["0.9.0"].baseUrl.split("/").at(-2) + "/"]));
                })()`);
                if (paths) break;
                await delay(50);
            }
            assert.ok(paths, "The application did not start");
            for (const path of Object.values(paths)) assert.match(path, packed ? /\.[a-f0-9]{64}\/$/ : /\.dev\/$/);
            const argument = {framework:paths.xshell, login:paths["x-accounts-login"], accountsPath:paths["x-accounts"], password};
            const outcome = await page.evaluate(`(${exercise})(${JSON.stringify(argument)}).then(() => "passed", error => error.stack)`);
            assert.equal(outcome, "passed");
        }, ["--ignore-certificate-errors-spki-list=" + pin]);
    });
}
