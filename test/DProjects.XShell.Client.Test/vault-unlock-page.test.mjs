import assert from "node:assert/strict";
import test from "node:test";

import VaultUnlockPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-unlock.js";

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return {promise, resolve, reject};
}

function createPage({status = "locked", sessionMinutes = 60, context} = {}) {
    // Create lightweight service and Page doubles while retaining observable lifecycle calls.
    const state = structuredClone(VaultUnlockPage.state);
    const calls = {get:0, initialize:[], addPasskey:[], unlock:[], unlockWithPasskey:[], postRender:[], close:[], lock:0};
    const vault = {
        status,
        sessionMinutes,
        async ready() { return this.status; },
        passkeys: {
            async list() {
                return vault.status === "uninitialized" ? [] : [{id:"passkey", label:"Laptop", description:"", createdAt:"2026-01-01T00:00:00.000Z"}];
            },
            async add(options) { calls.addPasskey.push(options); }
        },
        secrets: {
            async get() { calls.get++; throw new Error("authentication Page must not read secrets"); }
        },
        async initialize(options) { calls.initialize.push(options); this.status = "unlocked"; },
        async unlock(options) { calls.unlock.push(options); this.status = "unlocked"; },
        async unlockWithPasskey(options) { calls.unlockWithPasskey.push(options); this.status = "unlocked"; },
        async lock() { calls.lock++; this.status = "locked"; }
    };
    const listeners = new Map();
    const controller = VaultUnlockPage.controller({
        state,
        vault,
        postRender(name) { calls.postRender.push(name); },
        page:{context, async close(result) { calls.close.push(result); }},
        bus:{},
        events:{on(target, event, method) { listeners.set(event, method); }}
    });
    const changeSettings = minutes => {
        vault.sessionMinutes = minutes;
        controller.syncSessionDescription();
    };
    return {state, vault, calls, controller, changeSettings,
        invalidateGeneration() { listeners.get("vault:generation-invalidated")(); }};
}

test.skip("Obsolete authentication Pages discard input and cannot initialize or unlock a new Vault", async () => {
    const delayed = new AbortController();
    delayed.abort();
    const old = createPage({status:"uninitialized", context:{vaultGeneration:delayed.signal}});
    await old.controller.load();
    assert.equal(old.state.obsolete, true);
    await old.controller.cancel();
    assert.deepEqual(old.calls.close, [null]);

    const {state, vault, calls, controller, invalidateGeneration} = await loadInitializationPage();
    const initializing = Promise.withResolvers();
    const entered = Promise.withResolvers();
    vault.initialize = () => { entered.resolve(); return initializing.promise; };
    const pending = controller.initialize();
    await entered.promise;
    invalidateGeneration();
    vault.status = "unlocked";
    initializing.resolve();
    await pending;
    await controller.authenticate();
    await controller.enrollPasskey();
    assert.equal(state.obsolete, true);
    assert.equal(state.password, "");
    assert.deepEqual(state.credentials, []);
    assert.deepEqual([calls.unlock, calls.addPasskey, calls.close], [[], [], []]);
});

async function withWebAuthn(callback, {create = true, get = true} = {}) {
    // Install only the browser capabilities relevant to Page feature detection.
    const originalSecureContext = Object.getOwnPropertyDescriptor(globalThis, "isSecureContext");
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const credentials = {};
    if (create) credentials.create = async () => {};
    if (get) credentials.get = async () => {};
    Object.defineProperty(globalThis, "isSecureContext", {configurable:true, value:true});
    Object.defineProperty(globalThis, "navigator", {configurable:true, value:{credentials}});
    try { await callback(); }
    finally {
        if (originalSecureContext) Object.defineProperty(globalThis, "isSecureContext", originalSecureContext);
        else delete globalThis.isSecureContext;
        if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
        else delete globalThis.navigator;
    }
}

async function loadInitializationPage(options = {}) {
    const page = createPage({status:"uninitialized", ...options});
    await page.controller.load();
    page.state.password = "synthetic master passphrase";
    page.state.confirmPassword = "synthetic master passphrase";
    return page;
}

