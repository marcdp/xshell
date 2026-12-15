
 // component
const protectedNames = new Set(["__proto__", "prototype", "constructor"]);
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const escapeAttribute = value => String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("'", "&#39;");
const schemaType = schema => Array.isArray(schema.type) && schema.type.length === 2 && schema.type.includes("null") ? schema.type.find(type => type !== "null") : schema.type;

function initialItem(schema) {
    const type = schemaType(schema);
    let value = Object.hasOwn(schema, "default") ? structuredClone(schema.default) :
        type === "object" ? {} : type === "array" ? [] : type === "boolean" ? false :
        type === "number" || type === "integer" ? 0 : schema.enum?.[0] ?? "";

    if (type === "object" && isObject(value)) {
        for (const [name, definition] of Object.entries(schema.properties || {})) {
            if (protectedNames.has(name)) throw new Error(`Unsupported property name '${name}'.`);
            if (!Object.hasOwn(value, name)) value[name] = initialItem(definition);
        }
    }
    return value;
}

function fieldExamples(definition, inputType, jsonValidator) {
    // Only offer examples in controls that support a plain text placeholder.
    if (definition.writeOnly || !Array.isArray(definition.examples) || !["text", "number"].includes(inputType)) return [];

    // Use the property's schema to omit incompatible values without changing form validation.
    const {examples, ...constraints} = definition;
    const compatible = new Set();
    for (const example of examples) {
        const suitable = inputType === "text"
            ? typeof example === "string" && example.trim() && !/[\x00-\x1f\x7f]/.test(example)
            : Number.isFinite(example);
        if (!suitable) continue;
        try {
            if (jsonValidator.validate(example, constraints).valid) compatible.add(String(example));
        } catch { /* Skip examples that cannot be checked against the property schema. */ }
        if (compatible.size === 3) break;
    }
    return [...compatible];
}

function makeTemplate(schema, disabled, jsonValidator) {
    if (!isObject(schema) || schema.type !== "object" || !isObject(schema.properties)) {
        throw new Error("x-schema requires an object schema with properties.");
    }

    function field(definition, path, name, required = false, depth = 0) {
        if (!isObject(definition)) throw new Error(`Invalid schema for '${name}'.`);

        const type = schemaType(definition);
        const inputType = type === "object" ? "object" : type === "array" ? "list" : type === "boolean" ? "checkbox" :
            type === "number" || type === "integer" ? "number" : type === "string" ?
            definition.enum ? "select" : definition.writeOnly ? "password" : definition.format === "date" ? "date" : "text" : null;

        if (!inputType) throw new Error(`Unsupported JSON Schema type '${type}' for property '${name}'.`);
        const autocomplete = definition.autocomplete ?? (inputType === "password" ? "off" : undefined);

        const attributes = [
            `type="${inputType}"`,
            `label="${escapeAttribute(definition.title || name)}"`,
            `x-model="${escapeAttribute(path)}"`
        ];
        if (disabled) attributes.push("disabled");

        // Keep example guidance in escaped display attributes and leave the model binding alone.
        const examples = fieldExamples(definition, inputType, jsonValidator);
        let description = definition.description || "";
        if (examples.length) attributes.push(`placeholder="${escapeAttribute(examples[0])}"`);
        if (examples.length > 1) {
            const guidance = examples.filter(example => !String(description).includes(example));
            if (guidance.length) description = [description, `Examples: ${guidance.join(", ")}.`].filter(Boolean).join(" ");
        }
        if (description) attributes.push(`description="${escapeAttribute(description)}"`);
        // JSON Schema requires a property's presence, not a nonempty string unless minLength says so.
        if (required && ((type === "string" && definition.minLength > 0) || type === "array" || type === "object")) attributes.push("required");

        if (definition.enum) {
            if (type !== "string" || !Array.isArray(definition.enum) ||
                !definition.enum.every(value => typeof value === "string" && !/[|=]/.test(value))) {
                throw new Error(`Unsupported enum for '${name}'.`);
            }
            attributes.push(`domain="${escapeAttribute(definition.enum.map(value => `${value}=${value}`).join("|"))}"`);
        }
        if (autocomplete) {
            attributes.push(`autocomplete="${escapeAttribute(autocomplete)}"`);
        }

        if (type === "string") {
            if (definition.minLength !== undefined) attributes.push(`minlength="${escapeAttribute(definition.minLength)}"`);
            if (definition.maxLength !== undefined) attributes.push(`maxlength="${escapeAttribute(definition.maxLength)}"`);
            if (definition.pattern !== undefined) attributes.push(`pattern="${escapeAttribute(definition.pattern)}"`);
        }

        if (type === "number" || type === "integer") {
            if (definition.minimum !== undefined) attributes.push(`min="${escapeAttribute(definition.minimum)}"`);
            if (definition.maximum !== undefined) attributes.push(`max="${escapeAttribute(definition.maximum)}"`);
            if (type === "integer") attributes.push('step="1"');
        }

        if (type === "object") {
            attributes.push(`default="${escapeAttribute(JSON.stringify(initialItem(definition)))}"`);
            const children = isObject(definition.properties) ? fields(definition, path, depth) : "";
            return `<x-datafield ${attributes.join(" ")}>${children}</x-datafield>`;
        }

        if (type === "array") {
            if (!isObject(definition.items)) throw new Error(`Array '${name}' requires a supported items schema.`);
            const index = `index${depth}`;
            if (!disabled) attributes.push("add");
            attributes.push(`item-default="${escapeAttribute(JSON.stringify(initialItem(definition.items)))}"`);
            if (definition.minItems !== undefined) attributes.push(`minlength="${escapeAttribute(definition.minItems)}"`);
            if (definition.maxItems !== undefined) attributes.push(`maxlength="${escapeAttribute(definition.maxItems)}"`);

            return `<x-datafield ${attributes.join(" ")}>
                <x-datafields class="grid" columns="1" ${disabled ? "" : "move remove"}
                    x-for="${escapeAttribute(`(item${depth},${index}) in ${path}`)}">
                    ${field(definition.items, `${path}[${index}]`, definition.items.title || "Item", false, depth + 1)}
                </x-datafields>
            </x-datafield>`;;
        }

        return `<x-datafield ${attributes.join(" ")}></x-datafield>`;
    }


    function fields(schema, path, depth) {
        const required = new Set(schema.required || []);
        const condition = path === "state" ? "" : ` x-if="${escapeAttribute(path + " != null")}"`;

        return `<x-datafields columns="1"${condition}>${Object.entries(schema.properties || {}).map(([name, definition]) => {
            if (protectedNames.has(name)) throw new Error(`Unsupported property name '${name}'.`);
            return field(definition, `${path}[${JSON.stringify(name)}]`, name, required.has(name), depth);
        }).join("\n")}</x-datafields>`;
    }


    return fields(schema, "state", 0);
}

