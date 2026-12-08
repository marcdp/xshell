import assert from "node:assert/strict";
import test from "node:test";

import PasswordPage from "../../src/DProjects.XShell/Resources/DProjects.XShell/x/pages/preferences/vault-password.js";
import {chromiumOnly, runInChromium} from "./helpers/chromium.mjs";

const currentPassword = "synthetic current passphrase";
const newPassword = " " + "🔑".repeat(10) + " ";

function createPage(status = "unlocked", mounted = true, context) {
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
        state, vault, bus:{}, page:{context,
            host:mounted ? new EventTarget() : null,
            get refs() { if (!this.host) throw new Error("Page is not mounted."); return refs; },
            async close(...args) { calls.close.push({args, status:vault.status}); }
        },
        events:{on(target, event, listener) { if (event === "vault:status-changed") statusListener = listener; }}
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

test("password editor rejects a session that expired before navigation or before save", async () => {
    const old = AbortSignal.abort();
    const stale = createPage("unlocked", true, {vaultSession:old});
    await stale.controller.load();
    assert.equal(stale.state.ready, false);

    const session = new AbortController();
    const page = createPage("unlocked", true, {vaultSession:session.signal});
    await page.controller.load();
    page.fill();
    session.abort();
    await page.controller.save();
    assert.deepEqual(page.calls.change, []);
    assert.equal(page.state.ready, false);
    page.assertCleared();
});

test("password editor requires exact confirmation and twelve Unicode code points and closes after an acknowledged lock", async () => {
    const page = createPage();
    const {state, calls, pending, controller} = page;
    await controller.load();
    assert.equal(state.ready, true);
    assert.match(PasswordPage.template, /x-text="state.passwordPolicy"/u);
    assert.match(state.passwordPolicy, /at least 12 Unicode code points/u);
    assert.match(PasswordPage.template, /Vault will lock in all tabs/u);
    assert.equal(PasswordPage.template.match(/type="password"/gu).length, 3);
    assert.equal(PasswordPage.template.match(/command="cancel" x-attr:disabled="state.busy"/gu).length, 2);
    assert.match(PasswordPage.template, /x-if="state.busy" type="working"/u);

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
    await controller.cancel();
    assert.equal(state.busy, true);
    assert.deepEqual(calls.change, [{currentPassword, newPassword}]);
    assert.deepEqual(calls.close, []);
    page.assertCleared();
    page.status("locked");
    assert.equal(state.ready, false);
    assert.equal(state.busy, true);
    assert.equal(state.error, "");
    assert.deepEqual(calls.close, []);
    pending.resolve();
    await saving;
    assert.deepEqual(calls.close, [{args:[], status:"locked"}]);
    page.assertCleared();
});

for (const outcome of ["external lock", "same-status replacement", "lock then replacement", "unmount", "unload"]) {
    test(`password editor clears credentials and ignores obsolete completion after ${outcome}`, async () => {
        const page = createPage();
        const {controller, pending, calls, state} = page;
        await controller.load();
        page.fill();
        const saving = controller.save();
        page.fill(); // Model late input or autofill while the submitted operation is in flight.
        if (outcome === "unmount" || outcome === "unload") controller[outcome]();
        else if (outcome === "same-status replacement") page.status("unlocked");
        else {
            page.status("locked");
            if (outcome === "lock then replacement") page.status("unlocked");
        }
        page.assertCleared();
        const errorBeforeCompletion = state.error;
        if (outcome === "external lock") pending.reject(new Error("synthetic private detail"));
        else pending.resolve();
        await saving;
        assert.deepEqual(calls.close, []);
        assert.doesNotMatch(state.error, /synthetic private detail/u);
        if (outcome === "external lock") assert.match(state.error, /locked before the change was confirmed/u);
        else assert.equal(state.error, errorBeforeCompletion);
        if (outcome.includes("replacement")) {
            assert.match(state.error, /session changed/u);
            assert.equal(state.busy, false);
        }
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
    assert.equal(canceled.state.busy, false);
    await canceled.controller.cancel();
    assert.deepEqual(canceled.calls.close, [{args:[], status:"unlocked"}]);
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
    await failed.controller.cancel();
    assert.deepEqual(failed.calls.close, [{args:[], status:"unlocked"}]);
});

test("Chromium routes stack close and Escape around the password editor only when idle", chromiumOnly, () => runInChromium(async () => {
    const [{createXPageClass}, {default: StackLayout}, {default: PasswordPage}] = await Promise.all([
        import("/resources/xshell/x-page.js"), import("/resources/x/layouts/x-layout-stack.js"),
        import("/resources/x/pages/preferences/vault-password.js")
    ]);
    // Use the real host listener and stack commands across a native shadow boundary.
    customElements.define("x-page", createXPageClass({}));
    const host = document.createElement("x-page");
    const layout = document.createElement("div");
    host.shadowRoot.append(layout);
    document.body.append(host);
    const stack = StackLayout.controller({host:layout, state:{expanded:true}});
    const state = {...PasswordPage.state};
    const refs = {
        currentPassword:{value:"current synthetic password"}, newPassword:{value:"new synthetic password"},
        confirmPassword:{value:"new synthetic password"}
    };
    const pending = Promise.withResolvers();
    const vault = {status:"unlocked", async ready() {}, changePassword:() => pending.promise};
    const page = {host, refs, close:() => host.close()};
    const editor = PasswordPage.controller({state, page, vault, events:{on() {}}});
    let closed = 0;
    host.addEventListener("close", () => closed++);
    const closeFromEscape = () => stack.onKeydown({event:new KeyboardEvent("keydown", {key:"Escape"})});
    await editor.load();
    editor.mount();
    stack.queryClose();
    closeFromEscape();
    if (closed !== 2) throw new Error("Idle stack dismissal did not reach the Page host.");

    const saving = editor.save();
    stack.queryClose();
    closeFromEscape();
    if (!state.busy || closed !== 2) throw new Error("Stack closed the editor during submission.");
    vault.status = "locked";
    editor.onStatusChanged();
    stack.queryClose();
    if (!state.busy || closed !== 2) throw new Error("Stack closed the editor before acknowledgement.");
    pending.resolve();
    await saving;
    if (closed !== 3 || state.busy) throw new Error("The acknowledgement failed to close the editor.");
    editor.unload();
}, [""]));