test("Vault authentication Page validates initialization input and displays the worker duration", async () => {
    const page = createPage({status:"uninitialized", sessionMinutes:480});
    const ready = Promise.withResolvers();
    page.vault.ready = () => ready.promise;
    const loading = page.controller.load();
    assert.equal(page.state.sessionDescription, "");
    ready.resolve("uninitialized");
    await loading;
    assert.equal(page.state.sessionDescription, "Vault will automatically lock after 8 hours.");
    page.changeSettings(15);
    assert.equal(page.state.sessionDescription, "Vault will automatically lock after 15 minutes.");
    page.changeSettings(10_080);
    assert.equal(page.state.sessionDescription, "Vault will automatically lock after 7 days.");
    page.changeSettings(1);
    assert.equal(page.state.sessionDescription, "Vault will automatically lock after 1 minute.");
    page.changeSettings(61);
    assert.equal(page.state.sessionDescription, "Vault will automatically lock after 61 minutes.");
    page.changeSettings(0);
    assert.equal(page.state.sessionDescription, "Automatic locking is disabled.");

    await page.controller.initialize();
    assert.equal(page.state.error, "Enter a master password.");
    page.state.password = page.state.confirmPassword = "🔑".repeat(11);
    await page.controller.initialize();
    assert.match(page.state.error, /at least 12 characters/u);

    page.state.password = "a sufficiently long passphrase";
    page.state.confirmPassword = "another long synthetic passphrase";
    await page.controller.initialize();
    assert.equal(page.state.error, "Passwords do not match.");
    assert.deepEqual(page.calls.initialize, []);
});

test("Vault creation accepts 12 Unicode code points and keeps the submitted passphrase exact", async () => {
    const {controller, state, calls} = await loadInitializationPage();
    const password = " " + "🔑".repeat(9) + "e\u0301";
    state.password = state.confirmPassword = password;
    await controller.initialize();
    assert.equal(state.sessionDescription, "Vault will automatically lock after 1 hour.");
    assert.deepEqual(calls.initialize, [{password}]);
    assert.equal(state.password, "");
    assert.equal(state.confirmPassword, "");
});

test("Vault authentication Page initializes memory-only without a second password derivation", async () => {
    await withWebAuthn(async () => {
        const page = await loadInitializationPage();
        page.state.createPasskey = false;
        await page.controller.initialize();

        assert.deepEqual(page.calls.initialize, [{password:"synthetic master passphrase"}]);
        assert.deepEqual(page.calls.unlock, []);
        assert.deepEqual(page.calls.addPasskey, []);
        assert.equal(page.vault.status, "unlocked");
        assert.deepEqual(page.calls.close, [{unlocked:true}]);
        assert.equal(page.state.password, "");
        assert.equal(page.state.confirmPassword, "");
        assert.equal(page.calls.get, 0);
    });
});

test.skip("Vault authentication Page does not close early on its own initialization status event", async () => {
    const page = await loadInitializationPage({sessionMinutes:60});
    page.state.createPasskey = false;
    page.vault.initialize = async options => {
        page.calls.initialize.push(options);
        page.vault.status = "unlocked";
    };
    await page.controller.initialize();

    assert.deepEqual(page.calls.initialize, [{password:"synthetic master passphrase"}]);
    assert.deepEqual(page.calls.unlock, []);
    assert.equal(page.state.status, "unlocked");
    assert.deepEqual(page.calls.close, [{unlocked:true}], "the initialization status event must not close the dialog early");
});

test.skip("Vault authentication Page keeps a vault retryable if the initialization session is invalidated", async () => {
    const page = await loadInitializationPage();
    page.state.createPasskey = false;
    page.vault.initialize = async () => { page.vault.status = "locked"; };
    await page.controller.initialize();

    assert.equal(page.state.status, "locked");
    assert.match(page.state.error, /vault was locked during initialization/u);
    assert.deepEqual(page.calls.close, []);
    assert.deepEqual(page.calls.unlock, []);
});

