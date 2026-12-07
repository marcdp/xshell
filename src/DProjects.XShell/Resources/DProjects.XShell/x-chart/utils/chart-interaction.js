import {notify} from "./chart-events.js";
import {usesScale} from "./chart-model.js";
import {activateScale, contains, dimensionCssScale, graphicalHit, identifier, indexObservations, matchingObservations,
    observationDescriptor} from "./chart-observations.js";
import {color, length, svgElement} from "./svg.js";

const pointTolerance = 8;

export function prepareInteraction(model, regions, host) {
    // Assign overlay ownership and resolve which plots can supply source observations.
    const root = model.interaction;
    const crosshairs = [...root.crosshairs, ...regions.flatMap(region => region.plot.interaction.crosshairs)];
    for (const region of regions) {
        const {plot} = region, local = plot.interaction;
        const tooltip = local.tooltip ?? root.tooltip;
        region.tooltip = tooltip && (!tooltip.scale || usesScale(plot, tooltip)) ? tooltip : null;
        region.selection = [local.selection, root.selection].find(part => part && part.element.visible !== false);
        region.crosshairs = [...root.crosshairs.filter(part => participates(region, part)), ...local.crosshairs];
        region.interactive = Boolean(region.tooltip || region.selection || region.crosshairs.length || crosshairs.some(part => participates(region, part)));
        // A plot-local tooltip can override input without removing data from a shared tooltip elsewhere.
        if (region.interactive || (root.tooltip?.scale && usesScale(plot, root.tooltip))) region.observations = [];
    }
    if (regions.some(region => region.interactive)) {
        const style = getComputedStyle(host);
        return {stroke: color(style, "--x-chart-focus-color"), "stroke-width": length(style, "--x-chart-focus-width", 2)};
    }
    return null;
}

function participates({plot}, part) {
    // Local crosshairs can use a scale without an axis or series in their own plot.
    return usesScale(plot, part) || plot.interaction.crosshairs.some(config => config.scale === part.scale && config.dimension === part.dimension);
}

function reconcileFocus(previous, key, current) {
    // Keep the original row on reordering. A replacement at the old index is a different observation.
    const index = previous?.observations?.findIndex(item => item.key === key) ?? -1;
    if (index < 0 || !current.observations?.length) return current.observations?.[0];
    const order = previous.observations, focused = order[index];
    const atIndex = current.keys.get(key);
    if (atIndex?.row === focused.row) return atIndex;

    // Look both ways in the old navigation order, preferring the successor on a tie.
    const rows = new Map();
    for (const item of current.observations) {
        if (!rows.has(item.row)) rows.set(item.row, []);
        rows.get(item.row).push(item);
    }
    const retained = old => old && rows.get(old.row)?.find(item => item.serie.identity === old.serie.identity && item.table === old.table);
    for (let distance = 0; distance < order.length; distance++) {
        const candidate = retained(order[index + distance]) ?? retained(order[index - distance]);
        if (candidate) return candidate;
    }
    return current.observations[0];
}

function selectionAddress(value) {
    // Ignore malformed programmatic descriptors before looking up an observation.
    if (!value || ![value.plot, value.series, value.table].every(name => typeof name === "string")
        || !Number.isInteger(value.rowIndex) || value.rowIndex < 0) return null;
    return identifier(value.plot, value.series, value.table, value.rowIndex);
}

function freeze(value) {
    if (value && typeof value === "object") {
        Object.values(value).forEach(freeze);
        Object.freeze(value);
    }
    return value;
}

// class
export class ChartInteraction {
    // fields
    #host;
    #svg;
    #announcement;
    #instructions;
    #snapshot;
    #listeners;
    #capabilities = "";
    #frame = null;
    #pointer;
    #active;
    #hover;
    #keyboard;
    #navigation = "idle";
    #suspendedOrder;
    #records;
    #writing;

    // ctor
    constructor(host, svg, announcement, instructions, records) {
        this.#host = host;
        this.#svg = svg;
        this.#announcement = announcement;
        this.#instructions = instructions;
        this.#records = records;
    }

