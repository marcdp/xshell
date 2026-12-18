import assert from "node:assert/strict";
import {setImmediate as tick, setTimeout as delay} from "node:timers/promises";
import test from "node:test";
import definition from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-accounts-login-native/pages/login.js";
import {passwordSchema, verificationSchema} from "./fixtures/login-challenge-schemas.mjs";

const endpoint = "https://login.example.test/account";
const providerId = "local-login";
const config = {xshell:{services:{accounts:{options:{providers:{
    [providerId]:{label:"Configured Login", options:{endpoint}},
    alternate:{label:"Alternate Login", options:{endpoint:"https://other.example.test/sign-in"}},
    invalid:{label:"Invalid Login", options:{endpoint:"http://login.example.test/account"}}
}}}}}};
const providers = [{id:"Local", label:"Sign in", description:"Example provider"}];
const json = value => new Response(JSON.stringify(value), {headers:{"Content-Type":"application/json"}});
const challenge = (schema, transaction) => ({status:"challenge", challenge:{type:"form", schema}, ...(transaction === undefined ? {} : {transaction})});
const token = {value:"fixture opaque credential", expiresAt:"2026-12-15T12:15:00Z"};

function workflow(t, replies, options = {}, query = {provider:providerId}, layout = "dialog") {
    // Install controlled Fetch and model the Page host's dialog and editor interfaces.
    const calls = [], delivered = [], results = [];
    t.mock.method(globalThis, "fetch", async (url, request) => {
        calls.push({url:url.href, path:url.pathname, signal:request.signal, body:request.body && JSON.parse(request.body)});
        assert.ok(replies.length, "Unexpected login request");
        const next = replies.shift();
        const reply = typeof next === "function" ? await next(request) : await next;
        return reply instanceof Response ? reply : json(reply);
    });
    const state = structuredClone(definition.state);
    const host = Object.assign(new EventTarget(), {layout, isConnected:true, canSynchronizePageSrc:() => true});
    const form = {errors:[], validated:false, validate() { return this.errors; }};
    const page = {host, refs:{challengeForm:form}, close(value) {
        results.push(value);
        host.dispatchEvent(new Event("close"));
    }};
    const {provision, vault, account, generationSignal = new AbortController().signal, ...context} = options;
    const accounts = {
        generationSignal,
        vault:vault ?? {status:"unlocked", ready:async () => {}, generationSignal:new AbortController().signal, sessionSignal:new AbortController().signal},
        listProviders:() => Object.keys(config.xshell.services.accounts.options.providers).map(id => ({id, page:"page:x-accounts-login-native:/pages/login.js"})),
        async get() { return account; },
        async createWithProvider(id, input, options) {
            assert.equal(id, context.providerId ?? providerId);
            delivered.push(input);
            return provision ? provision(input, options) : true;
        },
        async manage(id, input, options) {
            assert.equal(id, context.accountId);
            assert.equal(options.provider, context.providerId ?? providerId);
            delivered.push(input);
            return provision ? provision(input, options) : true;
        }
    };
    const controller = definition.controller({state, page, config, accounts, context:{
        providerId, signal:new AbortController().signal, ...context
    }});
    controller.load({query});
    controller.mount();
    return {state, form, page, controller, calls, delivered, results, editor(values, {ready = true} = {}) {
        const current = state.challenges[0];
        const editor = page.refs.editor = {dataset:{revision:String(current.revision)}, schema:current.schema, value:current.data, ready};
        Object.assign(editor.value, values);
        controller.editorReadyChanged({event:{currentTarget:editor}});
        return editor;
    }};
}

