import EditorSession from "../js/editor-session.js";

export default {
    contract: {
        description: "Filesystem file editor",
        events: {},
        properties: {
            src: {type:"string", default:null, state:true, query:true, description:"Raw provider URL or named:<name> filesystem reference."},
            path: {type:"string", default:null, state:true, query:true}
        },
        methods: {}
    },

    meta: {
        title:"Edit file",
        classes: ["layout-fill"]
    },

    style: `
        x-toolbar {flex:1;}
        x-toolbar span {padding-left:.5em; display:block;}
        x-notice {margin: var(--x-layout-stack-page-padding-vertical) var(--x-layout-stack-page-padding-horizontal) var(--x-layout-stack-page-padding-vertical) var(--x-layout-stack-page-padding-horizontal);}
        codemirror-editor {border-top: 1px var(--x-datafield-border-color) solid;}
    `,

    template: `
        <x-toolbar slot="header-actions" x-if="state.ready">        
            <x-button label="Save" icon="x-save" command="save" class="light" x-prop:disabled="state.saving"></x-button>
            <span></span>
            <span style="flex:1"></span>            
            <x-button tooltip="Preview" icon="x-preview" command="preview" class="round light"></x-button>
            <x-button tooltip="Print" icon="x-print" command="print" class="round light"></x-button>
        </x-toolbar>
        
        <x-notice x-if="state.error" type="error" x-attr:message="state.error"></x-notice>

        <x-code-editor class="editor" x-if="state.ready" x-prop:mode="state.mode" x-prop:value="state.value" x-on:keydown="onKeyDown" x-on:change="onChange" autofocus></x-code-editor>
    `,

    state: {
        src:null,
        path:null,
        mode: "text",
        value: null,
        error: null,
        dirty: false,
        ready: false,
        saving: false
    },

    controller({state, page, services, dialog, postRender, markdown}) {
        let session = null;
        let opening = null;
        let retiring = null;
        let unloaded = false;
        return {
            load() {
                // Let the Page mount while opening can wait for user input.
                void this.refresh();
            },
            async refresh() {
                // Invalidate older opens and detach the current session before replacing it.
                if (unloaded) return;
                opening?.abort();
                const request = new AbortController();
                opening = request;
                const {src, path} = state;
                page.description = path;
                state.ready = false;
                state.saving = false;
                state.value = null;
                state.error = null;
                this.updateDirty(false);

                try {
                    await this.releaseSession();
                    if (opening !== request) return;
                    const opened = await EditorSession.open(services, {src, path, editor: "text", signal: request.signal});
                    if (opening !== request) {
                        await opened.dispose();
                        return;
                    }

                    // Select the mode from the editable representation.
                    session = opened;
                    const modes = {css: "css", html: "html", js: "javascript", json: "json", md: "markdown", yaml: "yaml", yml: "yaml", xml: "xml"};
                    state.mode = Object.hasOwn(modes, opened.extension) ? modes[opened.extension] : "text";
                    state.value = opened.content;
                    state.ready = true;
                } catch (error) {
                    if (opening !== request) return;
                    state.error = error?.message || "Unable to open file.";
                    if (error?.name === "AbortError") postRender("close");
                } finally {
                    if (opening === request) opening = null;
                }
            },
            async unload() {
                // Cancel pending opens and release the active session and editable content.
                unloaded = true;
                opening?.abort();
                opening = null;
                state.ready = false;
                state.value = null;
                await this.releaseSession();
            },
            releaseSession() {
                // Share teardown across refreshes so the next session waits for any active write.
                if (session) {
                    retiring = session.dispose().finally(() => { retiring = null; });
                    session = null;
                }
                return retiring;
            },
            async save() {
                // Persist the editable snapshot currently shown by the editor.
                const current = session;
                if (!current || state.saving) return;
                const editor = page.host?.querySelector(".editor");
                const snapshot = editor?.refreshValue() ?? state.value ?? "";
                state.saving = true;
                state.error = null;
                try {
                    await current.save(snapshot);
                } catch (error) {
                    if (session === current) state.error = error?.message || "Unable to save file.";
                } finally {
                    // Compare the latest editable value with the last persisted snapshot.
                    if (session === current) {
                        state.saving = false;
                        this.updateDirty((state.value ?? "") !== current.content);
                    }
                }
            },
            print() {
                // print
                const win = window.open("", "_blank");
                if (!win) return;
                const pre = win.document.createElement("pre");
                pre.textContent = state.value;
                Object.assign(pre.style, {fontFamily: "Consolas, monospace", fontSize: "10px", whiteSpace: "pre-wrap", overflowWrap: "anywhere"});
                win.document.body.appendChild(pre);
                win.document.close();
                win.addEventListener("afterprint", () => {
                    win.close();
                });
                win.focus();
                win.print();
            },
            async preview() {
                //preview
                const html = markdown.parse(state.value);
                await dialog.open({
                    href: "page:x-filesystem:/pages/viewer.js",
                    title: "Preview",
                    context: {
                        value: html
                    }
                });
            },
            close(){
                page.close();
            },

            // events
            onChange({event}) {
                // Track the editable value against the session's persisted snapshot.
                if (!session) return;
                state.value = event.detail.newValue;
                this.updateDirty(state.value !== session.content);
            },
            updateDirty(dirty) {
                state.dirty = dirty;
                page.label = (state.path?.split("/").pop() ?? "Edit file") + (dirty ? " *" : "");
            },
            async onKeyDown({ event }) {
                // on key down
                if (event.key === "p" && (event.ctrlKey || event.metaKey)) {
                    // print
                    const editor = page.host.querySelector(".editor");
                    editor.refreshValue();
                    event.preventDefault();
                    this.print();
                } else if (event.key === "s" && (event.ctrlKey || event.metaKey)) {
                    // save
                    event.preventDefault();
                    postRender("save");
                }
            }
        };
    }
};