    // methods
    captureFocus() {
        // Remember the focused legend before its SVG group is replaced.
        const legends = this.#snapshot?.legends;
        const index = legends?.findIndex(({node}) => node === this.#host.shadowRoot.activeElement);
        return index >= 0 ? {...legends[index], index} : null;
    }

    update(snapshot, focusedLegend) {
        // Build lookups from the new geometry and rebase active state using chart-local identities.
        const {regions, legends, focusPaint} = snapshot, previous = this.#snapshot, keyboard = this.#keyboard;
        if (focusPaint) {
            snapshot.observations = regions.filter(region => region.interactive)
                .flatMap(region => region.observations.filter(item => item.geometry?.anchor));
            snapshot.keys = new Map(snapshot.observations.map(item => [item.key, item]));
            if (snapshot.selections.length) snapshot.addresses = new Map(snapshot.observations.map(item => [item.address, item]));
            const consumers = regions.flatMap(region => [region.tooltip, ...region.crosshairs.filter(part => part.snap === "observation")]);
            for (const region of regions) {
                if (region.observations && consumers.some(part => part?.scale && usesScale(region.plot, part))) region.indexes = indexObservations(region);
            }
        }
        if (legends.length) snapshot.legendNodes = new Map(legends.map(legend => [legend.node, legend]));
        this.#snapshot = snapshot;
        this.#listen(Boolean(focusPaint), legends.length > 0);
        for (const part of snapshot.selections) this.#reconcile(part);
        this.#drawSelections();

        // Restore keyboard or pointer activity using the new positions, including any changed domain.
        this.#cancelFrame();
        const focused = this.#host.shadowRoot.activeElement === this.#svg;
        if (focused && (this.#navigation === "keyboard" || (this.#navigation === "idle" && !this.#pointer))) {
            if (snapshot.observations?.length) {
                this.#fromKeyboard(reconcileFocus(this.#suspendedOrder ?? previous, keyboard, snapshot));
            } else {
                this.#suspendedOrder ??= previous?.observations?.length ? {observations: previous.observations} : null;
                this.#setActive(null);
            }
        } else if (this.#pointer) this.#fromPointer();
        else this.#setActive(null);
        if (focusedLegend) {
            const replacement = legends.find(({element, entry}) => element === focusedLegend.element
                && entry.serie.element === focusedLegend.entry.serie.element
                && (Object.hasOwn(entry, "category") ? entry.category === focusedLegend.entry.category : entry.index === focusedLegend.entry.index));
            const target = replacement?.node ?? legends[Math.min(focusedLegend.index, legends.length - 1)]?.node ?? this.#svg;
            if (target === this.#svg && !target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
            target.focus({preventScroll: true});
        }
    }

    suspend() {
        // Drop the current drawable geometry when layout or data is unavailable.
        this.#cancelFrame();
        const layers = this.#snapshot?.layers;
        if (this.#navigation === "keyboard" && this.#snapshot?.observations?.length) {
            this.#suspendedOrder = {observations: this.#snapshot.observations};
        }
        this.#snapshot = null;
        if (layers?.crosshair) {
            for (const layer of [layers.crosshair, layers.selection, layers.focus, layers.tooltip]) layer.replaceChildren();
        }
        this.#listen(false, false);
        this.#announcement.textContent = "";
        this.#setActive(null);
    }

    dispose() {
        // Detach listeners and pending work without dispatching from a disconnected chart.
        this.#listeners?.abort();
        this.#cancelFrame();
        this.#snapshot = this.#pointer = this.#active = this.#hover = this.#keyboard = this.#suspendedOrder = null;
    }

    selectionChanged(element) {
        // A bound value can change independently of the geometry lifecycle.
        const part = this.#snapshot?.selections.find(part => part.element === element);
        if (!part || this.#writing === element) return;
        this.#reconcile(part);
        this.#drawSelections();
        if (this.#keyboard && this.#active?.observation) this.#announce(this.#active.observation);
    }

    // methods private
    #listen(points, legends) {
        // Install only the delegated input listeners needed by this composition.
        const capabilities = String(points) + String(legends);
        if (capabilities === this.#capabilities) return;
        this.#capabilities = capabilities;
        this.#listeners?.abort();
        this.#listeners = new AbortController();
        const on = (name, handler) => this.#svg.addEventListener(name, handler, {signal: this.#listeners.signal});
        this.#svg.setAttribute("role", points || legends ? "group" : "img");
        if (points || legends || this.#host.shadowRoot.activeElement === this.#svg) this.#svg.setAttribute("tabindex", points ? "0" : "-1");
        else this.#svg.removeAttribute("tabindex");
        this.#instructions.hidden = !points;
        if (points) this.#svg.setAttribute("aria-describedby", this.#instructions.id);
        else this.#svg.removeAttribute("aria-describedby");
        on("keydown", event => this.#key(event));
        if (points || legends) {
            on("click", event => this.#click(event));
            on("focus", () => {
                if (points && this.#svg.matches(":focus-visible")) this.#fromKeyboard(this.#snapshot?.observations?.[0]);
            });
        }
        on("blur", () => {
            const keyboard = this.#navigation === "keyboard";
            this.#navigation = "idle";
            this.#keyboard = this.#suspendedOrder = null;
            if (keyboard) this.#setActive(null);
        });
        if (!points) {
            this.#pointer = null;
            this.#cancelFrame();
            return;
        }
        on("pointermove", event => {
            if (event.pointerType === "touch" || !event.isPrimary) return;
            this.#rememberPointer(event);
            if (this.#frame === null) this.#frame = requestAnimationFrame(() => {
                this.#frame = null;
                this.#fromPointer();
            });
        });
        const leave = event => {
            if (!event.isPrimary || (event.type === "pointerleave" && event.pointerType === "touch")) return;
            this.#pointer = null;
            this.#cancelFrame();
            if (!this.#keyboard) this.#setActive(null);
        };
        on("pointerleave", leave);
        on("pointercancel", leave);
    }

    #cancelFrame() {
        if (this.#frame !== null) cancelAnimationFrame(this.#frame);
        this.#frame = null;
    }

    #rememberPointer({clientX, clientY}) {
        this.#keyboard = this.#suspendedOrder = null;
        if (this.#navigation !== "dismissed") this.#navigation = "pointer";
        this.#pointer = {clientX, clientY};
    }

    #fromPointer() {
        // Transform client CSS pixels using the native SVG screen matrix, including CSS transforms and zoom.
        const matrix = this.#svg.getScreenCTM(), client = this.#pointer;
        if (!matrix || !client || !this.#snapshot) return this.#setActive(null);
        const {x, y} = new DOMPoint(client.clientX, client.clientY).matrixTransform(matrix.inverse());
        const region = this.#snapshot.regions.find(region => region.interactive && contains(region.rect, x, y));
        if (!region) return this.#setActive(null);
        const pointer = {x, y, matrix};
        const tolerance = region.tooltip?.mode === "point" ? region.tooltip.tolerance ?? pointTolerance : pointTolerance;
        this.#setActive({region, pointer, observation: graphicalHit(region.observations, pointer, tolerance)});
    }

    #fromKeyboard(observation) {
        this.#cancelFrame();
        this.#pointer = null;
        this.#navigation = "keyboard";
        this.#suspendedOrder = null;
        this.#keyboard = observation?.key ?? null;
        if (!observation) return this.#setActive(null);
        this.#setActive({region: observation.region, pointer: {...observation.geometry.anchor, matrix: this.#svg.getScreenCTM()}, observation});
    }

    #setActive(active) {
        // Emit at most one hover event per logical observation transition.
        const observation = active?.observation ?? null, prior = this.#hover;
        this.#active = active;
        this.#hover = observation;
        this.#drawActive();
        if (prior?.key !== observation?.key || prior?.row !== observation?.row) {
            notify(this.#host, "pointhover", {observation: observation ? observationDescriptor(observation) : null});
        }
    }

    #value(part, snap, activations) {
        // Share activation for the same resolved scale and dimension within this overlay update.
        const {region, pointer, observation} = this.#active, {scale, dimension} = part;
        if (!participates(region, part)) return null;
        if (!snap) return region.project(scale, dimension === "x").invert(pointer[dimension]);
        const values = activations[dimension];
        if (!values.has(scale)) {
            const local = region.plot.interaction.tooltip;
            const scope = local?.scale === scale && local.dimension === dimension ? [region] : this.#snapshot.regions;
            values.set(scale, activateScale(region, part, pointer, observation, scope));
        }
        return values.get(scale);
    }

    #drawActive() {
        // Replace only passive overlay contents, leaving static SVG and selections mounted.
        const layers = this.#snapshot?.layers;
        const active = this.#active;
        if ((!this.#keyboard || !active?.observation) && this.#announcement.textContent) this.#announcement.textContent = "";
        if (!layers?.crosshair) return;
        for (const layer of [layers.crosshair, layers.focus, layers.tooltip]) layer.replaceChildren();
        if (!active) return;
        const {region, pointer, observation} = active, {regions, context} = this.#snapshot;
        const activations = {x: new Map(), y: new Map()};
        for (const target of regions) {
            for (const crosshair of target.crosshairs) {
                const value = this.#value(crosshair, crosshair.snap === "observation", activations);
                crosshair.draw(crosshair, {group: layers.crosshair, region: target, value});
            }
        }
        if (this.#keyboard && observation) {
            const group = svgElement("g", {class: "observation-focus", "clip-path": region.interactionClip}, layers.focus);
            observation.geometry.indicate(group, this.#snapshot.focusPaint, 7);
            this.#announce(observation);
        }
        const tooltip = region.tooltip;
        if (!tooltip) return;
        const anchor = observation?.geometry?.anchor ?? pointer;
        if (!tooltip.scale) {
            if (observation) tooltip.draw(tooltip, {group: layers.tooltip, observations: [observation], anchor, context});
            return;
        }
        const value = this.#value(tooltip, true, activations);
        if (value == null) return;
        const cssScale = dimensionCssScale(pointer, tooltip.dimension);
        const scope = tooltip === region.plot.interaction.tooltip ? [region] : regions;
        const observations = scope.flatMap(target => target.indexes ? matchingObservations(target, tooltip, value, cssScale) : []);
        tooltip.draw(tooltip, {group: layers.tooltip, observations, value, anchor, context});
    }

    #announce(observation) {
        // Announce the same formatted values as the tooltip, plus the focused mark's selection state.
        const {observationFields, translate} = this.#snapshot.context;
        const {serie: {label}, region: {selection}} = observation;
        const fields = observationFields(observation).map(field => field.label + ": " + field.value);
        const state = selection && this.#selected(selection).includes(observation) ? translate("Selected") : "";
        const text = [label, observation.presentation?.heading, ...fields, state].filter(Boolean).join(" · ");
        if (this.#announcement.textContent !== text) this.#announcement.textContent = text;
    }

    #legend(target) {
        return this.#snapshot?.legendNodes?.get(target.closest(".legend-item"));
    }

    #toggleLegend({element, entry}) {
        // Delegate a category toggle to its series. Ordinary entries still toggle the entire series.
        const {plot, serie, toggle, category} = entry;
        const detail = {plot: plot.id, series: serie.id};
        if (toggle) {
            if (serie.element.visible === false) return;
            detail.category = category;
            detail.visible = toggle();
        } else {
            detail.visible = serie.element.visible === false;
            serie.element.visible = detail.visible;
        }
        notify(element, "legendchange", detail);
    }

    #click(event) {
        const legend = this.#legend(event.target);
        if (legend) return this.#toggleLegend(legend);
        if (!this.#snapshot?.focusPaint) return;
        this.#cancelFrame();
        this.#rememberPointer(event);
        this.#fromPointer();
        if (this.#active) this.#activate(this.#active);
    }

    #key(event) {
        // Legend entries and the single observation tab stop share keyboard delegation.
        if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        const legend = this.#legend(event.target), {key} = event;
        if (legend && ["Enter", " "].includes(key)) {
            event.preventDefault();
            if (!event.repeat) this.#toggleLegend(legend);
            return;
        }
        if (event.target !== this.#svg) return;
        if (key === "Escape") {
            if (!this.#snapshot?.focusPaint && this.#navigation !== "keyboard") return;
            const part = this.#active?.region.selection ?? this.#snapshot?.selections.find(part => !part.owner);
            const selected = part && this.#selected(part).length;
            if (!this.#active && this.#navigation !== "keyboard" && !selected) return;
            if (selected) this.#setSelection(part, [], true);
            this.#cancelFrame();
            this.#navigation = "dismissed";
            this.#keyboard = this.#pointer = this.#suspendedOrder = null;
            this.#setActive(null);
            event.preventDefault();
            return;
        }
        if (!this.#snapshot?.focusPaint) return;
        const observations = this.#snapshot.observations;
        if (["Enter", " "].includes(key)) {
            if (!event.repeat) {
                if (!this.#keyboard || !this.#active?.observation) this.#fromKeyboard(observations[0]);
                if (this.#active?.observation) this.#activate(this.#active);
            }
        } else if (["Home", "End", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(key)) {
            const current = observations.findIndex(item => item.key === this.#keyboard);
            const step = ["ArrowLeft", "ArrowUp"].includes(key) ? -1 : 1;
            const next = key === "Home" ? 0 : key === "End" ? observations.length - 1
                : Math.max(0, Math.min(observations.length - 1, current < 0 && step < 0 ? observations.length - 1 : current + step));
            this.#fromKeyboard(observations[next]);
        } else return;
        event.preventDefault();
    }

    #activate({region, observation}) {
        const part = region.selection;
        if (part && part.element.visible !== false) {
            if (!observation) {
                if (part.element.clearOnBackground !== false) this.#setSelection(part, [], true);
            } else {
                const selected = this.#selected(part);
                const included = selected.includes(observation);
                const next = part.mode === "multiple" ? selected.filter(item => item !== observation) : [];
                if (!included) next.push(observation);
                this.#setSelection(part, next, true);
            }
        }
        if (observation) notify(this.#host, "pointclick", {observation: observationDescriptor(observation)});
    }

    #selected(part) {
        const record = this.#records.get(part.element);
        return record ? record.items.map(item => this.#snapshot.keys?.get(item.key)).filter(Boolean) : [];
    }

    #reconcile(part) {
        // Validate programmatic addresses, or rebase an existing selection by its original row identity.
        const {element, owner, mode} = part, value = element.value;
        const record = this.#records.get(element);
        const retained = record && value === record.value;
        const eligible = item => item && (!owner || item.region.plot.element === owner);
        if (!retained && this.#snapshot.dataset == null) return;
        const candidates = retained ? record.dataVersion !== this.#snapshot.dataVersion ? [] : record.items.map(previous => {
            const item = this.#snapshot.keys?.get(previous.key);
            return item?.row === previous.row && JSON.stringify(item.row) === previous.json ? item : null;
        }) : (Array.isArray(value) ? value : []).map(descriptor => {
            const item = this.#snapshot.addresses?.get(selectionAddress(descriptor));
            return item && (!Object.hasOwn(descriptor, "row") || JSON.stringify(descriptor.row) === JSON.stringify(item.row)) ? item : null;
        });
        this.#setSelection(part, [...new Set(candidates.filter(eligible))].slice(0, mode === "single" ? 1 : undefined), false);
    }

    #setSelection(part, selected, user) {
        const {element} = part, current = this.#records.get(element), {dataVersion} = this.#snapshot;
        const descriptors = selected.map(observationDescriptor);
        const unchanged = current && current.value === element.value && current.items.length === selected.length
            && current.items.every((item, index) => item.key === selected[index].key)
            && JSON.stringify(current.value) === JSON.stringify(descriptors);
        if (unchanged) return;
        const value = freeze(descriptors);
        const items = selected.map(({key, row}) => ({key, row, json: JSON.stringify(row)}));
        this.#records.set(element, {value, items, dataVersion});
        this.#writing = element;
        try {
            element.value = value;
        } finally {
            this.#writing = null;
        }
        if (user) {
            this.#drawSelections();
            if (this.#keyboard && this.#active?.observation) this.#announce(this.#active.observation);
            notify(element, "selectionchange", {value: selected.map(observationDescriptor)});
        }
    }

    #drawSelections() {
        const {layers, selections} = this.#snapshot;
        if (!layers.selection) return;
        layers.selection.replaceChildren();
        for (const part of selections) {
            if (part.element.visible !== false) part.draw(part, {group: layers.selection, observations: this.#selected(part)});
        }
    }
}
