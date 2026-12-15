function editorUnavailable() {
    // Keep availability errors consistent during rendering and after disposal.
    return [{type: "error", label: "", message: "Editor not ready."}];
}

// component
export default {
    contract: {
        description: "Renders a dynamic XTemplate using an object as its state.",
        tags: ["content", "x-template", "rendering"],
        events: {
            change: {
                description: "Raised when the rendered XTemplate changes the value.",
                detail: {
                    oldValue: {type: "any"},
                    newValue: {type: "any"}
                }
            },
            readychange: {
                description: "Raised when readiness of the current renderer changes.",
                detail: {oldValue: {type: "boolean"}, newValue: {type: "boolean"}}
            },
            command: {
                description: "Raised when the dynamic XTemplate invokes a command.",
                detail: {
                    name: {type: "string"},
                    detail: {type: "any"}
                }
            }
        },    
        properties: {
            template: {type: "string", default: "", state: true, attribute: true, description: "The raw XTemplate string."},
            value: {type: "object", default: null, state: true, attribute:true, attributeParser: "json", description: "The object used as the XTemplate state."},
            ready: {type: "boolean", default: false, state: true, readonly: true, description: "Whether the current renderer has completed its initial render."}
        },
        methods: {
            validate: {
                description: "Validates rendered fields and assertions, or returns an error while the renderer is unavailable.",
                parameters: [
                    {name: "detail", type: "boolean", description: "Whether to include validation paths."}
                ],
                returns: {
                    description: "Validation errors found in the rendered template.",
                    type: "array"
                }
            }
        },
        slots: {},
        examples: [
            {
                name: "basic",
                description: "Render an XTemplate string using the supplied object as its state. The preview is ready after its first successful render.",
                state: {summaryTemplate: "<p>Project: {{ state.name }}</p>",project: {name: "Launch"}},
                template: `<x-template x-prop:template="state.summaryTemplate" x-prop:value="state.project"></x-template>`
            },
            {
                name: "edit-value",
                description: "Bind an editable dynamic XTemplate to the containing Page's state and retain the renderer during in-place edits.",
                state: {fieldTemplate: "<x-datafield type=\"text\" label=\"Project\" x-model=\"state.name\"></x-datafield>",project: {name: "Launch"}},
                template: `<x-template x-prop:template="state.fieldTemplate" x-model="state.project"></x-template>`
            }
        ]
    },
    dependencies: {
        renderEngineXClient: "render-engine:x-client"
    },

    style: `
        :host {
            display: block;
            flex:1;
        }

        .editor {
            display: block;
            flex:1;
        }
        .preview {
            display: contents;
        }
    `,

    template: `
        <x-notice x-if="state.renderingError" type="error" x-prop:message="state.renderingError"></x-notice>
        <div class="editor"></div>
    `,

    state: {
        renderingError: ""
    },

    controller({events, state, dependencies, loader, host, getPage, postRender, i18n, navigation}) {
        let renderer = null;
        let revision = 0;
        let mounted = false;
        let unloaded = false;
        let valueSnapshot = null;

        // The Component loader treats readonly as metadata. Enforce it on this host.
        Object.defineProperty(host, "ready", {get: () => state.ready === true, enumerable: true});

        return {
            getContext() {
                // Build the resource context expected by the dynamic XTemplate render engine.
                getPage();
                return {
                    resourceName: null,
                    resourcePath: document.baseURI,
                    resourceDefinition: {},
                    appBasePath: "",
                    componentLazy: "",
                    i18n,
                    get navigationMode() {return navigation.mode;}
                };
            },

            notifyReady(newValue) {
                // Expose state transitions to DOM listeners and XTemplate bindings.
                host.dispatchEvent(new CustomEvent("readychange", {detail: {oldValue: !newValue, newValue}}));
            },

            retireRenderer() {
                // Revoke callback ownership and release the snapshot before unmounting.
                const previous = renderer;
                const wasReady = state.ready;
                renderer = null;
                state.ready = false;
                valueSnapshot = null;
                try {
                    previous?.engine?.unmount();
                } finally {
                    previous?.surface.remove();
                    if (wasReady) this.notifyReady(false);
                }
            },

            fail(error, currentRevision) {
                // Preserve the rendering failure if its renderer also fails during cleanup.
                try {
                    this.retireRenderer();
                } catch { /* The failed renderer has already lost ownership. */ }
                if (currentRevision === revision) state.renderingError = (error instanceof Error ? error.message : String(error)) || "Rendering failed.";
            },

            invalidateRenderer(current) {
                // Coalesce in-place changes into one render per frame for the owning renderer.
                if (current.pending) return;
                current.pending = true;
                requestAnimationFrame(() => {
                    if (renderer !== current) return;
                    current.pending = false;
                    try {
                        current.engine.render();
                    } catch (error) {
                        if (renderer === current) this.fail(error, current.revision);
                    }
                });
            },

            dispatchCommand(command, params) {
                // Forward commands raised by the dynamic template through the component API.
                host.dispatchEvent(new CustomEvent("command", {
                    detail: {name: command, detail: params?.event?.detail ?? null},
                    bubbles: true,
                    composed: true
                }));
            },

            notifyChange(current, newValue) {
                // Snapshot the mutated value, refresh the preview, and notify the parent binding.
                const oldValue = valueSnapshot;
                valueSnapshot = structuredClone(newValue);
                this.invalidateRenderer(current);
                host.dispatchEvent(new CustomEvent("change", {
                    detail: {oldValue, newValue},
                    bubbles: true,
                    composed: false
                }));
            },

            load() {
                // React to in-place changes without replacing the renderer or moving focus.
                events.on(state, "change:value", ({oldValue, newValue}) => {
                    if (oldValue !== newValue) return this.refresh();
                    if (!renderer) return;
                    valueSnapshot = structuredClone(newValue);
                    this.invalidateRenderer(renderer);
                });
                events.on(state, "change:template", () => this.refresh());
            },

            mount() {
                // Wait for the component's own template to create the preview host.
                if (unloaded) return;
                mounted = true;
                postRender("start", ++revision);
            },

            start(currentRevision) {
                // Ignore a queued mount refresh superseded by input changes or disconnection.
                if (currentRevision === revision) return this.refresh();
            },

            unmount() {
                // Cancel pending refreshes and release the renderer while disconnected.
                mounted = false;
                ++revision;
                state.renderingError = "";
                this.retireRenderer();
            },

            unload() {
                // Permanently stop refreshes during component disposal.
                unloaded = true;
                try {
                    this.unmount();
                } finally {
                    // The loader releases controller-backed methods after disposal.
                    Object.defineProperty(host, "validate", {value: editorUnavailable, enumerable: true});
                }
            },

            async refresh() {
                // Work only while mounted and after the component's preview host exists.
                if (!mounted) return;
                const editor = host.shadowRoot?.querySelector(".editor");
                if (!editor) return;

                const {template, value} = state;
                const currentRevision = ++revision;
                const isCurrent = () => currentRevision === revision && state.template === template && state.value === value;
                try {
                    // Retire the previous renderer immediately, even if the new inputs cannot render.
                    this.retireRenderer();
                    if (!isCurrent()) return;
                    state.renderingError = "";
                    if (!template || value == null) return;

                    // Wait for dependencies and initialization without giving obsolete work access to the editor.
                    const factory = dependencies.renderEngineXClient(template, this.getContext(), null);
                    if (factory.dependencies.length) await loader.load(factory.dependencies);
                    if (!isCurrent()) return;
                    await factory.init();
                    if (!isCurrent()) return;

                    // Isolate each renderer's DOM and accept callbacks only from its owning attempt.
                    const surface = document.createElement("div");
                    surface.className = "preview";
                    valueSnapshot = structuredClone(value);
                    const current = {surface, revision: currentRevision, engine: null, pending: false};
                    const ownsRenderer = () => renderer === current && isCurrent();
                    renderer = current;
                    current.engine = factory.create({
                        host: surface,
                        state: value,
                        handler: (command, params) => {
                            if (ownsRenderer()) this.dispatchCommand(command, params);
                        },
                        invalidate: () => {
                            if (ownsRenderer()) this.notifyChange(current, value);
                        }
                    });
                    if (!ownsRenderer()) {
                        current.engine.unmount();
                        return;
                    }

                    // Publish readiness only after the current renderer has mounted and rendered successfully.
                    editor.appendChild(surface);
                    current.engine.mount();
                    if (!ownsRenderer()) return;
                    current.engine.render();
                    if (!ownsRenderer()) return;
                    state.ready = true;
                    this.notifyReady(true);
                } catch (error) {
                    if (isCurrent()) this.fail(error, currentRevision);
                }
            },

            validate(detail = false) {
                // Reject unavailable renderers before inspecting validation-capable descendants.
                if (state.renderingError) return [{type: "error", label: "", message: state.renderingError}];
                const current = renderer;
                if (!state.ready || !current) return editorUnavailable();

                // Stop if validation itself causes the renderer to be replaced.
                const errors = [];
                for (const element of current.surface.querySelectorAll("x-datafield, x-form-assert, x-schema")) {
                    if (renderer !== current) return editorUnavailable();
                    if (typeof element.validate === "function") errors.push(...element.validate(detail));
                }
                return renderer === current ? errors : editorUnavailable();
            }
        };
    }
};