test("resolves only the configured endpoint and label for the initiating client provider", async t => {
    await t.test("ignores query endpoint", async sub => {
        const {state, calls} = workflow(sub, [providers], {}, {provider:providerId, endpoint:"https://other.example.test"});
        await tick();
        assert.equal(state.label, "Configured Login");
        assert.equal(state.selected, "Local");
        assert.equal(calls[0].url, endpoint + "/providers");
    });
    await t.test("uses a second registration when it owns the workflow", async sub => {
        const {state, calls} = workflow(sub, [providers], {providerId:"alternate"}, {provider:"alternate", endpoint});
        await tick();
        assert.equal(state.label, "Alternate Login");
        assert.equal(state.selected, "Local");
        assert.equal(calls[0].url, "https://other.example.test/sign-in/providers");
    });
    for (const [label, context, query, layout] of [
        ["direct navigation", {signal:undefined}, {provider:providerId, endpoint}],
        ["missing provider", {}, {endpoint}],
        ["malformed provider", {}, {provider:"local-login\n"}],
        ["unknown provider", {providerId:"missing"}, {provider:"missing"}],
        ["invalid configured endpoint", {providerId:"invalid"}, {provider:"invalid", endpoint}],
        ["different configured provider", {}, {provider:"alternate"}],
        ["wrong layout", {}, {provider:providerId}, "stack"]
    ]) await t.test(label, async sub => {
        const {state, calls} = workflow(sub, [], context, query, layout);
        await tick();
        assert.equal(state.phase, "unavailable");
        assert.match(state.message, /Preferences → Accounts/u);
        assert.deepEqual(calls, []);
    });
});

test("handles empty discovery, HTTP failure and explicit retry, then awaits a provider selection", async t => {
    const multiple = [...providers, {...providers[0], id:"local"}];
    const {state, controller, calls} = workflow(t, [[], new Response(null, {status:500}), multiple, {status:"failure"}]);
    await tick();
    assert.match(state.message, /No sign-in providers/);
    await controller.discover();
    assert.match(state.message, /rejected the request/);
    await controller.discover();
    assert.deepEqual(state.providers.map(provider => provider.value), ["Local", "local"]);
    assert.equal(state.selected, "");
    assert.equal(calls.length, 3);
    state.selected = "local";
    await controller.start();
    assert.equal(calls.at(-1).path, "/account/providers/local");
    assert.deepEqual(calls.at(-1).body, {});
    assert.equal(state.phase, "failure");
});

test("replaces identical challenges, gates stale editors and forwards the latest continuation exactly", async t => {
    const first = "  fixture continuation  ";
    const second = "";
    const {controller, calls, state, editor, delivered, results, form} = workflow(t, [
        providers, challenge(verificationSchema, first), challenge(verificationSchema, second),
        challenge(verificationSchema), {status:"success", tokens:{access:token}}
    ]);
    await tick();
    assert.equal(state.selected, "Local");
    assert.equal(calls.length, 1);
    await controller.start();
    const old = editor({code:"001234"}, {ready:false});
    await controller.submit();
    assert.equal(calls.length, 2);
    old.ready = true;
    controller.editorReadyChanged({event:{currentTarget:old}});
    form.errors = [{message:"Private input diagnostic"}];
    await controller.submit();
    assert.equal(calls.length, 2);
    assert.match(state.message, /Check the sign-in fields/);
    assert.deepEqual(form.errors, []);
    assert.equal(form.validated, false);
    await controller.submit();
    assert.deepEqual(calls.at(-1).body, {transaction:first, data:{code:"001234"}});
    assert.notEqual(state.challenges[0].data, old.value);
    assert.deepEqual(state.challenges[0].data, {});
    controller.editorReadyChanged({event:{currentTarget:old}});
    assert.equal(state.editorReady, false);

    editor({code:"000042", optional:undefined});
    await controller.submit();
    assert.deepEqual(calls.at(-1).body, {transaction:second, data:{code:"000042"}});
    editor({code:"000043"});
    await controller.submit();
    assert.deepEqual(calls.at(-1).body, {data:{code:"000043"}});
    assert.deepEqual(delivered, [{tokens:{access:token}}]);
    assert.deepEqual(results, [true]);
    assert.deepEqual(state.challenges, []);
    assert.doesNotMatch(JSON.stringify(state), /fixture continuation|fixture opaque credential|000043/);
});