function applyDefaults(schema, value, preparation) {
    if (!isObject(value)) return value;
    let result = value;

    for (const [name, definition] of Object.entries(schema.properties || {})) {
        if (protectedNames.has(name)) throw new Error(`Unsupported property name '${name}'.`);

        if (!Object.hasOwn(result, name)) {
            if (result === value) result = { ...value };
            if (Object.hasOwn(definition, "default")) {
                result[name] = structuredClone(definition.default);
                preparation.appliedDefault ||= result[name] !== undefined;
            } else {
                result[name] = undefined;
            }
        }

        const type = schemaType(definition);
        const current = result[name];
        let updated = current;

        if (type === "object" && isObject(current)) updated = applyDefaults(definition, current, preparation);
        if (type === "array" && Array.isArray(current) && isObject(definition.items)) {
            const items = current.map(item => schemaType(definition.items) === "object" ? applyDefaults(definition.items, item, preparation) : item);
            if (items.some((item, index) => item !== current[index])) updated = items;
        }

        if (updated !== current) {
            if (result === value) result = { ...value };
            result[name] = updated;
        }
    }

    return result;
}

function schemaUnavailable() {
    // Keep availability errors consistent during schema resolution and after disposal.
    return [{type: "error", label: "Schema", message: "Schema not ready."}];
}

function editorUnavailable() {
    // Report schema editor availability without adding field constraints.
    return [{type: "error", label: "Schema", message: "Editor not ready."}];
}

