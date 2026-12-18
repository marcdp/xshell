import LoginClient from "../utils/login-client.js";

const errorMessages = {
    network: "Could not reach the sign-in service.",
    timeout: "The sign-in service took too long to respond.",
    http: "The sign-in service rejected the request.",
    "unsupported-challenge": "The sign-in service requested an unsupported form.",
    "invalid-response": "The sign-in service returned an invalid response.",
    "response-too-large": "The sign-in service returned too much data.",
    "request-too-large": "The sign-in input is too large."
};

export default {
    contract: {description: "Sign in through LoginEndpoint and provision credentials through the configured Account Provider."},
    meta: {title: "Sign in"},
    template: `
        <p x-if="state.label" x-text="state.label"></p>
        <p x-if="state.providerLabel" x-text="state.providerLabel"></p>
        <x-notice x-if="state.message" type="error" x-prop:message="state.message"></x-notice>

        <x-form x-if="state.phase == 'discovering' || state.phase == 'exchanging'" loading loading-label="Signing in"
            x-attr:loading-message="state.phase == 'discovering' ? 'Finding sign-in providers…' : 'Contacting the sign-in service…'"></x-form>
        <x-notice x-if="state.phase == 'preparing'" type="working" label="Preparing sign-in"></x-notice>
        <x-notice x-if="state.phase == 'completing'" type="working" label="Finishing sign-in"></x-notice>

        <x-form x-if="state.phase == 'select'">
            <x-datafield type="select" label="Sign-in provider" placeholder="Choose a provider" x-prop:domain="state.providers" x-model="state.selected"></x-datafield>
            <div x-for="provider in state.providers" x-key="value">
                <p x-if="provider.value == state.selected" x-text="provider.description"></p>
            </div>
            <x-button slot="footer" class="cancel" label="Cancel" x-on:click="cancel"></x-button>
            <x-button slot="footer" label="Sign in" x-attr:disabled="!state.selected" x-on:click="start"></x-button>
        </x-form>

        <x-form x-for="challenge in state.challenges" x-key="revision" ref="challengeForm" x-on:command="submitCommand">
            <x-schema ref="editor" x-attr:data-revision="challenge.revision" x-prop:schema="challenge.schema" x-model="challenge.data"
                x-on:readychange="editorReadyChanged" x-on:keydown="editorKeyDown" x-on:keypress.stop="editorKeyDown"></x-schema>
            <x-button slot="footer" x-if="state.providers.length > 1 && state.phase == 'challenge'" label="Change provider" x-on:click="chooseProvider"></x-button>
            <x-button slot="footer" class="cancel" label="Cancel" x-on:click="cancel"></x-button>
            <x-button slot="footer" label="Continue" command="continue" x-attr:disabled="!state.editorReady"></x-button>
        </x-form>

        <x-form x-if="state.phase != 'closed' && state.phase != 'select' && state.challenges.length == 0">
            <x-button slot="footer" x-if="state.providers.length > 1 && (state.phase == 'failure' || state.phase == 'error')"
                label="Change provider" x-on:click="chooseProvider"></x-button>
            <x-button slot="footer" class="cancel" label="Cancel" x-on:click="cancel"></x-button>
            <x-button slot="footer" x-if="state.phase == 'discovery-error'" label="Retry discovery" x-on:click="discover"></x-button>
            <x-button slot="footer" x-if="state.phase == 'failure' || state.phase == 'error'" label="Start over" x-on:click="start"></x-button>
        </x-form>
    `,
    state: {
        phase: "initial",
        label: "",
        providers: [],
        selected: "",
        providerLabel: "",
        challenges: [],
        editorReady: false,
        message: ""
    },
    controller({state, context, page, config, accounts}) {
        const lifetime = new AbortController();
        const {providerId, accountId, signal:caller} = context ?? {};
        let expected;
        let client, host, attempt;
        let revision = 0;

        return {
            load({query:{provider}}) {
                // Match the admitted workflow before reading the registration's public configuration.
                try {
                    const registrations = config.xshell.services?.accounts?.options?.providers;
                    if (!provider || provider !== providerId || !(caller instanceof AbortSignal) ||
                        !registrations || !Object.hasOwn(registrations, provider) ||
                        !accounts.listProviders().some(item => item.id === provider && item.page)) throw new Error();
                    const {label, options:{endpoint}} = registrations[provider];
                    client = new LoginClient({endpoint});
                    state.label = label;
                } catch {
                    this.unavailable();
                }
            },
            mount() {
                // Observe dialog closure before dispatching any network work.
                if (lifetime.signal.aborted) return;
                host = page.host;
                if (!this.isCurrent()) return this.unavailable();
                host.addEventListener("close", event => {
                    if (event.target === host) this.dispose();
                }, {signal:lifetime.signal});
                if (caller?.aborted || accounts.generationSignal.aborted) return this.cancel();
                if (client) void this.prepare();
            },
            async prepare() {
                // Pin the Profile and the Vault context used to inspect any existing Account.
                const vault = accounts.vault;
                const signal = lifetime.signal;
                const active = AbortSignal.any([caller, accounts.generationSignal, vault.generationSignal]);
                if (active.aborted) return this.cancel();
                active.addEventListener("abort", () => void this.cancel(), {once:true, signal});
                state.phase = "preparing";
                try {
                    await vault.ready();
                    if (!this.isCurrent()) return;
                    const session = vault.status === "unlocked" ? vault.sessionSignal : undefined;
                    session?.addEventListener("abort", () => void this.cancel(), {once:true, signal});
                    if (accountId !== undefined) {
                        const account = await accounts.get(accountId);
                        const info = await account?.getInfo();
                        if (!this.isCurrent()) return;
                        if (info?.provider !== providerId) throw new Error();
                        const connection = await account.connections.getInfo("login-bearer", {signal, interactive:!session});
                        if (!this.isCurrent()) return;
                        if (!connection) throw new Error();
                        expected = {accountRevision:info.revision, connectionId:connection.id, connectionRevision:connection.revision};
                        // If inspection unlocked the Vault, keep that new session for the sign-in.
                        if (!session) vault.sessionSignal.addEventListener("abort", () => void this.cancel(), {once:true, signal});
                    }
                    state.phase = "initial";
                    void this.discover();
                } catch {
                    if (this.isCurrent()) this.fail("unavailable", "Could not open the Account for sign-in.");
                }
            },
            unmount() {
                // Stop work on history navigation and other Page replacements.
                this.dispose();
            },
            unload() {
                // Release workflow state even if the Page is disposed before mounting.
                this.dispose();
            },
            isCurrent() {
                // Closing or replacing the host invalidates its active Page before removal finishes.
                return !lifetime.signal.aborted && host?.layout === "dialog" && host.isConnected &&
                    page.host === host && host.canSynchronizePageSrc(page);
            },
            unavailable() {
                // Keep direct or mismatched navigation free of authentication work.
                Object.assign(state, {phase:"unavailable", label:"", message:"Open sign-in from Preferences → Accounts."});
            },
            async discover() {
                // Allow a discovery retry only after an explicit error or an empty catalog.
                if (!client || !this.isCurrent() || !["initial", "discovery-error"].includes(state.phase)) return;
                Object.assign(state, {phase:"discovering", message:"", selected:"", providers:[]});
                try {
                    const providers = await client.listProviders({signal:lifetime.signal});
                    if (!this.isCurrent()) return;
                    if (!providers.length) {
                        Object.assign(state, {phase:"discovery-error", message:"No sign-in providers are available."});
                        return;
                    }
                    state.providers = providers.map(({id, label, description}) => ({value:id, label, description}));
                    state.selected = providers.length === 1 ? providers[0].id : "";
                    state.phase = "select";
                } catch (error) {
                    if (this.isCurrent()) Object.assign(state, {phase:"discovery-error", message:this.failureMessage(error)});
                }
            },
            chooseProvider() {
                // Drop the continuation before returning to the existing catalog.
                if (!this.isCurrent() || !["challenge", "failure", "error"].includes(state.phase)) return;
                this.retireAttempt();
                Object.assign(state, {phase:"select", selected:"", providerLabel:"", message:""});
            },
            start() {
                // An explicit action starts a new exchange with an empty envelope.
                if (!this.isCurrent() || !["select", "failure", "error"].includes(state.phase)) return;
                const provider = state.providers.find(item => item.value === state.selected);
                if (!provider) return;
                this.retireAttempt();
                attempt = {providerId:provider.value, transaction:undefined, cancellation:new AbortController()};
                state.providerLabel = provider.label;
                return this.exchange(attempt, {});
            },
            editorReadyChanged({event}) {
                // Accept transitions only from the editor attached to the current challenge.
                const editor = event.currentTarget;
                if (state.phase === "challenge" && this.isCurrent() && this.ownsEditor(editor)) state.editorReady = editor.ready === true;
            },
            ownsEditor(editor) {
                // The authored revision and schema identity identify the active editor.
                const challenge = state.challenges[0];
                return Boolean(challenge && editor && editor === page.refs.editor &&
                    editor.dataset.revision === String(challenge.revision) && editor.schema === challenge.schema);
            },
            editorKeyDown({event}) {
                // Use the same submission path for Enter, committing the native input through its normal change binding.
                if (event.type !== "keydown" || event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
                const input = event.composedPath()[0];
                if (input?.localName !== "input" || input.disabled) return;
                event.preventDefault();
                event.stopPropagation();
                if (event.repeat || !this.canSubmit(event.currentTarget)) return;
                input.dispatchEvent(new Event("change", {bubbles:true}));
                return this.submit();
            },
            canSubmit(editor) {
                // Recheck readiness and ownership at dispatch time, independently of button state.
                if (!this.isCurrent() || !attempt || state.phase !== "challenge" || !state.editorReady || !this.ownsEditor(editor)) return false;
                return editor.ready === true && editor.value === state.challenges[0].data;
            },
            submitCommand({event}) {
                // Route the footer command through Page validation before the form can present raw errors.
                if (event.detail?.command === "continue" && this.isCurrent() && event.currentTarget === page.refs.challengeForm) return this.submit();
            },
            submit() {
                // Validate through x-form and x-schema, then replace raw diagnostics with a local message.
                if (!this.isCurrent()) return;
                const editor = page.refs.editor;
                if (!this.canSubmit(editor)) return;
                const form = page.refs.challengeForm;
                if (!form) return;
                let data;
                try {
                    if (form.validate().length === 0) data = JSON.parse(JSON.stringify(state.challenges[0].data));
                } catch {
                    // Report exceptional validation the same way as other invalid input.
                } finally {
                    form.errors = [];
                    form.validated = false;
                }
                if (!data) {
                    state.message = "Check the sign-in fields and try again.";
                    return;
                }
                if (!this.canSubmit(editor)) return;
                const {transaction} = attempt;
                return this.exchange(attempt, {...(transaction !== undefined && {transaction}), data});
            },
            async exchange(current, request) {
                // Enter the busy state and remove editable input before awaiting the response.
                Object.assign(state, {phase:"exchanging", message:""});
                this.clearChallenge();
                const active = AbortSignal.any([lifetime.signal, current.cancellation.signal]);
                let response;
                try {
                    const pending = client.exchange(current.providerId, request, {signal:active});
                    request = undefined;
                    response = await pending;
                } catch (error) {
                    if (attempt === current && !active.aborted && this.isCurrent()) this.fail("error", this.failureMessage(error));
                    return;
                }
                if (attempt !== current || active.aborted || !this.isCurrent()) return;
                if (response.status === "success") return this.complete(response.tokens);
                if (response.status === "failure") return this.fail("failure", "Sign-in failed. You can start over.");
                if (response.challenge.type !== "form") return this.fail("error", "This sign-in method requested an unsupported interaction.");

                // Even identical schemas start with a new editor, a fresh model, and the latest continuation.
                current.transaction = response.transaction;
                state.editorReady = false;
                state.challenges = [{revision:++revision, schema:response.challenge.schema, data:{}}];
                state.phase = "challenge";
            },
            async complete(tokens) {
                // Hand off only the issued credentials and the observed revision preconditions to Accounts.
                this.retireAttempt();
                if (!this.isCurrent()) {
                    this.dispose();
                    return;
                }
                if (!tokens?.access) return this.fail("error", "Sign-in did not issue an access credential.");
                state.phase = "completing";

                // The workflow runs under the Page lifetime after the interactive exchange has ended.
                const signal = lifetime.signal;
                const cancelled = Promise.withResolvers();
                const stopWaiting = () => cancelled.resolve();
                signal.addEventListener("abort", stopWaiting, {once:true});
                try {
                    const pending = accountId === undefined
                        ? accounts.createWithProvider(providerId, {tokens}, {signal})
                        : accounts.manage(accountId, {tokens, expected}, {provider:providerId, signal});
                    tokens = undefined;
                    const completed = await Promise.race([pending, cancelled.promise]);
                    if (!this.isCurrent()) return;
                    if (!completed) throw new Error();
                } catch (error) {
                    if (this.isCurrent()) this.fail("completion-error", error?.code === "accounts-mutation-indeterminate"
                        ? "Sign-in may have completed. Check the Account in Preferences before trying again."
                        : "Could not save this sign-in. Check the Account in Preferences before trying again.");
                    return;
                } finally {
                    tokens = undefined;
                    signal.removeEventListener("abort", stopWaiting);
                }
                this.dispose();
                await page.close(true);
            },
            fail(phase, message) {
                // A failed attempt can only be restarted with a new initial exchange.
                this.retireAttempt();
                Object.assign(state, {phase, message});
            },
            failureMessage(error) {
                // Keep exception text and server responses out of the Page.
                if (error?.code === "http" && error.status === 429) return "The sign-in service is temporarily limiting requests.";
                return Object.hasOwn(errorMessages, error?.code) ? errorMessages[error.code] : "Could not complete the sign-in request.";
            },
            clearChallenge() {
                // Drop the Page's reference to editable input and revoke readiness immediately.
                state.editorReady = false;
                state.challenges = [];
            },
            retireAttempt() {
                // Revoke ownership before cancelling the operation and dropping its continuation.
                const previous = attempt;
                attempt = undefined;
                this.clearChallenge();
                if (previous) previous.transaction = undefined;
                previous?.cancellation.abort();
            },
            dispose() {
                // Clear confidential state and reject late results on every close path.
                if (lifetime.signal.aborted) return;
                lifetime.abort();
                this.retireAttempt();
                client = host = expected = undefined;
            },
            cancel() {
                // Close without a result while the workflow still owns the dialog.
                const current = this.isCurrent();
                this.dispose();
                if (!current) return;
                state.phase = "closed";
                return page.close();
            }
        };
    }
};