test("a pending exchange guards duplicates and an uncertain dispatch can only restart from empty input", async t => {
    const reply = Promise.withResolvers();
    const {state, controller, calls, editor, delivered, form} = workflow(t, [
        providers, challenge(passwordSchema, "fixture"), reply.promise, {status:"success"}
    ]);
    await tick();
    await controller.start();
    editor({username:"Sample", password:"  Éxample  "});
    const submit = () => controller.submitCommand({event:{currentTarget:form, detail:{command:"continue"}}});
    const pending = submit();
    await submit();
    await controller.start();
    controller.chooseProvider();
    assert.equal(state.phase, "exchanging");
    assert.deepEqual(state.challenges, []);
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[2].body, {transaction:"fixture", data:{username:"Sample", password:"  Éxample  "}});
    reply.resolve(new Response(null, {status:429}));
    await pending;
    assert.match(state.message, /temporarily limiting/);
    assert.deepEqual(state.challenges, []);
    assert.equal(calls.length, 3);
    await controller.start();
    assert.deepEqual(calls[3].body, {});
    assert.deepEqual(delivered, []);
    assert.match(state.message, /did not issue an access credential/);
});

test("unsupported challenges, invalid responses and transport errors stop without replay or remote diagnostics", async t => {
    const {state, controller, calls} = workflow(t, [
        providers, {status:"challenge", transaction:"ignore", challenge:{type:"external", data:"https://example.invalid"}},
        challenge({...passwordSchema, $ref:"/example"}), new Response("private body", {status:404}),
        new Response("private body", {status:500}), {status:"unknown"},
        () => { throw new Error("private diagnostic"); }
    ]);
    await tick();
    for (const message of [/unsupported interaction/, /unsupported form/, /rejected the request/, /rejected the request/, /invalid response/, /Could not reach/]) {
        await controller.start();
        assert.equal(state.phase, "error");
        assert.match(state.message, message);
        assert.deepEqual(state.challenges, []);
        assert.deepEqual(calls.at(-1).body, {});
    }
    assert.equal(calls.length, 7);
    assert.doesNotMatch(JSON.stringify(state), /private|example\.invalid|ignore/);
});

test("caller cancellation aborts pending discovery and late replies cannot reopen the workflow", async t => {
    const caller = new AbortController();
    const reply = Promise.withResolvers();
    const {state, calls, delivered, results} = workflow(t, [reply.promise], {signal:caller.signal});
    await tick();
    caller.abort();
    assert.ok(calls[0].signal.aborted);
    reply.resolve(providers);
    await tick();
    assert.deepEqual(state.providers, []);
    assert.deepEqual(delivered, []);
    assert.deepEqual(results, [undefined]);
});

test("switching providers discards the old continuation and completes an independent exchange", async t => {
    const refresh = {...token, value:"fixture refresh credential"};
    const {state, controller, calls, delivered, editor} = workflow(t, [
        [...providers, {...providers[0], id:"other"}],
        challenge(passwordSchema, "old continuation"), {status:"success", tokens:{access:token, refresh}}
    ]);
    await tick();
    state.selected = "Local";
    await controller.start();
    editor({username:"Sample", password:"sample"});
    controller.chooseProvider();
    assert.deepEqual(state.challenges, []);
    state.selected = "other";
    await controller.start();
    assert.equal(calls.at(-1).path, "/account/providers/other");
    assert.deepEqual(calls.at(-1).body, {});
    assert.deepEqual(delivered, [{tokens:{access:token, refresh}}]);
});

test("a timeout ends the initial exchange and cancellation while editing clears the model", async t => {
    await t.test("timeout", async sub => {
        const timeout = AbortSignal.timeout;
        sub.mock.method(AbortSignal, "timeout", () => timeout(15));
        const {controller, calls, state} = workflow(sub, [
            providers, ({signal}) => new Promise((_resolve, reject) => signal.addEventListener("abort", reject, {once:true}))
        ]);
        await tick();
        await Promise.all([controller.start(), delay(30)]);
        assert.match(state.message, /took too long/);
        assert.equal(calls.length, 2);
    });
    await t.test("editing", async sub => {
        const {controller, state, editor, calls, results} = workflow(sub, [providers, challenge(passwordSchema, "fixture")]);
        await tick();
        await controller.start();
        editor({username:"Sample", password:"sample"});
        controller.cancel();
        assert.deepEqual(state.challenges, []);
        assert.deepEqual(results, [undefined]);
        assert.equal(calls.length, 2);
    });
});

