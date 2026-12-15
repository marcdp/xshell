import assert from "node:assert/strict";
import test from "node:test";
import Login from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-login/services/login.js";
import LoginClient from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-login/utils/login-client.js";
import contract from "../../src/DProjects.XShell/Resources/DProjects.XShell/x-login/contracts/login.json" with {type:"json"};
import invoke from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/invoke.js";
import JsonValidator from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/services/json-validator.js";
import ContractSchema from "../../src/DProjects.XShell/Resources/DProjects.XShell/xshell/schemas/contract.schema.json" with {type:"json"};

const endpoint = "https://login.example.test/account";
const access = {value:"sample opaque access", expiresAt:"2026-12-15T12:15:00.1234567Z"};
const refresh = {value:"sample opaque refresh", expiresAt:"2026-12-22T12:00:00Z"};
const result = {providerId:"Local.Password", response:{status:"success", tokens:{access, refresh}}};
const credentialFree = {providerId:"Local.Other", response:{status:"success", data:{account:"sample account"}}};

function fixture() {
    // Let each Navigation operation deliver and close independently.
    const calls = [];
    const login = new Login({navigation:{navigate(options) {
        const closed = Promise.withResolvers();
        const delivery = new AbortController();
        calls.push({
            options, closed, delivery,
            deliver(value) { options.context.onAuthenticated(value, {signal:delivery.signal}); },
            finish(value) {
                delivery.abort();
                closed.resolve(value);
            }
        });
        return closed.promise;
    }}});
    return {login, calls};
}

test("the public contract uses the existing vocabulary and is unavailable to the generic Invoke Page", async () => {
    const validation = new JsonValidator().validate(contract, ContractSchema);
    assert.equal(validation.valid, true, JSON.stringify(validation.errors));
    assert.deepEqual(Object.keys(contract.methods), ["authenticate"]);
    assert.deepEqual(contract.methods.authenticate.parameters[0].schema.required, ["endpoint"]);

    // The real Invoke Page can read URL-authored arguments and would retain a service result in Tasks.
    const {login, calls} = fixture();
    const state = {...structuredClone(invoke.state), type:"service", id:"login", method:"authenticate", args:{options:{endpoint}}};
    const controller = invoke.controller({
        state,
        services:{getServiceInfo:() => ({contractId:"login"}), resolve:() => login},
        contracts:{getContractById:() => contract},
        tasks:{run() { assert.fail("Invoke must not start a task for Login"); }}
    });
    await controller.load();
    assert.equal(state.ready, false);
    assert.match(state.errors[0].message, /unsupported schema keyword 'propertyNames'/u);
    await controller.submit();
    assert.deepEqual(calls, []);
});

test("Login forwards the trusted context and preserves every supported success until acknowledgment", async t => {
    for (const response of [{status:"success", tokens:{access}}, result.response, {status:"success"}, credentialFree.response]) {
        await t.test(JSON.stringify(Object.keys(response)) + (response.tokens?.refresh ? " with refresh" : ""), async () => {
            const {login, calls} = fixture();
            const caller = new AbortController();
            const expected = {providerId:"Local.Password", response};
            let returned = false;
            const pending = login.authenticate({endpoint, label:"<plain label>", signal:caller.signal}).then(value => {
                returned = true;
                return value;
            });
            const [call] = calls;
            const {context, ...navigation} = call.options;
            assert.deepEqual(navigation, {href:"page:x-login:/pages/login.js", open:"stack", waitForClose:true});
            assert.deepEqual({...context, onAuthenticated:typeof context.onAuthenticated},
                {endpoint, label:"<plain label>", signal:caller.signal, onAuthenticated:"function"});
            call.deliver(expected);
            await Promise.resolve();
            assert.equal(returned, false);
            call.finish(true);
            assert.strictEqual(await pending, expected);
            assert.equal(call.delivery.signal.aborted, true);
            assert.equal(caller.signal.aborted, false);
            assert.deepEqual(Reflect.ownKeys(login), []);
        });
    }
});

