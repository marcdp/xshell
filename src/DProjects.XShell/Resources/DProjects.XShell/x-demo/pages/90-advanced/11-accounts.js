const name = "cookbook-work";

export default {
    meta: {
        title: "Accounts",
        description: "Creates a manual Account and reads its Profile-local metadata through the Accounts Service."
    },

    template: `
        <p>Account metadata remains readable while the Accounts Vault is locked. The sample lives in this Profile.</p>
        <x-datafields columns="2">
            <x-datafield label="Account Providers">{{ state.providers }}</x-datafield>
            <x-datafield label="Accounts Vault">{{ state.status }}</x-datafield>
        </x-datafields>
        <p>
            <x-button label="Refresh metadata" command="refresh" x-attr:disabled="state.busy"></x-button>
            <x-button label="Create cookbook-work" command="create" x-attr:disabled="state.busy || state.exists"></x-button>
        </p>
        <x-notice x-if="state.error" type="error" label="Accounts operation failed" x-attr:message="state.error"></x-notice>
        <x-datafields columns="2">
            <x-datafield label="Accounts">{{ state.names }}</x-datafield>
            <x-datafield label="Sample Account UUID">{{ state.id }}</x-datafield>
        </x-datafields>
        <x-code language="javascript" x-pre>const accounts = services.resolve("accounts");
const providers = accounts.listProviders();
const account = await accounts.getByName("cookbook-work")
    ?? await accounts.create({name: "cookbook-work", label: "Cookbook Account"});
const snapshot = await account.getInfo();
const inventory = await accounts.list();</x-code>
    `,

    state: {providers:"", status:"unknown", names:"", id:"", exists:false, busy:false, error:""},

    controller({services, state}) {
        const accounts = services.resolve("accounts");
        return {
            load() {
                return this.refresh();
            },
            refresh() {
                return this.read(false);
            },
            create() {
                return this.read(true);
            },
            async read(create) {
                // Use the ordinary handle and readonly inventory for both actions.
                if (state.busy) return;
                state.busy = true;
                state.error = "";
                try {
                    let account = await accounts.getByName(name);
                    if (!account && create) account = await accounts.create({name, label:"Cookbook Account"});
                    const snapshot = await account?.getInfo();
                    state.exists = Boolean(snapshot);
                    state.id = snapshot?.id ?? "";
                    state.names = (await accounts.list()).map(account => account.name).join(", ");
                    state.providers = accounts.listProviders().map(provider => provider.label).join(", ");
                    state.status = accounts.vault.status;
                } catch (error) {
                    state.error = error.message;
                } finally { state.busy = false; }
            }
        };
    }
};