test("Vault authentication Page prevents duplicate initialization", async () => {
    const gate = deferred();
    const page = await loadInitializationPage();
    page.state.createPasskey = false;
    page.vault.initialize = async options => {
        page.calls.initialize.push(options);
        await gate.promise;
        page.vault.status = "unlocked";
    };
    const first = page.controller.initialize();
    await Promise.resolve();
    await page.controller.initialize();
    assert.equal(page.calls.initialize.length, 1);
    gate.resolve();
    await first;
    assert.deepEqual(page.calls.close, [{unlocked:true}]);
});

test("Vault authentication Page automatically enrolls the selected default passkey", async () => {
    await withWebAuthn(async () => {
        const enrollment = deferred();
        const page = await loadInitializationPage();
        page.vault.passkeys.add = async options => {
            page.calls.addPasskey.push(options);
            await enrollment.promise;
        };
        const initializing = page.controller.initialize();
        await new Promise(resolve => setImmediate(resolve));

        assert.deepEqual(page.calls.addPasskey, [{
            id:"this-device",
            label:"This device",
            description:"Use this device to unlock vault",
            password:"synthetic master passphrase"
        }]);
        assert.equal(page.state.setupPasskey, true);
        assert.equal(page.state.busy, true);
        assert.equal(page.state.password, "", "the enrollment password must not remain in reactive Page state");
        assert.deepEqual(page.calls.close, [], "the dialog must remain open until registration completes");

        enrollment.resolve();
        await initializing;
        assert.equal(page.state.setupPasskey, false);
        assert.deepEqual(page.calls.close, [{unlocked:true}], "successful enrollment closes the dialog exactly once");
    });
});

test("Vault authentication Page skips enrollment when deselected or unsupported", async () => {
    await withWebAuthn(async () => {
        const deselected = await loadInitializationPage();
        deselected.state.createPasskey = false;
        await deselected.controller.initialize();
        assert.deepEqual(deselected.calls.addPasskey, []);
        assert.deepEqual(deselected.calls.close, [{unlocked:true}]);
    });

    await withWebAuthn(async () => {
        const unsupported = await loadInitializationPage();
        await unsupported.controller.initialize();
        assert.equal(unsupported.state.passkeyEnrollmentSupported, false);
        assert.deepEqual(unsupported.calls.addPasskey, []);
        assert.deepEqual(unsupported.calls.close, [{unlocked:true}]);
    }, {create:false});
});

test("Vault authentication Page preserves initialization after enrollment failure and supports retry", async () => {
    await withWebAuthn(async () => {
        const page = await loadInitializationPage();
        let attempts = 0;
        page.vault.passkeys.add = async options => {
            page.calls.addPasskey.push(options);
            if (++attempts === 1) throw new Error("Passkey registration was cancelled.");
        };
        await page.controller.initialize();

        assert.equal(page.vault.status, "unlocked");
        assert.equal(page.state.setupPasskey, true);
        assert.equal(page.state.error, "Passkey registration was cancelled.");
        assert.deepEqual(page.calls.close, []);

        await page.controller.enrollPasskey();
        assert.deepEqual(page.calls.addPasskey[1], {
            id:"this-device", label:"This device", description:"Use this device to unlock vault", password:"synthetic master passphrase"
        });
        assert.deepEqual(page.calls.close, [{unlocked:true}]);
    });
});

test("Vault authentication Page permits skipping after cancelled automatic enrollment", async () => {
    await withWebAuthn(async () => {
        const page = await loadInitializationPage();
        page.vault.passkeys.add = async options => {
            page.calls.addPasskey.push(options);
            throw new Error("No eligible authenticator.");
        };
        await page.controller.initialize();
        await page.controller.skipPasskey();
        await page.controller.enrollPasskey();

        assert.equal(page.calls.addPasskey.length, 1);
        assert.equal(page.vault.status, "unlocked");
        assert.deepEqual(page.calls.close, [{unlocked:true}]);
    });
});

