import {InMemoryWebStorage, Log, UserManager, WebStorageStateStore} from "../vendor/oidc-client-ts/oidc-client-ts.js";

// Remove the response from the visible URL and relay it only through the library's opener callback.
const url = location.href;
history.replaceState(null, "", location.pathname);
if (window.opener && window.parent === window) {
    Log.setLevel(Log.NONE);
    const storage = () => new WebStorageStateStore({store:new InMemoryWebStorage()});
    const manager = new UserManager({automaticSilentRenew:false, monitorSession:false, stateStore:storage(), userStore:storage()});
    try { await manager.signinPopupCallback(url); }
    catch { /* The opener owns workflow status and never receives raw library errors. */ }
}