test("closing, unloading and navigation away prevent a late successful handoff", async t => {
    // Each case uses the same delayed issued result and a different Page retirement path.
    for (const path of ["close", "unload", "navigation", "cancel"]) {
        await t.test(path, async sub => {
            const reply = Promise.withResolvers();
            const {controller, calls, page, delivered, results, editor, state} = workflow(sub, [
                providers, challenge(passwordSchema, "fixture"), reply.promise
            ]);
            await tick();
            await controller.start();
            editor({username:"Sample", password:"sample"});
            const pending = controller.submit();
            if (path === "close") page.host.dispatchEvent(new Event("close"));
            if (path === "unload") controller.unload();
            if (path === "navigation") page.host.canSynchronizePageSrc = () => false;
            if (path === "cancel") controller.cancel();
            if (path !== "navigation") assert.ok(calls.at(-1).signal.aborted);
            reply.resolve({status:"success", tokens:{access:token, refresh:token}});
            await pending;
            assert.deepEqual(delivered, []);
            assert.deepEqual(results, path === "cancel" ? [undefined] : []);
            assert.deepEqual(state.challenges, []);
        });
    }
});

test("successful result delivery uses the active Page lifetime and waits for Account provisioning", async t => {
    for (const asynchronous of [false, true]) {
        await t.test(asynchronous ? "asynchronous" : "synchronous", async sub => {
            const entered = Promise.withResolvers(), delivery = Promise.withResolvers();
            const {controller, calls, results, state} = workflow(sub, [providers, {status:"success", tokens:{access:token}}], {
                provision(result, {signal}) {
                    entered.resolve({result, signal});
                    if (asynchronous) return delivery.promise;
                    return true;
                }
            });
            await tick();
            const pending = controller.start();
            const {result, signal} = await entered.promise;
            assert.deepEqual(result, {tokens:{access:token}});
            assert.ok(signal instanceof AbortSignal);
            assert.ok(calls.at(-1).signal.aborted);
            assert.equal(signal.aborted, false);
            assert.equal(state.phase, "completing");
            await controller.start();
            assert.deepEqual(results, []);
            delivery.resolve(true);
            await pending;
            assert.deepEqual(results, [true]);
            assert.ok(signal.aborted);
            assert.equal(calls.length, 2);
        });
    }
});

test("provider failures stay in the dialog and prevent replay", async t => {
    for (const mode of ["rejection", "exception", "declined"]) {
        await t.test(mode, async sub => {
            let deliveries = 0;
            let completionSignal;
            const {controller, results, calls, state} = workflow(sub, [providers, {status:"success", tokens:{access:token}}], {
                provision(result, {signal}) {
                    deliveries++;
                    completionSignal = signal;
                    const error = new Error(result.tokens.access.value);
                    if (mode === "declined") return false;
                    if (mode === "rejection") return Promise.reject(error);
                    throw error;
                }
            });
            await tick();
            await controller.start();
            assert.deepEqual(results, []);
            assert.equal(state.phase, "completion-error");
            await controller.start();
            assert.equal(completionSignal.aborted, false);
            assert.equal(deliveries, 1);
            assert.equal(calls.length, 2);
            assert.doesNotMatch(JSON.stringify(state), /fixture opaque credential/);
        });
    }
});

