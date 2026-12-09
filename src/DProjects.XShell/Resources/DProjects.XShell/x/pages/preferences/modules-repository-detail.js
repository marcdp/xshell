export default {
    contract: {
        description: "Inspect a configured repository and its published modules.",
        properties: {
            position: { type: "integer", default: null, state: true, query: true, description: "Zero-based configured repository position." }
        }
    },

    meta: {
        title: "Repository details",
        description: "Shows repository metadata, availability and advertised modules.",
        classes: ["stack-size-narrow"]
    },

    template: `
        <p x-if="state.loading" role="status">Loading repository index…</p>
        <x-notice x-if="state.error" type="error" x-attr:message="state.error"></x-notice>
        <x-datafields x-if="state.repository" columns="2">
            <x-datafield label="Repository ID">{{ state.repository.id }}</x-datafield>
            <x-datafield label="Label">{{ state.repository.label || '—' }}</x-datafield>
            <x-datafield label="Description" columns="2">{{ state.repository.description || '—' }}</x-datafield>
            <x-datafield label="Author">{{ state.repository.author || '—' }}</x-datafield>
            <x-datafield label="Icon">
                <x-icon x-if="state.repository.icon" x-attr:icon="state.repository.icon"></x-icon>
                {{ state.repository.icon || '—' }}
            </x-datafield>
            <x-datafield label="Website" columns="2">
                <x-anchor x-if="state.repository.websiteUrl" x-attr:href="state.repository.websiteUrl" target="_blank" rel="noopener" class="plain">
                    {{ state.repository.website }} <x-icon icon="x-open-in-new"></x-icon>
                </x-anchor>
                <span x-else>{{ state.repository.website || '—' }}</span>
            </x-datafield>
            <x-datafield label="Tags" columns="2" class="no-padding no-border">
                <x-chip x-for="tag in state.repository.tags" x-attr:label="tag"></x-chip>
                <span x-if="!state.repository.tags.length">—</span>
            </x-datafield>
            <x-datafield label="Repository index" columns="2">
                <x-anchor x-attr:href="state.repository.url" target="_blank" rel="noopener" class="plain">
                    {{ state.repository.url }} <x-icon icon="x-open-in-new"></x-icon>
                </x-anchor>
            </x-datafield>
            <x-datafield label="Precedence">{{ state.position + 1 }}</x-datafield>
            <x-datafield label="Availability">{{ state.loading ? 'Checking…' : state.catalog ? 'Available' : 'Unavailable' }}</x-datafield>
            <x-datafield label="Metadata source" columns="2">{{ state.catalog ? 'Current repository index' : 'Bootstrap configuration' }}</x-datafield>
        </x-datafields>
        <div x-if="state.catalog">
            <x-datafields columns="3">
                <x-datafield label="Published modules">{{ state.catalog.modules.length }}</x-datafield>
                <x-datafield label="Active modules advertised">{{ state.catalog.activeCount }}</x-datafield>
                <x-datafield label="Advertised modules not loaded">{{ state.catalog.modules.length - state.catalog.activeCount }}</x-datafield>
            </x-datafields>
            <p>Active status matches module IDs in this application; it does not identify which repository supplied them.</p>
            <x-datafield label="Published modules" x-attr:class="state.catalog.modules.length ? 'no-padding' : ''">
                <x-listview x-if="state.catalog.modules.length" view="details" x-on:activate="openModule">
                    <x-listview-head>
                        <x-listview-column label="Module ID"></x-listview-column>
                        <x-listview-column label="Status in this application"></x-listview-column>
                        <x-listview-column label="Index" width="5em"></x-listview-column>
                    </x-listview-head>
                    <x-listview-body>
                        <x-listview-item x-for="module in state.catalog.modules" x-attr:key="module.id" x-prop:value="module.id" x-attr:label="module.id" icon="x-module">
                            <span><x-chip x-attr:label="module.active ? 'Active' : 'Not loaded'"></x-chip></span>
                            <x-anchor class="plain" x-attr:href="module.url" target="_blank" rel="noopener" tooltip="Open repository index in a new tab"
                                x-on:keydown.enter="keepIndexActivation" x-on:dblclick="keepIndexActivation">
                                <x-icon icon="x-open-in-new"></x-icon>
                            </x-anchor>
                        </x-listview-item>
                    </x-listview-body>
                </x-listview>
                <span x-else>No modules are advertised by this repository.</span>
            </x-datafield>
        </div>
    `,

    state: {
        loading: true,
        error: "",
        repository: null,
        catalog: null
    },

    controller({ state, page, config, modules, navigation }) {
        const request = new AbortController();
        return {
            load() {
                // Show configured metadata while checking the current catalog.
                void this.readRepository();
            },

            async readRepository() {
                try {
                    // Validate the position before reading its configured repository.
                    const position = state.position, repositories = config.app.repositories ?? [];
                    if (!Number.isSafeInteger(position) || position < 0 || !Object.hasOwn(repositories, position)) {
                        throw new Error("Missing or invalid repository position.");
                    }
                    this.showMetadata(repositories[position]);
                    const repository = await modules.getRepository(position, { signal: request.signal });
                    if (request.signal.aborted) return;

                    // Match active IDs without attributing their resolved generations to this catalog.
                    this.showMetadata(repository);
                    const effectiveModules = config.modules ?? {};
                    const entries = repository.modules.map(({ id, url }) => ({
                        id, url, active: id === "xshell" ? Boolean(config.xshell) : Object.hasOwn(effectiveModules, id)
                    })).sort((a, b) => a.id.localeCompare(b.id));
                    state.catalog = { modules: entries, activeCount: entries.filter(module => module.active).length };
                } catch (error) {
                    if (!request.signal.aborted) state.error = error.message;
                } finally {
                    if (!request.signal.aborted) state.loading = false;
                }
            },

            showMetadata({ id, url, label, description, author, website, icon, tags = [] }) {
                // Render optional website text without treating non-HTTP(S) values as links.
                let websiteUrl = "";
                if (website?.trim()) {
                    try {
                        const link = new URL(website, url);
                        if (link.protocol === "https:" || link.protocol === "http:") websiteUrl = link.href;
                    } catch {
                        // Keep malformed metadata visible as text only.
                    }
                }
                state.repository = { id, url, label, description, author, website, websiteUrl, icon, tags };
                page.label = label?.trim() ? label : id || url;
            },

            async openModule({ event }) {
                // Keep the repository position in the Module Details Page query.
                const id = event.detail?.value;
                if (!id || !state.catalog || request.signal.aborted) return;
                state.error = "";
                try {
                    await navigation.navigate({ href: "page:x:/pages/preferences/modules-detail.js", page, open: "stack",
                        params: { id, "repository-position": state.position } });
                } catch (error) {
                    if (!request.signal.aborted) state.error = error.message;
                }
            },

            keepIndexActivation({ event }) {
                // Keep Enter and double-click on the external link instead of activating the row.
                event.stopPropagation();
            },

            unload() {
                // Cancel the catalog request when the stacked Page closes.
                request.abort();
            }
        };
    }
};
