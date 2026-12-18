import {discover, oidcOptions, optionsSchema} from "../utils/oidc.js";

export default {
    contract:{description:"Sign in to a configured OpenID Connect Account Provider."},
    meta:{title:"OpenID Connect"},
    state:{authority:"", label:"", provider:"", ready:false, busy:false, error:"", cancelled:false},
    template:`
        <x-notice x-if="state.error" type="error" label="OpenID Connect" x-prop:message="state.error"></x-notice>
        <x-notice x-if="state.cancelled" label="Sign-in cancelled" message="You can try again or close this page."></x-notice>
        <x-datafields>
            <x-datafield label="Authority" type="text" readonly x-prop:value="state.authority"></x-datafield>
            <x-datafield x-if="state.provider" label="Account Provider" type="text" readonly x-prop:value="state.provider"></x-datafield>
            <x-datafield x-if="state.label" label="Account" type="text" readonly x-prop:value="state.label"></x-datafield>
        </x-datafields>
        <x-form>
            <x-button slot="footer" x-if="state.label" label="Account details" x-on:click="details" x-attr:disabled="state.busy"></x-button>
            <x-button slot="footer" class="cancel" label="Close" x-on:click="cancel"></x-button>
            <x-button slot="footer" x-attr:label="state.label ? 'Reauthenticate' : 'Sign in'" x-on:click="signIn" x-attr:disabled="!state.ready || state.busy"></x-button>
        </x-form>
    `,
    controller({state, context, page, dialog, config, accounts, jsonValidator}) {
        const lifetime = new AbortController();
        const {providerId, accountId, signal:caller} = context ?? {};
        let settings, client, info, host, submitting = false;
        return {
            load({query:{provider}}) {
                // Start only from the registered Accounts dialog context.
                try {
                    const registrations = config.xshell.services?.accounts?.options?.providers;
                    if (!provider || provider !== providerId || !(caller instanceof AbortSignal) ||
                        !registrations || !Object.hasOwn(registrations, provider) ||
                        !accounts.listProviders().some(item => item.id === provider && item.page)) throw new Error();
                    const {label, options} = registrations[provider];
                    const {baseUrl, environment} = config.app;
                    if (!jsonValidator.validate(options, optionsSchema).valid) throw new Error();
                    settings = oidcOptions(options, {baseUrl, development:environment?.toLowerCase() === "development"});
                    Object.assign(state, {authority:settings.authority, provider:label});
                } catch {
                    state.error = "Open sign-in from Preferences → Accounts with a valid OpenID Connect registration.";
                }
            },
            async mount() {
                // Retire the workflow when its dialog, Profile or Vault context changes.
                host = page.host;
                if (!settings || !this.isCurrent()) return;
                const signal = lifetime.signal;
                const vault = accounts.vault;
                const generation = AbortSignal.any([caller, accounts.generationSignal]);
                if (generation.aborted) return this.cancel();
                generation.addEventListener("abort", () => void this.cancel(), {once:true, signal});
                host.addEventListener("close", event => {
                    if (event.target === host) lifetime.abort();
                }, {signal});
                try {
                    await vault.ready();
                    if (!this.isCurrent()) return;
                    const retire = () => {
                        // Once submitted, the worker owns Vault admission and the Page needs its mutation outcome.
                        if (submitting) state.ready = false;
                        else void this.cancel();
                    };
                    vault.generationSignal.addEventListener("abort", retire, {once:true, signal});
                    if (vault.status === "unlocked") {
                        const session = vault.sessionSignal;
                        if (session.aborted) return this.cancel();
                        session.addEventListener("abort", retire, {once:true, signal});
                    }
                    if (accountId !== undefined) {
                        info = await accounts.getInfo(accountId);
                        if (!this.isCurrent()) return;
                        if (info?.provider !== providerId) throw new Error();
                        state.label = info.label || info.name;
                    }
                    client = await import("../vendor/oidc-client-ts/oidc-client-ts.js");
                    if (this.isCurrent()) state.ready = true;
                } catch {
                    if (this.isCurrent()) state.error = "Could not prepare OpenID Connect sign-in.";
                }
            },
            isCurrent() {
                // Guard late work during dialog closure or history navigation.
                return !lifetime.signal.aborted && host?.layout === "dialog" && host.isConnected &&
                    page.host === host && host.canSynchronizePageSrc(page);
            },
            async signIn() {
                // Open the popup from the click and submit only the evidence needed by the worker.
                if (!state.ready || state.busy || !this.isCurrent()) return;
                Object.assign(state, {busy:true, error:"", cancelled:false});
                const signal = lifetime.signal;
                let input;
                try {
                    input = await this.authenticate(signal);
                    if (!this.isCurrent()) return;
                    if (!input) {
                        state.cancelled = true;
                        return;
                    }
                } catch (error) {
                    if (this.isCurrent()) state.error = error.message;
                    return;
                } finally {
                    if (!input && this.isCurrent()) state.busy = false;
                }

                // Wait for worker verification and publication before closing with a Boolean result.
                submitting = true;
                try {
                    const pending = info
                        ? accounts.manage(accountId, {...input, expectedRevision:info.revision}, {provider:providerId, signal})
                        : accounts.createWithProvider(providerId, input, {signal});
                    input = undefined;
                    const completed = await pending;
                    if (!this.isCurrent()) return;
                    if (!completed) throw new Error();
                    await page.close(true);
                } catch (error) {
                    if (!this.isCurrent()) return;
                    if (error?.code === "accounts-mutation-indeterminate") {
                        state.ready = false;
                        state.error = "Sign-in may have completed. Check the Account in Preferences before trying again.";
                    } else {
                        state.error = "Could not verify or save this sign-in. Check the Account and provider configuration before trying again.";
                    }
                } finally {
                    submitting = false;
                    input = undefined;
                    if (this.isCurrent()) state.busy = false;
                }
            },
            async authenticate(signal) {
                // Reserve an isolated popup before the first await and bound the whole interactive attempt.
                const target = "xshell-oidc-" + crypto.randomUUID();
                const popup = window.open("about:blank", target, "popup,width=600,height=640");
                if (!popup) throw new Error("Allow popups for this application and try again.");
                const active = AbortSignal.any([signal, AbortSignal.timeout(300_000)]);
                const closePopup = () => popup.close();
                active.addEventListener("abort", closePopup, {once:true});
                const {Log, UserManager, WebStorageStateStore, InMemoryWebStorage} = client;
                Log.setLevel(Log.NONE);
                const transaction = new InMemoryWebStorage(), session = new InMemoryWebStorage();
                const stopped = Promise.withResolvers();
                const abort = () => stopped.reject(active.reason);
                try {
                    const metadata = await discover(settings, active);
                    if (popup.closed) return;
                    active.throwIfAborted();
                    const {authority, clientId, scope, redirectUri, provisioningResource} = settings;
                    const manager = new UserManager({
                        authority, metadata, client_id:clientId, scope, redirect_uri:redirectUri, popup_redirect_uri:redirectUri,
                        response_type:"code", response_mode:"fragment", loadUserInfo:false,
                        stateStore:new WebStorageStateStore({store:transaction}), userStore:new WebStorageStateStore({store:session}),
                        automaticSilentRenew:false, monitorSession:false, requestTimeoutInSeconds:15, fetchRequestCredentials:"omit"
                    });

                    // Bind the popup exchange to the library's PKCE and state and to this attempt's nonce.
                    const nonce = crypto.randomUUID(), resource = !info && provisioningResource;
                    active.addEventListener("abort", abort, {once:true});
                    const work = manager.signinPopup({
                        popupWindowTarget:target, popupSignal:active, popupAbortOnClose:true, nonce,
                        ...(info && {prompt:"login"}), ...(resource && {resource, extraTokenParams:{resource}})
                    }).finally(() => manager.removeUser());
                    const user = await Promise.race([work, stopped.promise]);
                    active.throwIfAborted();
                    return {idToken:user.id_token, nonce, ...(resource && {accessToken:user.access_token, tokenType:user.token_type,
                        expiresAt:user.expires_at})};
                } catch (error) {
                    signal.throwIfAborted();
                    if (error?.error === "access_denied" || error?.message === "Popup closed by user") return;
                    if (active.aborted) throw new Error("OpenID Connect sign-in timed out.");
                    throw new Error("OpenID Connect sign-in could not be verified. Check the provider configuration and try again.");
                } finally {
                    // Retire popup and transient stores on every outcome.
                    active.removeEventListener("abort", closePopup);
                    active.removeEventListener("abort", abort);
                    transaction.clear();
                    session.clear();
                    closePopup();
                }
            },
            details() {
                // Reuse the read-only Account detail and its resource inventories.
                if (!info || state.busy || !this.isCurrent()) return;
                return dialog.open({href:"page:x-accounts:/pages/preferences/accounts-detail.js", params:{"account-id":info.id}});
            },
            cancel() {
                // Abort pending operations before closing without a success result.
                const current = this.isCurrent();
                lifetime.abort();
                if (current) return page.close();
            },
            unmount() {
                // History navigation and Page replacement also retire the attempt.
                lifetime.abort();
            },
            unload() {
                // Dispose even if the Page never mounted.
                lifetime.abort();
            }
        };
    }
};
