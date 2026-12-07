import {positioningDimensions} from "./chart-context.js";
import {notify} from "./chart-events.js";
import {usesScale} from "./chart-model.js";
import {activateScale, contains, dimensionCssScale, graphicalHit, identifier, indexObservations, matchingObservations,
    observationDescriptor} from "./chart-observations.js";
import {color, length, svgElement} from "./svg.js";
import {effectiveDomain, panViewport, pointerFraction, rememberViewport, resizeViewport, sameWindow, viewportRange, wheelAnchor, wheelWindow} from "./chart-viewport.js";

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

function suspendFocusOrder(observations) {
    // Keep source identities, not detached SVG nodes or relationship graphs, across a layout gap.
    return {observations: observations.map(({key, table, row, serie: {identity}}) => ({key, table, row, serie: {identity}}))};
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
    #description = "";
    #keyboardHint = "";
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
    #controlFocus;
    #records;
    #viewportHistory;
    #writing;
    #gesture;
    #suppressClick = false;
    #viewportFrame = null;
    #pendingViewports = new Map();
    #appliedViewports = new WeakMap();

    // ctor
    constructor(host, svg, announcement, instructions, records, viewportHistory) {
        this.#host = host;
        this.#svg = svg;
        this.#announcement = announcement;
        this.#instructions = instructions;
        this.#records = records;
        this.#viewportHistory = viewportHistory;
    }

    // methods
    captureFocus() {
        // Record control identities without retaining replaced SVG nodes or plot models.
        const active = this.#host.shadowRoot.activeElement;
        if (active === this.#svg) return this.#controlFocus;
        const navigator = this.#snapshot?.navigators?.get(active);
        if (navigator) return {kind: "navigator", element: navigator.part.element, role: navigator.role};
        const legends = this.#snapshot?.legends;
        const index = legends?.findIndex(({node}) => node === active);
        if (!(index >= 0)) return null;
        const {element, entry} = legends[index];
        return {kind: "legend", element, series: entry.serie.element, category: entry.category, index};
    }

    update(snapshot, control) {
        // Build lookups from the new geometry and rebase active state using chart-local identities.
        const {regions, legends, focusPaint, navigators = new Map()} = snapshot, previous = this.#snapshot, keyboard = this.#keyboard;
        if (focusPaint) {
            const sources = regions.filter(region => region.interactive).flatMap(region => region.observations);
            snapshot.observations = regions.filter(region => region.interactive).flatMap(({observations}) => {
                // Relational paint order serves hit testing; keyboard order instead follows each source table.
                const visible = observations.filter(item => item.geometry?.anchor);
                if (!visible.some(item => item.kind)) return visible;
                const order = new Map();
                for (const item of visible) {
                    if (!order.has(item.serie)) order.set(item.serie, []);
                    order.get(item.serie).push(item);
                }
                return [...order.values()].flatMap(items => items[0].kind
                    ? items.sort((a, b) => Number(a.kind === "edge") - Number(b.kind === "edge") || a.rowIndex - b.rowIndex) : items);
            });
            snapshot.keys = new Map(snapshot.observations.map(item => [item.key, item]));
            if (snapshot.selections.length) {
                snapshot.selectionKeys = new Map(sources.map(item => [item.key, item]));
                snapshot.addresses = new Map(snapshot.observations.map(item => [item.address, item]));
            }
            const consumers = regions.flatMap(region => [region.tooltip, ...region.crosshairs.filter(part => part.snap === "observation")]);
            for (const region of regions) {
                if (region.observations && consumers.some(part => part?.scale && usesScale(region.plot, part))) region.indexes = indexObservations(region);
            }
        }
        if (legends.length) snapshot.legendNodes = new Map(legends.map(legend => [legend.node, legend]));
        if (this.#gesture && !this.#compatibleGesture(previous, snapshot)) this.#endGesture(false);
        this.#snapshot = snapshot;
        this.#listen(Boolean(focusPaint), legends.length > 0, Boolean(navigators.size || regions.some(region => region.plot.viewports.length)));
        for (const part of snapshot.selections) this.#reconcile(part);
        this.#drawSelections();

        // Restore keyboard or pointer activity using the new positions, including any changed domain.
        this.#cancelFrame();
        const focused = this.#host.shadowRoot.activeElement === this.#svg;
        if (this.#gesture?.dragged) this.#setActive(null);
        else if (focused && !control && (this.#navigation === "keyboard" || (this.#navigation === "idle" && !this.#pointer))) {
            if (snapshot.observations?.length) {
                this.#fromKeyboard(reconcileFocus(this.#suspendedOrder ?? previous, keyboard, snapshot));
            } else {
                this.#suspendedOrder ??= previous?.observations?.length ? suspendFocusOrder(previous.observations) : null;
                this.#setActive(null);
            }
        } else if (this.#pointer) this.#fromPointer();
        else this.#setActive(null);
        if (control?.kind === "navigator") {
            const active = [...navigators.values()].filter(item => item.active && item.role !== "track" && item.part.element === control.element);
            this.#restoreControl(active.find(item => item.role === control.role)?.node ?? active[0]?.node, control);
        } else if (control) {
            const replacement = legends.find(({element, entry}) => element === control.element
                && entry.serie.element === control.series && entry.category === control.category);
            this.#restoreControl(replacement?.node ?? legends[Math.min(control.index, legends.length - 1)]?.node, control);
        }
    }

    suspend(control = this.captureFocus()) {
        // Drop the current drawable geometry when layout or data is unavailable.
        this.#cancelFrame();
        this.#endGesture(false);
        this.#cancelViewports();
        const layers = this.#snapshot?.layers;
        if (this.#navigation === "keyboard" && this.#snapshot?.observations?.length) {
            this.#suspendedOrder = suspendFocusOrder(this.#snapshot.observations);
        }
        this.#snapshot = null;
        if (layers?.crosshair) {
            for (const layer of [layers.crosshair, layers.selection, layers.focus, layers.tooltip]) layer.replaceChildren();
        }
        this.#listen(false, false, false);
        this.#announcement.textContent = "";
        this.#setActive(null);
        if (control) this.#restoreControl(null, control);
    }

    dispose() {
        // Detach listeners and pending work without dispatching from a disconnected chart.
        this.#listeners?.abort();
        this.#cancelFrame();
        this.#endGesture(false);
        this.#cancelViewports();
        this.#snapshot = this.#pointer = this.#active = this.#hover = this.#keyboard = this.#suspendedOrder = this.#controlFocus = null;
    }

    selectionChanged(element) {
        // A bound value can change independently of the geometry lifecycle.
        const part = this.#snapshot?.selections.find(part => part.element === element);
        if (!part || this.#writing === element) return;
        this.#reconcile(part);
        this.#drawSelections();
        if (this.#keyboard && this.#active?.observation) this.#announce(this.#active.observation);
    }

    describe(description, keyboardHint) {
        this.#description = description;
        this.#keyboardHint = keyboardHint;
        this.#describe(this.#capabilities.startsWith("true"));
    }

    // methods private
    #restoreControl(node, control) {
        // Park focus on the stable input surface only while a removed control has no usable replacement.
        this.#controlFocus = node || !control.element.isConnected ? null : control;
        if (!node && !this.#svg.hasAttribute("tabindex")) this.#svg.setAttribute("tabindex", "-1");
        (node ?? this.#svg).focus({preventScroll: true});
    }

    #describe(points) {
        // Keep authored context and the observation controls in one description, without duplicate names.
        const text = [this.#description, points ? this.#keyboardHint : ""].filter(Boolean).join(" ");
        if (this.#instructions.textContent !== text) this.#instructions.textContent = text;
        this.#instructions.hidden = !text;
        if (text) {
            if (this.#svg.getAttribute("aria-describedby") !== this.#instructions.id) this.#svg.setAttribute("aria-describedby", this.#instructions.id);
        }
        else this.#svg.removeAttribute("aria-describedby");
    }

    #listen(points, legends, navigation) {
        // Install only the delegated input listeners needed by this composition.
        const capabilities = String(points) + String(legends) + String(navigation);
        if (capabilities === this.#capabilities) return;
        this.#capabilities = capabilities;
        this.#listeners?.abort();
        this.#listeners = new AbortController();
        const on = (name, handler) => this.#svg.addEventListener(name, handler, {signal: this.#listeners.signal});
        this.#svg.setAttribute("role", points || legends || navigation ? "group" : "img");
        if (points || legends || this.#host.shadowRoot.activeElement === this.#svg) this.#svg.setAttribute("tabindex", points ? "0" : "-1");
        else this.#svg.removeAttribute("tabindex");
        this.#describe(points);
        on("keydown", event => this.#key(event));
        if (points || legends || navigation) {
            on("click", event => this.#click(event));
            on("focus", () => {
                if (points && !this.#controlFocus && this.#svg.matches(":focus-visible")) this.#fromKeyboard(this.#snapshot?.observations?.[0]);
            });
        }
        on("blur", () => {
            const keyboard = this.#navigation === "keyboard";
            this.#navigation = "idle";
            this.#keyboard = this.#suspendedOrder = this.#controlFocus = null;
            if (keyboard) this.#setActive(null);
        });
        if (navigation) {
            this.#svg.addEventListener("wheel", event => this.#wheel(event), {passive: false, signal: this.#listeners.signal});
            on("pointerdown", event => this.#startGesture(event));
            on("pointerup", event => {
                if (event.pointerId === this.#gesture?.id) {
                    if (this.#gesture.dragged) this.#drag(event);
                    this.#endGesture(true);
                }
            });
            const cancel = event => {
                if (event.pointerId === this.#gesture?.id) this.#endGesture(false);
            };
            on("pointercancel", cancel);
            on("lostpointercapture", cancel);
        }
        if (points || navigation) on("pointermove", event => {
            if (navigation && this.#drag(event)) return;
            if (!points || event.pointerType === "touch" || !event.isPrimary) return;
            this.#rememberPointer(event);
            if (this.#frame === null) this.#frame = requestAnimationFrame(() => {
                this.#frame = null;
                this.#fromPointer();
            });
        });
        if (!points) {
            this.#pointer = null;
            this.#cancelFrame();
            return;
        }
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

    #navigator(target) {
        // Tracks and focusable controls delegate to the stable SVG input surface.
        return this.#snapshot?.navigators?.get(target.closest(".navigator-control, .navigator-track"));
    }

    #point(event) {
        const matrix = this.#svg.getScreenCTM();
        return matrix && new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    }

    #region(point) {
        return point && this.#snapshot?.regions.find(({rect}) => contains(rect, point.x, point.y));
    }

    #currentViewport(part) {
        // Use the latest pending or committed window while a render is still scheduled.
        const pending = this.#pendingViewports.get(part.element);
        const applied = this.#appliedViewports.get(part.element);
        if (pending && sameWindow(pending.input, part.element.value) && pending.part.scale.element === part.scale.element
            && pending.part.scale.type === part.scale.type && sameWindow(pending.part.scale.fullDomain, part.scale.fullDomain)) {
            return {...part, domain: effectiveDomain(part.scale, pending.value)};
        }
        if (applied && sameWindow(applied.value, part.element.value) && sameWindow(applied.fullDomain, part.scale.fullDomain)) {
            return {...part, domain: effectiveDomain(part.scale, applied.value)};
        }
        return part;
    }

    #queueViewport(part, value, anchor) {
        if (sameWindow(this.#currentViewport(part).domain, effectiveDomain(part.scale, value))) return false;
        this.#pendingViewports.set(part.element, {part, value, input: part.element.value, anchor});
        this.#viewportFrame ??= requestAnimationFrame(() => this.#flushViewports());
        return true;
    }

    #flushViewports() {
        // Coalesce inputs by owner, resolving against the latest mounted composition before dispatch.
        const pending = [...this.#pendingViewports.values()];
        this.#cancelViewports();
        for (const {part, value, input} of pending) {
            const {element} = part;
            const current = [...this.#snapshot?.viewports?.values() ?? []].find(candidate => candidate.element === element);
            if (!current?.available || !element.isConnected || element.enabled === false || !sameWindow(element.value, input)
                || current.scale.element !== part.scale.element || current.scale.type !== part.scale.type
                || !sameWindow(current.scale.fullDomain, part.scale.fullDomain)) continue;
            if (sameWindow(this.#currentViewport(current).domain, effectiveDomain(current.scale, value))) continue;
            element.value = value?.slice() ?? null;
            rememberViewport(current, this.#viewportHistory);
            this.#appliedViewports.set(element, {value, fullDomain: current.scale.fullDomain});
            notify(element, "viewportchange", {plot: current.plot, scale: current.scale.name, dimension: current.dimension,
                value: value?.slice() ?? null, domain: current.scale.fullDomain.slice()});
        }
    }

    #cancelViewports() {
        if (this.#viewportFrame !== null) cancelAnimationFrame(this.#viewportFrame);
        this.#viewportFrame = null;
        this.#pendingViewports.clear();
    }

    #wheel(event) {
        // Prefer the wheel's dominant direction, with the other dimension as a fallback.
        if (event.defaultPrevented || event.ctrlKey || event.metaKey || this.#gesture?.dragged) return;
        const point = this.#point(event), region = this.#region(point);
        const parts = region?.plot.viewports.filter(({element}) => element.zoom !== false && element.wheel === true);
        if (!parts?.length) return;
        const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
        const delta = horizontal ? event.deltaX : event.deltaY;
        if (!delta) return;
        const part = this.#currentViewport(parts.find(part => part.dimension === (horizontal ? "x" : "y")) ?? parts[0]);
        if (!part.domain.length) return;
        const multiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? region.rect.height : 1;
        const factor = Math.exp(Math.max(-2, Math.min(2, delta * multiplier / 300)));
        const steps = part.scale.categorical && Math.round(part.domain.length * factor) === part.domain.length
            ? (part.domain.length + Math.sign(delta)) / part.domain.length : factor;
        const pending = this.#pendingViewports.get(part.element);
        const previous = pending?.part.scale === part.scale && sameWindow(pending.input, part.element.value) ? pending.anchor : null;
        const anchor = wheelAnchor(part, region.rect, point, previous);
        if (this.#queueViewport(part, wheelWindow(part, steps, anchor), anchor)) event.preventDefault();
    }

    #startGesture(event) {
        // Store only the input origin, relevant scale windows and the stable SVG surface.
        if (!event.isPrimary || event.button !== 0 || this.#gesture) return;
        this.#suppressClick = false;
        const control = this.#navigator(event.target), point = this.#point(event);
        if (!point) return;
        if (control?.active) {
            const part = this.#currentViewport(control.part.viewport);
            const origin = pointerFraction(part.dimension, part.scale.reverse, control.track, point), range = viewportRange(part);
            this.#gesture = {id: event.pointerId, control: control.part.element, role: control.role, dragged: true,
                center: control.role === "track" && (origin < range[0] || origin > range[1]),
                targets: [{part, rect: control.track, origin, range}]};
            if (control.role !== "track") control.node.focus({preventScroll: true});
            this.#consumeGesture(event);
            if (control.role === "track") this.#drag(event);
            return;
        }
        // Ordinary plot panning uses a mouse or pen. Touch scrolling remains native.
        if (control || event.pointerType === "touch") return;
        const region = this.#region(point);
        const targets = region?.plot.viewports.filter(part => part.element.pan !== false).map(initial => {
            const part = this.#currentViewport(initial);
            return {part, rect: region.rect, origin: pointerFraction(part.dimension, part.scale.reverse, region.rect, point)};
        }).filter(({part}) => !sameWindow(part.domain, part.scale.fullDomain));
        if (targets?.length) {
            this.#gesture = {id: event.pointerId, targets, plot: region.plot.id, x: event.clientX, y: event.clientY};
            this.#capture(event.pointerId);
        }
    }

    #consumeGesture(event) {
        this.#suppressClick = true;
        this.#cancelFrame();
        this.#rememberPointer(event);
        this.#pointer = null;
        this.#setActive(null);
        this.#capture(event.pointerId);
    }

    #capture(id) {
        // A synthetic event may have no native pointer to capture.
        try {
            if (!this.#svg.hasPointerCapture(id)) this.#svg.setPointerCapture(id);
        } catch (error) {
            if (error.name !== "NotFoundError") throw error;
        }
    }

    #drag(event) {
        const gesture = this.#gesture;
        if (!gesture || gesture.id !== event.pointerId) return false;
        if (!gesture.dragged) {
            if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 4) return false;
            gesture.dragged = true;
            this.#consumeGesture(event);
        }
        const point = this.#point(event);
        if (!point) return true;
        for (const {part, rect, origin, range} of gesture.targets) {
            const now = pointerFraction(part.dimension, part.scale.reverse, rect, point), delta = now - origin;
            let value;
            if (gesture.role === "start" || gesture.role === "end") {
                const side = Number(gesture.role === "end");
                value = resizeViewport(part, side, range[side] + delta);
            } else if (range) {
                const span = range[1] - range[0];
                if (!(span > 0)) continue;
                const shift = gesture.center ? now - (range[0] + span / 2) : delta;
                value = panViewport(part, shift / span);
            } else value = panViewport(part, -delta);
            this.#queueViewport(part, value);
        }
        return true;
    }

    #compatibleGesture(previous, snapshot) {
        // Cancel on layout or topology changes that would invalidate the gesture's original coordinate frame.
        const {control, role, plot, targets} = this.#gesture;
        if (previous.context.width !== snapshot.context?.width || previous.context.height !== snapshot.context?.height) return false;
        if (control && ![...snapshot.navigators?.values() ?? []].some(candidate =>
            candidate.part.element === control && candidate.role === role && candidate.active)) return false;
        if (!control && !snapshot.regions.some(region => region.plot.id === plot)) return false;
        return targets.every(({part}) => [...snapshot.viewports?.values() ?? []].some(current =>
            current.available && current.element === part.element && current.scale.element === part.scale.element && current.dimension === part.dimension
            && current.element.enabled !== false && current.scale.reverse === part.scale.reverse && sameWindow(current.scale.fullDomain, part.scale.fullDomain)));
    }

    #endGesture(commit) {
        const gesture = this.#gesture;
        if (!gesture) return;
        this.#gesture = null;
        if (this.#svg.hasPointerCapture(gesture.id)) this.#svg.releasePointerCapture(gesture.id);
        if (commit && gesture.dragged) this.#flushViewports();
        else if (!commit) this.#cancelViewports();
    }

    #navigatorKey(event, control) {
        // Move by one category or a fraction of the full continuous domain. Shift takes a larger step.
        const {key} = event, {role} = control, part = this.#currentViewport(control.part.viewport);
        const {scale} = part, count = scale.fullDomain.length;
        const arrows = part.dimension === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowDown", "ArrowUp"];
        const direction = arrows.indexOf(key), range = viewportRange(part);
        const step = (scale.categorical ? 1 / count : 0.01) * (event.shiftKey ? 5 : 1);
        const delta = (direction === 0 ? -1 : 1) * (scale.reverse ? -1 : 1) * step;
        let value;
        if (role === "range") {
            if ((direction < 0 && key !== "Home" && key !== "End") || !(range[1] > range[0])) return false;
            const shift = key === "Home" ? -1 : key === "End" ? 1 : delta;
            value = panViewport(part, shift / (range[1] - range[0]));
        } else {
            if (direction < 0 && key !== "Home" && key !== "End") return false;
            const side = Number(role === "end");
            let next = key === "Home" ? 0 : key === "End" ? 1 : range[side] + delta;
            if (scale.type === "time" && direction >= 0) {
                const tick = 1 / (scale.fullDomain[1] - scale.fullDomain[0]);
                next = range[side] + Math.sign(delta) * Math.max(Math.abs(delta), tick);
            }
            value = resizeViewport(part, side, next);
        }
        this.#queueViewport(part, value);
        return true;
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
        const region = this.#snapshot.regions.find(region => region.interactive && (region.polar ? region.polar.contains(x, y) : contains(region.rect, x, y)));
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
        if (!snap) return region.polar ? region.polar.invert(scale, dimension, pointer) : region.project(scale, dimension === "x").invert(pointer[dimension]);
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
        const activations = Object.fromEntries(positioningDimensions.map(dimension => [dimension, new Map()]));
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
        const cssScale = region.polar ? {pointer, source: region.polar} : dimensionCssScale(pointer, tooltip.dimension);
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
        if (this.#suppressClick || this.#navigator(event.target)) {
            this.#suppressClick = false;
            return;
        }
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
        if (event.key === "Escape" && this.#gesture) {
            this.#endGesture(false);
            event.preventDefault();
            return;
        }
        const navigator = this.#navigator(event.target);
        if (navigator) {
            if (navigator.active && this.#navigatorKey(event, navigator)) event.preventDefault();
            return;
        }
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
        this.#controlFocus = null;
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
        return record ? record.items.map(item => this.#snapshot.selectionKeys?.get(item.key)).filter(Boolean) : [];
    }

    #reconcile(part) {
        // Validate programmatic addresses, or rebase an existing selection by its original row identity.
        const {element, owner, mode} = part, value = element.value;
        const record = this.#records.get(element);
        const retained = record && value === record.value;
        const eligible = item => item && (!owner || item.region.plot.element === owner);
        if (!retained && this.#snapshot.dataset == null) return;
        const candidates = retained ? record.dataVersion !== this.#snapshot.dataVersion ? [] : record.items.map(previous => {
            const item = this.#snapshot.selectionKeys?.get(previous.key);
            const eligible = item && item.serie.paint?.opacity !== 0 && (item.geometry?.anchor || item.region.plot.restricted);
            return eligible && item.row === previous.row && JSON.stringify(item.row) === previous.json ? item : null;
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