test.skip("Vault authentication Page does not complete enrollment after an external lock", async () => {
    await withWebAuthn(async () => {
        const pending = deferred();
        const page = await loadInitializationPage();
        page.vault.passkeys.add = async options => {
            page.calls.addPasskey.push(options);
            await pending.promise;
        };
        const initializing = page.controller.initialize();
        await new Promise(resolve => setImmediate(resolve));
        page.vault.status = "locked";
        await page.controller.onStatusChanged();
        pending.resolve();
        await initializing;

        assert.deepEqual(page.calls.close, []);
        assert.equal(page.state.setupPasskey, false);
        assert.equal(page.state.status, "locked");
        assert.match(page.state.error, /locked before passkey setup completed/u);
    });
});

test.skip("Vault authentication Page discards a late enrollment result after a new unlocked session", async () => {
    await withWebAuthn(async () => {
        const page = await loadInitializationPage();
        const oldSession = new AbortController();
        page.vault.sessionSignal = oldSession.signal;
        const entered = Promise.withResolvers(), proceed = Promise.withResolvers();
        page.vault.passkeys.add = options => {
            page.calls.addPasskey.push(options);
            entered.resolve();
            return proceed.promise;
        };
        const opening = page.controller.initialize();
        await entered.promise;
        oldSession.abort();
        page.vault.sessionSignal = new AbortController().signal;
        proceed.resolve();
        await opening;
        assert.equal(page.state.setupPasskey, false);
        assert.deepEqual(page.calls.close, []);
        await page.controller.enrollPasskey();
        assert.equal(page.calls.addPasskey.length, 1);
    });
});

test.skip("Vault authentication Page clears sensitive enrollment state on unload", async () => {
    await withWebAuthn(async () => {
        const pending = deferred();
        const page = await loadInitializationPage();
        page.vault.passkeys.add = async options => {
            page.calls.addPasskey.push(options);
            await pending.promise;
        };
        const initializing = page.controller.initialize();
        await new Promise(resolve => setImmediate(resolve));
        page.controller.unload();
        pending.resolve();
        await initializing;
        await page.controller.enrollPasskey();

        assert.equal(page.state.setupPasskey, false);
        assert.equal(page.state.password, "");
        assert.equal(page.state.confirmPassword, "");
        assert.deepEqual(page.state.credentials, []);
        assert.deepEqual(page.calls.close, []);
    });
});

test("Vault authentication Page preserves password and passkey unlock flows", async () => {
    const password = createPage({sessionMinutes:480});
    let attempts = 0;
    password.vault.unlock = async options => {
        password.calls.unlock.push(options);
        if (++attempts === 1) throw new Error("Invalid master password.");
        password.vault.status = "unlocked";
    };
    await password.controller.load();
    password.state.password = "wrong";
    await password.controller.authenticate();
    assert.equal(password.state.error, "Invalid master password.");
    assert.deepEqual(password.calls.close, []);
    password.state.password = "synthetic master passphrase";
    await password.controller.authenticate();
    assert.deepEqual(password.calls.unlock, [
        {password:"wrong"},
        {password:"synthetic master passphrase"}
    ]);
    assert.deepEqual(password.calls.close, [{unlocked:true}]);

    await withWebAuthn(async () => {
        const passkey = createPage({sessionMinutes:15});
        passkey.vault.passkeys.list = async () => [
            {id:"passkey", label:"", description:""},
            {id:"matching", label:"matching", description:""},
            {id:"laptop", label:"My laptop", description:"Work computer"}
        ];
        await passkey.controller.load();
        assert.deepEqual(passkey.state.credentials.map(item => item.label), ["passkey", "matching", "My laptop", "Master password"]);
        assert.deepEqual(passkey.calls.postRender, []);
        passkey.state.credential = "passkey:passkey";
        await passkey.controller.authenticate();
        assert.deepEqual(passkey.calls.unlockWithPasskey, [{id:"passkey"}]);
        assert.deepEqual(passkey.calls.close, [{unlocked:true}]);
        assert.equal(passkey.calls.get, 0);
    });
});

test("Vault authentication Page cancellation clears credentials without locking", async () => {
    const page = createPage();
    await page.controller.load();
    page.state.password = "sensitive";
    await page.controller.cancel();
    assert.deepEqual(page.calls.close, [null]);
    assert.equal(page.calls.lock, 0);
    assert.equal(page.state.password, "");
});
