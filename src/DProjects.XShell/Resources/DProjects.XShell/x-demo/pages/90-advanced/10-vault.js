
const SAMPLE_ID = "x-demo-vault-example";
const SAMPLE_VALUE = {
    demo: "xshell-vault-example",
    message: "Hello from XShell"
};

const isSample = value =>
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    value.demo === SAMPLE_VALUE.demo &&
    value.message === SAMPLE_VALUE.message;

export default {
    meta: {
        title: "Vault",
        description: "Demonstrates interactive access to encrypted Secrets."
    },

    template: `
        <p>The <code>vault</code> service provides encrypted browser-local
        storage. Choose an Identity by name. When Vault is locked or uninitialized,
        <code>identity.secrets.get()</code> opens the authentication Page.</p>

        <h2>Vault status</h2>
        <p>Set the duration for future Vault sessions in Preferences. When automatic locking is enabled, unlocking sets a fixed deadline.</p>
        <x-datafields columns="2">
            <x-datafield label="Status">{{ state.status }}</x-datafield>
            <x-datafield label="Session expires">{{ state.expires }}</x-datafield>
        </x-datafields>
        <p>
            <x-button label="Unlock / Initialize" command="authenticate" x-attr:disabled="state.busy || state.status == 'unlocked'"></x-button>
            <x-button label="Lock vault" command="lock" x-attr:disabled="state.busy || state.status != 'unlocked'"></x-button>
            <x-button label="Open Vault Manager" command="openManager"></x-button>
        </p>

        <x-notice x-if="state.busy" type="working" label="Working"></x-notice>
        <x-notice x-if="state.error" type="error"
            x-attr:message="state.error"></x-notice>
        <x-notice x-if="state.message" type="success"
            x-attr:message="state.message"></x-notice>

        <h2>Secret operations</h2>
        <p>Use your Identity Provider in Preferences to create a Secret named <code>x-demo-vault-example</code>
        with the JSON value shown below, then enter that Identity’s name.</p>
        <x-datafield label="Identity name" type="text" x-model="state.identityName"></x-datafield>

        <p>
            <x-button label="Read example" command="read"
                x-attr:disabled="state.busy"></x-button>
            <x-button label="List example" command="list"
                x-attr:disabled="state.busy"></x-button>
        </p>

        <x-datafields columns="2">
            <x-datafield label="Identifier">x-demo-vault-example</x-datafield>
            <x-datafield label="Exists">{{ state.exists }}</x-datafield>
        </x-datafields>

        <p>Last retrieved value:</p>
        <pre>{{ state.value }}</pre>

        <h2>Automatic authentication</h2>
        <p>The first call to <code>get()</code> prompts for initialization or
        unlocking if necessary. The other operations then use the unlocked vault.</p>

        <x-code language="javascript" x-pre>// Resolve the owner explicitly.
const identity = await identities.getByName("office");
const value = await identity.secrets.get("x-demo-vault-example");
const entries = await identity.secrets.list();

const sampleValue = {demo:"xshell-vault-example", message:"Hello from XShell"};</x-code>

        <h2>Authenticated requests</h2>
        <p>Discover provider schemas even when locked. Add a Connection through an Identity Provider in Identities Preferences, then request a URL in the Connection realm.
        This example is illustrative and does not send a request.</p>
        <p>Use an authenticated read-only endpoint with <strong>Test connection</strong> in Preferences. HTTP Message Signature signs the
        test GET and supports uploads up to 8 MiB. HTTP Digest handles a challenge before sending the authenticated GET and also supports HEAD.</p>
        <x-code language="javascript" x-pre>export default {
    state: {files: []},
    controller({state, authenticatedFetch}) {
        return {
            async load() {
                // Use a configured HTTPS realm you control.
                const response = await authenticatedFetch("https://storage.example/files", {interactive: false});
                if (!response.ok) throw new Error("Request failed: " + response.status);
                state.files = await response.json();
            }
        };
    }
};</x-code>

        <h2>Lifecycle events</h2>
        <p>The <code>vault:status-changed</code> Bus event reports vault
        lifecycle changes and session expiration updates.</p>

        <x-datafields columns="2">
            <x-datafield label="Events received">{{ state.eventCount }}</x-datafield>
            <x-datafield label="Last event">{{ state.lastEvent }}</x-datafield>
        </x-datafields>

        <h2>Security</h2>
        <p>This demo displays the Secret only if it matches the sample value.</p>

        <p>Locking the vault affects every connected tab of this application.
        Vault Manager handles passwords, vault administration, and passkeys. Each passkey has a unique ID and an editable display label.</p>
    `,

    state: {
        identityName: "",
        status: "Loading",
        expires: "None",
        busy: false,
        error: "",
        message: "",
        exists: "Unknown",
        value: "Not read",
        eventCount: 0,
        lastEvent: "None"
    },

    controller({vault, identities, dialog, bus, events, navigation, page, state}) {
        let alive = true;

        const sync = () => {
            if (!alive) return;
            state.status = vault.status;
            state.expires = vault.sessionExpiresAt ?? (vault.status === "unlocked" ? "Automatic locking disabled" : "None");

            if (vault.status !== "unlocked") {
                state.exists = "Unknown";
                state.value = "Not available while locked";
            }
        };

        const run = async (action, successMessage) => {
            if (!alive || state.busy) return;

            state.busy = true;
            state.error = "";
            state.message = "";

            try {
                // Authenticate through the explicitly selected Identity.
                const identity = await identities.getByName(state.identityName.trim());
                if (!identity) throw new Error("Enter the name of an existing Identity.");
                const existing = await identity.secrets.get(SAMPLE_ID);
                if (!alive) return;

                await action(existing);
                if (!alive) return;

                const entries = await identity.secrets.list();
                if (!alive) return;

                state.exists = entries.some(item => item.name === SAMPLE_ID)
                    ? "Yes"
                    : "No";

                sync();
                state.message = successMessage;
            } catch (error) {
                if (!alive) return;

                sync();
                if (error?.name === "AbortError") {
                    state.message = "Authentication canceled.";
                } else {
                    state.error = error?.message || String(error);
                }
            } finally {
                if (alive) {
                    state.busy = false;
                    page.invalidate?.();
                }
            }
        };

        return {
            async load() {
                events.on(bus, "vault:status-changed", "onStatusChanged");

                try {
                    await vault.ready();
                    sync();
                } catch (error) {
                    if (alive) state.error = error?.message || String(error);
                }
            },

            unload() {
                alive = false;
                state.value = "";
                state.error = "";
                state.message = "";
            },

            onStatusChanged() {
                if (!alive) return;
                state.eventCount++;
                state.lastEvent = vault.status;
                sync();
            },

            async authenticate() {
                // Open Vault authentication independently of the Identity selection.
                try {
                    if (!vault.options.pageUnlock) throw new Error("Vault authentication Page is not configured.");
                    await dialog.open({href:vault.options.pageUnlock, context:{vaultGeneration:vault.generationSignal}});
                    sync();
                } catch (error) {
                    if (alive) state.error = error?.message || String(error);
                }
            },

            async read() {
                await run(async existing => {
                    if (!alive) return;

                    state.value = existing === undefined
                        ? "Secret not found"
                        : isSample(existing)
                            ? JSON.stringify(existing, null, 2)
                            : "Unrelated secret content (hidden)";
                }, "Read completed.");
            },

            async list() {
                await run(async () => {}, "List refreshed.");
            },

            async lock() {
                if (!alive || state.busy) return;

                await vault.lock();
                sync();
                state.error = "";
                state.message = "Vault locked.";
            },

            async openManager() {
                if (!vault.options.pageManager) return void (state.error = "Vault Manager Page is not configured.");
                try {
                    await navigation.navigate({
                        href: vault.options.pageManager,
                        page,
                        open: "stack"
                    });
                } catch (error) {
                    if (alive) {
                        state.error = error?.message || String(error);
                    }
                }
            }
        };
    }
};