export default {
    contract: {
        description: "Edits an object using JSON Schema, x-datafield and x-datafields.",
        tags: ["forms", "schemas", "editing", "validation"],
        properties: {
            schema: { type: "object", default: null, attribute: true, attributeParser: "json", state: true, description: "Inline JSON Schema; takes precedence over src." },
            src: { type: "string", default: "", attribute: true, state: true, description: "JSON Schema URL or schema: reference." },
            value: { type: "object", default: {}, attribute: true, attributeParser: "json", state: true, description: "Object being edited." },
            disabled: {type: "boolean",default: false,attribute: true,state: true,description: "Disables editing of all generated fields."},
            ready: {type: "boolean", default: false, state: true, readonly: true, description: "Whether the current schema editor is operational."}
        },
        events: {
            change: {
                description: "Raised when edited values change.",
                detail: { oldValue: { type: "object" }, newValue: { type: "object" } }
            },
            readychange: {
                description: "Raised when readiness of the current schema editor changes.",
                detail: {oldValue: {type: "boolean"}, newValue: {type: "boolean"}}
            }
        },
        methods: {
            validate: {
                description: "Validates the edited object against its schema, or returns an error while the editor is unavailable.",
                parameters: [{ name: "detail", type: "boolean" }],
                returns: { type: "array" }
            }
        },
        slots: {},
        examples: [
            {
                name: "basic",
                description: "Generate fields from a JSON Schema and bind the edited object. Readiness follows the generated renderer.",
                state: {
                    schema: {type: "object", required: ["name"], properties: {
                        name: {type: "string", title: "Name", minLength: 1},
                        enabled: {type: "boolean", title: "Enabled"}
                    }},
                    profile: {name: "Ada", enabled: true}
                },
                template: `<x-schema x-prop:schema="state.schema" x-model="state.profile"></x-schema>`
            },
            {
                name: "form-validation",
                description: "Have a form validate the model after its generated editor is ready.",
                state: {schema: {type: "object", required: ["name"], properties: {name: {type: "string", minLength: 1}}}, profile: {name: ""}},
                template: `
                    <x-form>
                        <x-schema x-prop:schema="state.schema" x-model="state.profile"></x-schema>
                        <x-button slot="footer" label="Submit" command="submit"></x-button>
                    </x-form>
                `
            }
        ]
    },

    template: `
        <x-notice x-if="state.error" type="error" x-prop:message="state.error"></x-notice>
        <x-template x-for="editor in state.editors" x-key="revision" x-attr:data-revision="editor.revision"
            x-prop:template="editor.template" x-prop:value="state.value" x-on:readychange="editorReadyChanged" x-on:change="changed"></x-template>
    `,

    state: {
        editors: [],
        error: ""
    },

    controller({ state, events, host, loader, jsonValidator, postRender }) {
        let activeSchema = null, revision = 0, abortController = null;
        let mounted = false, unloaded = false, preparingValue = false;
        let defaultChange = null, placeholderInput = null;

        // The Component loader treats readonly as metadata. Enforce it on this host.
        Object.defineProperty(host, "ready", {get: () => state.ready === true, enumerable: true});

        return {
            load() {
                // Resolve new schemas and rebuild the editor for model or disabled-state replacements.
                events.on(state, ["change:schema", "change:src"], "refresh");
                events.on(state, "change:disabled", "rebuild");
                events.on(state, "change:value", ({oldValue, newValue}) => {
                    if (preparingValue || oldValue === newValue) return;

                    // A parent can repeat its input while the prepared value is being handed back.
                    if (isObject(newValue) && (newValue === defaultChange?.oldValue || newValue === placeholderInput?.deref())) {
                        this.setPreparedValue(oldValue);
                        return;
                    }
                    this.rebuild();
                });
            },

            mount() {
                // Resolve the current inputs on every connection.
                if (unloaded) return;
                mounted = true;
                return this.refresh();
            },

            unmount() {
                // Invalidate schema work and retire the nested editor before the host removes its output.
                mounted = false;
                ++revision;
                const pending = abortController;
                abortController = null;
                activeSchema = null;
                state.error = "";
                this.retireEditor();
                pending?.abort();
            },

            unload() {
                // Prevent a queued callback from starting work after disposal.
                unloaded = true;
                try {
                    this.unmount();
                } finally {
                    // The loader releases controller-backed methods after disposal.
                    Object.defineProperty(host, "validate", {value: schemaUnavailable, enumerable: true});
                }
            },

            retireEditor() {
                // Invalidate the editor immediately, including while its keyed DOM removal is pending.
                const previous = host.shadowRoot?.querySelector("x-template");
                const wasReady = state.ready;
                state.ready = false;
                defaultChange = null;
                placeholderInput = null;
                if (state.editors.length) state.editors = [];
                if (previous) previous.template = "";
                if (wasReady) this.notifyReady(false);
            },

            notifyReady(newValue) {
                // Expose state transitions to DOM listeners and XTemplate bindings.
                host.dispatchEvent(new CustomEvent("readychange", {detail: {oldValue: !newValue, newValue}}));
            },

            ownsEditor(editor) {
                // Accept events only from the nested editor for this revision and model.
                const current = state.editors[0];
                return mounted && current?.revision === revision && editor?.dataset.revision === String(revision) &&
                    editor.template === current.template && editor.value === state.value;
            },

            editorReadyChanged({event}) {
                // Derive readiness from the actual nested component and ignore retired notifications.
                const editor = event.currentTarget;
                if (!this.ownsEditor(editor) || state.ready === editor.ready) return;
                state.ready = editor.ready;
                this.notifyReady(editor.ready);
            },

            rebuild() {
                // Reuse a resolved schema for model and disabled changes. Pending loads use the latest inputs.
                if (!mounted || !activeSchema) return;
                const current = ++revision;
                this.retireEditor();
                this.prepareEditor(current);
            },

            async refresh() {
                // Cancel the previous load and retire the editor before resolving the next schema.
                if (!mounted) return;
                const current = ++revision;
                const pending = abortController;
                abortController = null;
                activeSchema = null;
                this.retireEditor();
                pending?.abort();
                if (current !== revision) return;
                state.error = "";

                try {
                    const {src} = state;
                    let schema = state.schema;
                    if (schema == null) {
                        if (!src) return;
                        if (src.startsWith("schema:")) schema = await loader.load(src);
                        else {
                            abortController = new AbortController();
                            const response = await fetch(src, {signal: abortController.signal});
                            if (current !== revision) return;
                            if (!response.ok) throw new Error(`Cannot load schema '${src}' (${response.status}).`);
                            schema = await response.json();
                        }
                    }

                    // Install only the schema that still owns the current selection.
                    if (current !== revision) return;
                    activeSchema = schema;
                    this.prepareEditor(current, true);
                } catch (error) {
                    if (current === revision) state.error = error?.message || String(error);
                } finally {
                    if (current === revision) abortController = null;
                }
            },

            prepareEditor(current, notifyDefaults = false) {
                // Generate markup and prepare the model before allowing the nested renderer to mount.
                if (current !== revision) return;
                state.error = "";
                try {
                    const schema = activeSchema;
                    const oldValue = state.value;
                    const template = makeTemplate(schema, state.disabled, jsonValidator);
                    if (current !== revision) return;
                    if (!isObject(oldValue)) throw new Error("x-schema value must be an object.");
                    const preparation = {appliedDefault: false};
                    const newValue = applyDefaults(schema, oldValue, preparation);
                    if (current !== revision) return;

                    if (newValue !== oldValue) {
                        this.setPreparedValue(newValue);
                        if (current !== revision) return;
                        if (notifyDefaults || preparation.appliedDefault) {
                            defaultChange = {oldValue, newValue};
                            postRender("defaultChanged", current);
                        } else {
                            // JSON round trips omit undefined binding placeholders. Remember their input without owning it.
                            placeholderInput = new WeakRef(oldValue);
                        }
                    }
                    // Key the child by revision even when two schemas generate the same markup.
                    state.editors = [{revision: current, template}];
                } catch (error) {
                    if (current === revision) state.error = error?.message || String(error);
                }
            },

            setPreparedValue(value) {
                // Install the prepared object without treating that internal assignment as another replacement.
                preparingValue = true;
                try {
                    state.value = value;
                } finally {
                    preparingValue = false;
                }
            },

            defaultChanged(current) {
                // Discard notifications from superseded schema work without retaining their models in the queue.
                if (current !== revision) return;
                const detail = defaultChange;
                defaultChange = null;
                if (detail && detail.newValue === state.value) this.notifyChange(detail);
            },

            changed({event}) {
                // The live nested renderer already mutated the shared model in place.
                if (!this.ownsEditor(event.currentTarget) || event.detail?.newValue !== state.value) return;
                placeholderInput = null;
                host.invalidate();
                this.notifyChange(event.detail);
            },

            notifyChange({oldValue, newValue}) {
                // Forward the existing model-change payload to the parent binding.
                host.dispatchEvent(new CustomEvent("change", {
                    detail: {oldValue, newValue},
                    bubbles: true,
                    composed: false
                }));
            },

            validate(detail = false) {
                // Require a resolved schema and an operational renderer for this exact editor.
                if (state.error) return [{ type: "error", label: "Schema", message: state.error }];
                if (!activeSchema || !state.editors.length) return schemaUnavailable();
                const editor = host.shadowRoot?.querySelector("x-template");
                if (!state.ready || !this.ownsEditor(editor) || !editor.ready) return editorUnavailable();

                // JSON Schema remains authoritative for validating the edited object.
                const schema = activeSchema;
                const current = revision;
                try {
                    const data = JSON.parse(JSON.stringify(state.value));
                    const result = jsonValidator.validate(data, schema);
                    if (current !== revision || !state.ready) return editorUnavailable();
                    return result.valid ? [] : (result.errors || []).map(error => ({
                        type: "error",
                        label: "Schema",
                        path: error.instanceLocation || error.path || "",
                        message: error.message || error.error || JSON.stringify(error)
                    }));
                } catch (error) {
                    if (current !== revision || !state.ready) return editorUnavailable();
                    return [{ type: "error", label: "Schema", message: error.message || String(error) }];
                }
            }
        };
    }
};
