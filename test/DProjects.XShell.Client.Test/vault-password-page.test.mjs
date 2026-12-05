import assert from "node:assert/strict";
import test from "node:test";

import PasswordPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-password.js";

const currentPassword = "synthetic current passphrase";
const newPassword = " " + "🔑".repeat(10) + " ";

function createPage(status = "unlocked", mounted = true) {
    // Keep field values separate from the Page's reactive state.
    const state = {...PasswordPage.state};
    const refs = Object.fromEntries(["currentPassword", "newPassword", "confirmPassword"].map(name => [name, {value:""}]));
    const calls = {change:[], close:[]};
    const pending = Promise.withResolvers();
    const vault = {
        status, async ready() { return this.status; },
        changePassword(options) { calls.change.push(options); return pending.promise; }
    };
    let statusListener;
    const controller = PasswordPage.controller({
        state, vault, bus:{}, page:{
            host:mounted ? {} : null,
            get refs() { if (!this.host) throw new Error("Page is not mounted."); return refs; },
            async close(...args) { calls.close.push({args, status:vault.status}); }
        },
        events:{on(target, event, listener) { assert.equal(event, "vault:status-changed"); statusListener = listener; }}
    });
    return {
        state, refs, calls, pending, controller,
        fill(current = currentPassword, next = newPassword, confirm = next) {
            [refs.currentPassword.value, refs.newPassword.value, refs.confirmPassword.value] = [current, next, confirm];
        },
        status(next) {
            vault.status = next;
            statusListener({detail:{status:next}});
        },
        assertCleared() {
            assert.deepEqual(Object.values(refs).map(field => field.value), ["", "", ""]);
            assert.deepEqual(Object.keys(state), ["ready", "busy", "error", "passwordPolicy"]);
        }
    };
}

test("password editor requires exact confirmation and twelve Unicode code points and closes after an acknowledged lock", async () => {
    const page = createPage();
    const {state, calls, pending, controller} = page;
    await controller.load();
    assert.equal(state.ready, true);
    assert.match(PasswordPage.template, /x-text="state.passwordPolicy"/u);
    assert.match(state.passwordPolicy, /at least 12 Unicode code points/u);
    assert.match(PasswordPage.template, /Vault will lock in all tabs/u);
    assert.equal(PasswordPage.template.match(/type="password"/gu).length, 3);

    await controller.save();
    assert.match(state.error, /Enter the current master password/u);
    page.fill(currentPassword, "🔑".repeat(11));
    await controller.save();
    assert.match(state.error, /at least 12 Unicode code points/u);
    page.fill(currentPassword, newPassword, newPassword.trim());
    await controller.save();
    assert.match(state.error, /do not match/u);
    assert.deepEqual(calls.change, []);

    page.fill();
    const saving = controller.save();
    await controller.save();
    assert.equal(state.busy, true);
    assert.deepEqual(calls.change, [{currentPassword, newPassword}]);
    page.assertCleared();
    page.status("locked");
    assert.equal(state.ready, false);
    assert.equal(state.error, "");
    assert.deepEqual(calls.close, []);
    pending.resolve();
    await saving;
    assert.deepEqual(calls.close, [{args:[], status:"locked"}]);
    page.assertCleared();
});

for (const outcome of ["external lock", "same-status replacement", "lock then replacement", "cancel", "unload"]) {
    test(`password editor clears credentials and ignores obsolete completion after ${outcome}`, async () => {
        const page = createPage();
        const {controller, pending, calls, state} = page;
        await controller.load();
        page.fill();
        const saving = controller.save();
        page.fill(); // Model late input or autofill while the submitted operation is in flight.
        if (outcome === "cancel") await controller.cancel();
        else if (outcome === "unload") controller.unload();
        else if (outcome === "same-status replacement") page.status("unlocked");
        else {
            page.status("locked");
            if (outcome === "lock then replacement") page.status("unlocked");
        }
        page.assertCleared();
        if (outcome === "external lock") pending.reject(new Error("synthetic private detail"));
        else pending.resolve();
        await saving;
        assert.equal(calls.close.length, outcome === "cancel" ? 1 : 0);
        assert.doesNotMatch(state.error, /synthetic private detail/u);
        if (outcome === "external lock") assert.match(state.error, /locked before the change was confirmed/u);
        if (outcome.includes("replacement")) assert.match(state.error, /session changed/u);
    });
}

test("password editor guards locked entry and clears fields on idle lock, cancellation, and failure", async () => {
    for (const status of ["locked", "uninitialized"]) {
        const page = createPage(status, false);
        await page.controller.load();
        assert.equal(page.state.ready, false);
        await page.controller.save();
        assert.deepEqual(page.calls.change, []);
        page.controller.unload();
    }

    const locked = createPage();
    await locked.controller.load();
    locked.fill();
    locked.status("locked");
    locked.assertCleared();
    assert.match(locked.state.error, /locked/u);

    const canceled = createPage();
    await canceled.controller.load();
    canceled.fill();
    await canceled.controller.cancel();
    canceled.assertCleared();

    const detached = createPage();
    await detached.controller.load();
    detached.fill();
    detached.controller.unmount();
    detached.assertCleared();

    const failed = createPage();
    await failed.controller.load();
    failed.fill();
    const saving = failed.controller.save();
    failed.pending.reject(new Error("Invalid master password or damaged Vault."));
    await saving;
    assert.equal(failed.state.busy, false);
    assert.equal(failed.state.ready, true);
    assert.match(failed.state.error, /current password could not be verified/u);
    failed.assertCleared();
});