test("retirement releases the Page's wait even when result delivery ignores cancellation", async t => {
    const retirements = {
        cancel: ({controller}) => controller.cancel(),
        caller: (_, caller) => caller.abort(),
        close: ({page}) => page.host.dispatchEvent(new Event("close")),
        unmount: ({controller}) => controller.unmount(),
        unload: ({controller}) => controller.unload(),
        navigation: ({page, controller}) => { page.host.canSynchronizePageSrc = () => false; controller.unmount(); },
        "caller after navigation": ({page}, caller) => { page.host.canSynchronizePageSrc = () => false; caller.abort(); }
    };
    for (const [mode, retire] of Object.entries(retirements)) {
        await t.test(mode, async sub => {
            const caller = new AbortController();
            const entered = Promise.withResolvers(), delivery = Promise.withResolvers();
            let deliveries = 0;
            const fixture = workflow(sub, [providers, {status:"success", tokens:{access:token}}], {
                signal:caller.signal,
                provision(_, {signal}) {
                    deliveries++;
                    entered.resolve(signal);
                    return delivery.promise;
                }
            });
            await tick();
            let settled = false;
            const pending = fixture.controller.start().then(() => { settled = true; });
            const signal = await entered.promise;
            retire(fixture, caller);
            await tick();
            assert.ok(signal.aborted);
            assert.ok(settled, "The Page is still waiting for the callback");
            const expected = ["cancel", "caller"].includes(mode) ? [undefined] : [];
            assert.deepEqual(fixture.results, expected);
            const retiredState = structuredClone(fixture.state);
            if (mode === "cancel") delivery.reject(new Error("fixture opaque credential"));
            else delivery.resolve(true);
            await pending;
            await tick();
            assert.deepEqual(fixture.results, expected);
            assert.deepEqual(fixture.state, retiredState);
            assert.equal(fixture.calls.length, 2);
            assert.equal(deliveries, 1);
        });
    }
});

test("reauthentication sends only tokens and the observed Account and Connection preconditions", async t => {
    const session = new AbortController();
    const account = {async getInfo() { return {provider:providerId, issuer:"ignored", subject:"ignored", revision:5}; },
        connections:{async getInfo(name) { assert.equal(name, "login-bearer"); return {id:"connection-id", revision:3}; }}};
    const {controller, delivered, results} = workflow(t, [providers, {status:"success", tokens:{access:token}}], {
        account, accountId:"existing-id",
        vault:{status:"unlocked", ready:async () => {}, generationSignal:new AbortController().signal, sessionSignal:session.signal}
    });
    await tick();
    await controller.start();
    assert.deepEqual(delivered, [{tokens:{access:token}, expected:{accountRevision:5, connectionId:"connection-id", connectionRevision:3}}]);
    assert.deepEqual(results, [true]);
});

test("Profile retirement or Vault session loss cancels sign-in and discards late credentials", async t => {
    for (const kind of ["Profile", "Vault session"]) await t.test(kind, async sub => {
        const profile = new AbortController(), session = new AbortController();
        const reply = Promise.withResolvers();
        const {controller, calls, delivered, results} = workflow(sub, [providers, reply.promise], {
            generationSignal:profile.signal,
            vault:{status:"unlocked", ready:async () => {}, generationSignal:new AbortController().signal, sessionSignal:session.signal}
        });
        await tick();
        const pending = controller.start();
        (kind === "Profile" ? profile : session).abort();
        assert.equal(calls.at(-1).signal.aborted, true);
        reply.resolve({status:"success", tokens:{access:token}});
        await pending;
        assert.deepEqual(delivered, []);
        assert.deepEqual(results, [undefined]);
    });
});

test("an indeterminate mutation asks the user to check the Account and cannot be replayed", async t => {
    const {controller, delivered, results, state} = workflow(t, [providers, {status:"success", tokens:{access:token}}], {
        provision() { throw Object.assign(new Error(token.value), {code:"accounts-mutation-indeterminate"}); }
    });
    await tick();
    await controller.start();
    assert.match(state.message, /may have completed.*Check the Account/u);
    assert.doesNotMatch(state.message, /fixture opaque credential/u);
    await controller.start();
    assert.equal(delivered.length, 1);
    assert.deepEqual(results, []);
});