test("invalid arguments reject before navigation and use LoginClient endpoint validation", async () => {
    const {login, calls} = fixture();
    const invalid = [undefined, null, [], "options", {}, {endpoint:4}, {endpoint, label:1}, {endpoint, signal:{}}, {endpoint, providerId:"Local"}];
    for (const value of ["http://login.example.test", endpoint + "?private=data", endpoint + "/%2E%2E", "https://user:secret@login.example.test"]) {
        assert.throws(() => new LoginClient({endpoint:value}), {code:"invalid-endpoint"});
        invalid.push({endpoint:value});
    }
    for (const options of invalid) {
        await assert.rejects(login.authenticate(options), {name:"TypeError", message:"Invalid login authentication options."});
    }
    assert.deepEqual(calls, []);
});

test("caller cancellation waits for Navigation to retire its Page and discards results", async t => {
    const {login, calls} = fixture();
    const alreadyAborted = AbortSignal.abort();
    assert.equal(await login.authenticate({endpoint, signal:alreadyAborted}), undefined);
    assert.deepEqual(calls, []);

    for (const captureFirst of [false, true]) {
        await t.test(captureFirst ? "after capture" : "before capture", async () => {
            const caller = new AbortController();
            const reason = {cancelled:true};
            let finished = false;
            const pending = login.authenticate({endpoint, signal:caller.signal}).then(value => { finished = true; return value; });
            const call = calls.at(-1);
            if (captureFirst) call.deliver(result);
            caller.abort(reason);
            call.deliver(credentialFree);
            await Promise.resolve();
            assert.equal(finished, false);
            assert.strictEqual(caller.signal.reason, reason);
            call.finish(captureFirst ? true : undefined);
            assert.equal(await pending, undefined);
            call.deliver(result);
        });
    }
});

test("missing and unexpected acknowledgments discard invocation-local state", async () => {
    const {login, calls} = fixture();

    // Page closure without delivery and retirement after delivery both resolve without a result.
    for (const capture of [false, true]) {
        const pending = login.authenticate({endpoint});
        const call = calls.at(-1);
        if (capture) call.deliver(result);
        call.finish(undefined);
        assert.equal(await pending, undefined);
        call.deliver(credentialFree);
    }

    // An aborted delivery cannot support a success acknowledgment.
    const pending = login.authenticate({endpoint});
    const call = calls.at(-1);
    call.delivery.abort(new Error(access.value));
    assert.throws(() => call.deliver(result));
    call.finish(true);
    await assert.rejects(pending, {message:"The sign-in workflow could not be completed."});
});

test("Navigation errors are sanitized before Page creation and after confidential delivery", async () => {
    const privateError = new Error(access.value);
    const sanitized = error => error.message === "The sign-in workflow could not be completed." && error.cause === undefined;
    for (const navigate of [() => { throw privateError; }, async () => { throw privateError; }]) {
        await assert.rejects(new Login({navigation:{navigate}}).authenticate({endpoint}), sanitized);
    }
    const {login, calls} = fixture();
    const pending = login.authenticate({endpoint});
    const [call] = calls;
    call.deliver(result);
    call.closed.reject(privateError);
    await assert.rejects(pending, sanitized);
    call.deliver(credentialFree);
});

test("overlapping invocations isolate cancellation and accept only their first delivery", async () => {
    const {login, calls} = fixture();
    const caller = new AbortController();
    const first = login.authenticate({endpoint, label:"First", signal:caller.signal});
    const second = login.authenticate({endpoint, label:"Second"});
    assert.notEqual(calls[0].options.context.onAuthenticated, calls[1].options.context.onAuthenticated);
    calls[0].deliver(result);
    calls[1].deliver(credentialFree);
    calls[1].deliver(result);
    caller.abort();
    calls[1].finish(true);
    calls[0].finish(true);
    assert.strictEqual(await second, credentialFree);
    assert.equal(await first, undefined);
    calls[0].deliver(credentialFree);
    calls[1].deliver(result);

    const next = login.authenticate({endpoint});
    calls[2].finish(true);
    await assert.rejects(next, {message:"The sign-in workflow could not be completed."});
});
