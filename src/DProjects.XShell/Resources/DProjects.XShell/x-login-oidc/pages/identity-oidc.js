export default {
    contract:{description:"Sign in to an OpenID Connect Identity Provider."},
    meta:{title:"OpenID Connect"},
    state:{authority:"", label:"", provider:"", ready:false, busy:false, error:"", cancelled:false},
    template:`
        <x-notice x-if="state.error" type="error" label="OpenID Connect" x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.cancelled" label="Sign-in cancelled" message="You can try again or close this page."></x-notice>
        <x-datafields>
            <x-datafield label="Authority" type="text" readonly x-prop:value="state.authority"></x-datafield>
            <x-datafield x-if="state.provider" label="Identity Provider" type="text" readonly x-prop:value="state.provider"></x-datafield>
            <x-datafield x-if="state.provider" label="Identity" type="text" readonly x-prop:value="state.label"></x-datafield>
        </x-datafields>
        <x-form>
            <x-button slot="footer" x-if="state.provider" label="Identity details" command="details" x-attr:disabled="state.busy"></x-button>
            <x-button slot="footer" class="cancel" label="Close" command="cancel"></x-button>
            <x-button slot="footer" x-attr:label="state.provider ? 'Reauthenticate' : 'Sign in'" command="signIn" x-attr:disabled="!state.ready || state.busy"></x-button>
        </x-form>
    `,
    controller({state, context = {}, page, navigation}) {
        const lifetime = new AbortController();
        const {info, authority, prepare, signal} = context;
        let run;
        return {
            async load() {
                // This Page can only start a workflow with a live provider context.
                if (!prepare || signal?.aborted) {
                    state.error = "Open this page from Preferences → Identities.";
                    return;
                }
                Object.assign(state, {authority, provider:info?.provider ?? "", label:info?.label || info?.name || ""});
                signal.addEventListener("abort", () => void page.close(), {signal:lifetime.signal, once:true});
                try {
                    run = await prepare();
                    if (!lifetime.signal.aborted) state.ready = true;
                } catch {
                    if (!lifetime.signal.aborted) state.error = "The OpenID Connect client could not be loaded.";
                }
            },
            async signIn() {
                // Start in the user gesture so the browser can open the authority window.
                if (!state.ready || state.busy || lifetime.signal.aborted || signal.aborted) return;
                Object.assign(state, {busy:true, error:"", cancelled:false});
                const active = AbortSignal.any([signal, lifetime.signal]);
                try {
                    const result = await run(active);
                    if (active.aborted) return;
                    if (result !== undefined) await page.close(result);
                    else state.cancelled = true;
                } catch (error) {
                    if (!active.aborted) state.error = error.message || "The Identity workflow failed.";
                } finally {
                    if (!active.aborted) state.busy = false;
                }
            },
            details() {
                // Reuse the read-only Identity detail and resource inventories.
                if (!info || state.busy) return;
                return navigation.navigate({href:"page:x:/pages/preferences/identities-detail.js", page, open:"stack",
                    nav:{title:"Inspect Identity"}, params:{"identity-id":info.id}});
            },
            cancel() {
                lifetime.abort();
                return page.close();
            },
            unload() {
                lifetime.abort();
            }
        };
    }
};
