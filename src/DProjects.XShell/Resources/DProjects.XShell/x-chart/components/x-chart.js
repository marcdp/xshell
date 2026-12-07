import {polarContext} from "../utils/chart-polar.js";
import {chartController, prop} from "../utils/chart-context.js";
import {chartModel, documentOrder} from "../utils/chart-model.js";
import {chartLayout, horizontalAxis, participantRect} from "../utils/chart-layout.js";
import {project} from "../utils/chart-scales.js";
import {rangeAccommodation} from "../utils/chart-coordinator.js";
import {clipPlot, svgElement, textMeasurer} from "../utils/svg.js";
import {ChartInteraction, prepareInteraction} from "../utils/chart-interaction.js";
import {contributeObservation} from "../utils/chart-observations.js";
import {observationFormatting} from "../utils/chart-format.js";
import {legendEvent, pointEvents, selectionEvent, viewportEvent} from "../utils/chart-events.js";

const paletteSize = 8;

function assignCategoryPalette(previous, categories) {
    // Keep surviving assignments and prefer unused slots for new categories.
    const palette = new Map(), counts = Array(paletteSize).fill(0);
    for (const category of categories) {
        if (!previous?.has(category)) continue;
        const slot = previous.get(category);
        palette.set(category, slot);
        counts[slot]++;
    }
    for (const category of categories) {
        if (palette.has(category)) continue;
        const slot = counts.indexOf(Math.min(...counts));
        palette.set(category, slot);
        counts[slot]++;
    }
    return palette;
}

function projections(rect) {
    // Cache one final projection for each scale and direction in a plotting range.
    const x = new Map(), y = new Map();
    return (scale, horizontal) => {
        const map = horizontal ? x : y;
        if (!map.has(scale)) map.set(scale, horizontal ? project(scale, rect.x, rect.x + rect.width, rangeAccommodation(scale, "x"))
            : project(scale, rect.y + rect.height, rect.y, rangeAccommodation(scale, "y")));
        return map.get(scale);
    };
}

function drawChart(host, svg, model, layout, context) {
    // Allocate SVG layers centrally. Each drawing Component owns the contents of its own group.
    const defs = svgElement("defs", {}, svg);
    const names = ["background", "grid", "series", "foreground", "axes", "annotations", "layout"];
    const layers = Object.fromEntries(names.map(name => [name, svgElement("g", {"data-layer": name}, svg)]));
    Object.assign(context, observationFormatting(context.locale, context.translate));
    const plots = model.plots.map((plot, index) => {
        const rect = layout.rectangles[index], project = projections(rect);
        const polar = plot.polar ? polarContext(plot.polar, rect, plot.polarAxes, context) : null;
        const clip = plot.clip || plot.restricted || plot.graphics.length ? clipPlot(defs, rect, polar?.clip) : null;
        return {plot, rect, project, clip, polar};
    });
    const focusPaint = prepareInteraction(model, plots, host);
    if (focusPaint) {
        for (const name of ["crosshair", "selection", "focus", "tooltip"]) {
            layers[name] = svgElement("g", {"data-layer": name, class: "interaction-overlay", "aria-hidden": "true"}, svg);
        }
        for (const plot of plots.filter(plot => plot.interactive)) plot.interactionClip = plot.clip ?? clipPlot(defs, plot.rect, plot.polar?.clip);
    }

    // Keep series inside their plot groups and give all other graphics an independent plot clip.
    for (const region of plots) {
        const {plot, rect, project, clip, polar} = region;
        const plotGroup = svgElement("g", {class: "plot", "data-name": plot.element?.name || null}, layers.series);
        const series = svgElement("g", {class: "series", "clip-path": plot.clip || plot.restricted ? clip : null}, plotGroup);
        for (const serie of plot.series) {
            const group = svgElement("g", {class: `serie series-paint ${serie.className ?? ""}`, ...serie.paint, "aria-label": serie.label || null}, series);
            const observe = region.observations ? (...details) => contributeObservation(region, serie, ...details) : null;
            serie.draw(serie, {group, rect, project, polar, context, style: serie.style, observe, bounded: plot.restricted});
        }
    }
    const graphics = plots.flatMap(plot => plot.plot.graphics.map(graphic => ({...plot, graphic, element: graphic.element}))).sort(documentOrder);
    for (const {graphic, rect, project, clip, polar} of graphics) {
        const group = svgElement("g", {class: graphic.className, "clip-path": clip});
        graphic.draw(graphic, {...context, group, rect, project, polar, style: getComputedStyle(graphic.element), values: graphic.values});
        if (group.hasChildNodes()) layers[graphic.layer].append(group);
    }

    // Reuse exact aligned plot endpoints for chart-level axes to avoid floating-point differences.
    const anchor = plots[0], outerResolve = projections(layout.outer);
    const axes = plots.flatMap(({plot, rect, project}) => plot.axes.map(axis => ({axis, rect, project, element: axis.element})));
    for (const axis of anchor ? model.sharedAxes : []) {
        const horizontal = horizontalAxis(axis.position);
        const aligned = layout.rectangles.every(rect => horizontal ? rect.x === anchor.rect.x && rect.width === anchor.rect.width
            : rect.y === anchor.rect.y && rect.height === anchor.rect.height);
        axes.push({axis, rect: layout.outer, project: aligned ? anchor.project : outerResolve, shared: true, element: axis.element});
    }
    for (const {axis, rect, project, shared} of axes.sort(documentOrder)) {
        const group = svgElement("g", {class: shared ? "axis shared-axis" : "axis", "data-position": axis.position}, layers.axes);
        axis.draw(axis, {group, rect, projection: project(axis.scale, horizontalAxis(axis.position))});
    }

    for (const {plot, polar} of plots) {
        if (!polar) continue;
        plot.polarAxes.forEach((axis, i) => {
            const group = svgElement("g", {class: "polar-axis", "data-dimension": axis.dimension}, layers.axes);
            axis.draw(axis, {group, polar, measurement: polar.measured[i]});
        });
    }

    // Navigators, legends and titles share measured strips outside the plot clip.
    const legends = [], registerLegend = (node, element, entry) => legends.push({node, element, entry});
    const navigators = new Map(), registerNavigator = (node, control) => navigators.set(node, {node, ...control});
    for (const [parts, rect] of [[model.decorations, layout.outer], ...plots.map(({plot, rect}) => [plot.decorations, rect])]) {
        for (const part of parts) {
            if (!part.measurement.size) continue;
            const group = svgElement("g", {class: part.className ?? `chart-${part.kind}`, "data-position": part.position}, layers.layout);
            part.draw(part, {group, rect: participantRect(rect, part), registerLegend, registerNavigator, context});
        }
    }
    return {regions: plots, layers, legends, navigators, viewports: model.viewports, focusPaint, selections: model.selections, context};
}

export default {
    contract: {
        description: "Renders a DataSet using declarative plots, scales and graphics.",
        properties: {
            value: prop("object", null, {attribute: false}), src: prop("string", ""),
            layout: prop("string", "vertical"), gap: prop("number", 12)
        },
        events: {...pointEvents, selectionchange: selectionEvent, legendchange: legendEvent, viewportchange: viewportEvent},
        methods: { refresh: {description: "Schedules a redraw of the current data and composition."} },
        slots: { "": {description: "Plots, layout participants and graphics, with shared scales and axes or the series of an implicit plot."} }
    },
    dependencies: { datasetSchema: "schema:dataset", chartStyles: "style:x-chart:/styles/charts.css" },

    controller({host, state, events, loader, bus, i18n, jsonValidator, dependencies}) {
        let svg, status, resize, observer, scheme, interaction, frame = null, width = 0, height = 0, dataVersion = 0;
        let revision = 0, sourcePending = false, reloadSource = false, sourceWriting = false, sourceOwnsValue = false, sourceError = null;
        const palette = new WeakMap(), categoryPalettes = new WeakMap();
        const identities = new WeakMap(), selections = new WeakMap(), viewportHistory = new WeakMap();
        let nextIdentity = 0;
        const identityFor = element => {
            if (!identities.has(element)) identities.set(element, ++nextIdentity);
            return identities.get(element);
        };
        let nextColor = 0;
        const changed = () => controller.refresh();
        const controller = {
            load() {
                // Adopt the module's stylesheet through the ordinary stylesheet loader.
                host.shadowRoot.adoptedStyleSheets = [...host.shadowRoot.adoptedStyleSheets, dependencies.chartStyles];
                // Subscribe synchronously so a new value can supersede an in-flight load before the next animation frame.
                events.on(state, "change:value", () => {
                    ++dataVersion;
                    if (!sourceWriting) {
                        ++revision;
                        sourcePending = reloadSource = sourceOwnsValue = false;
                        sourceError = null;
                    }
                    // Clear identities tied to the previous snapshot, even if the chart has no drawable area.
                    interaction?.suspend();
                    for (const element of host.querySelectorAll("x-chart-selection")) {
                        const record = selections.get(element);
                        if (element.closest("x-chart") === host && record?.items.length && element.value === record.value) {
                            selections.delete(element);
                            element.value = [];
                        }
                    }
                    this.refresh();
                });
                events.on(state, "change:src", () => {
                    reloadSource = true;
                    this.loadSource();
                });
                events.on(state, ["change:layout", "change:gap"], changed);
            },
            mount() {
                // Own one SVG and keep configuration children in the flattened tree without displaying them.
                svg = svgElement("svg", {role: "img", "aria-label": i18n.translate("Chart")});
                status = document.createElement("div");
                status.setAttribute("role", "status");
                status.hidden = true;
                const announcement = document.createElement("div");
                announcement.className = "chart-announcement";
                announcement.setAttribute("aria-live", "polite");
                announcement.setAttribute("aria-atomic", "true");
                const instructions = document.createElement("div");
                instructions.className = "chart-announcement";
                instructions.id = "x-chart-keyboard";
                instructions.hidden = true;
                instructions.textContent = i18n.translate("Use the arrow keys to browse observations. Press Enter or Space to activate and Escape to clear.");
                const slot = document.createElement("slot");
                slot.addEventListener("slotchange", changed);
                host.shadowRoot.append(svg, status, announcement, instructions, slot);
                interaction = new ChartInteraction(host, svg, announcement, instructions, selections, viewportHistory);
                chartController(host, {refresh: changed, selectionChanged: element => interaction.selectionChanged(element)});

                // Observe composition, local CSS attributes, ancestor theme attributes, and content-box changes.
                observer = new MutationObserver(changed);
                observer.observe(host, {childList: true, attributes: true, characterData: true, subtree: true});
                for (let ancestor = host.parentNode; ancestor; ancestor = ancestor.parentNode ?? ancestor.host) {
                    if (ancestor.nodeType === 1) observer.observe(ancestor, {attributes: true});
                }
                resize = new ResizeObserver(([entry]) => {
                    ({width, height} = entry.contentRect);
                    this.refresh();
                });
                resize.observe(host);
                scheme = matchMedia("(prefers-color-scheme: dark)");
                scheme.addEventListener("change", changed);
                bus.addEventListener("x:theme:changed", changed);
                document.fonts.addEventListener("loadingdone", changed);
                if (reloadSource) this.loadSource();
                this.refresh();
            },
            unmount() {
                // Invalidate pending results and resume an unfinished load on reconnection.
                ++revision;
                reloadSource ||= sourcePending;
                sourcePending = false;
                chartController(host, null);
                interaction.dispose();
                observer.disconnect();
                resize.disconnect();
                scheme.removeEventListener("change", changed);
                bus.removeEventListener("x:theme:changed", changed);
                document.fonts.removeEventListener("loadingdone", changed);
                if (frame !== null) cancelAnimationFrame(frame);
                frame = null;
                width = height = 0;
                host.shadowRoot.replaceChildren();
                svg = status = resize = observer = scheme = interaction = null;
            },
            async loadSource() {
                // A disconnected chart defers I/O. Ignore late results after a new source or direct assignment.
                if (!svg) return;
                const ticket = ++revision;
                const src = state.src;
                reloadSource = false;
                sourcePending = Boolean(src);
                sourceError = null;
                if (sourceOwnsValue) {
                    sourceWriting = true;
                    state.value = null;
                    sourceWriting = sourceOwnsValue = false;
                }
                this.refresh();
                if (!src) return;
                try {
                    const value = await loader.load(src);
                    if (ticket !== revision) return;
                    sourceWriting = sourceOwnsValue = true;
                    state.value = value;
                } catch {
                    if (ticket === revision) sourceError = i18n.translate("Could not load chart DataSet.");
                } finally {
                    if (ticket === revision) {
                        sourceWriting = sourcePending = false;
                        this.refresh();
                    }
                }
            },
            refresh() {
                // Coalesce updates while allowing stylesheet edits and in-place data edits to be refreshed explicitly.
                if (!svg || frame !== null) return;
                frame = requestAnimationFrame(() => {
                    frame = null;
                    this.draw();
                });
            },
            draw() {
                // Rebuild private geometry from the current configuration; never change the input DataSet.
                const focusedLegend = interaction.captureFocus();
                svg.replaceChildren();
                status.hidden = true;
                if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return interaction.suspend();
                svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
                try {
                    const layout = state.layout ?? "vertical", gap = state.gap ?? 12;
                    if (!["vertical", "horizontal"].includes(layout)) throw new Error(`Unsupported chart layout '${layout}'.`);
                    if (!Number.isFinite(gap) || gap < 0) throw new Error("Chart gap must be a non-negative number.");
                    if (sourceError) throw new Error(sourceError);
                    const dataset = state.value;
                    if (dataset != null && !jsonValidator.validate(dataset, dependencies.datasetSchema).valid) throw new Error("Invalid chart DataSet structure.");
                    for (const table of dataset?.tables ?? []) {
                        if (table.columns && new Set(table.columns.map(column => column.name)).size !== table.columns.length) {
                            throw new Error(`Duplicate column name in DataSet table '${table.name}'.`);
                        }
                    }
                    if (dataset && new Set(dataset.tables.map(table => table.name)).size !== dataset.tables.length) throw new Error("Duplicate DataSet table name.");
                    const vertical = layout === "vertical", model = chartModel(host, dataset, vertical, element => this.paletteFor(element), identityFor,
                        (element, categories) => this.categoryPaletteFor(element, categories), viewportHistory);
                    const context = {measureText: textMeasurer(host), locale: i18n.config.lang, width, height,
                        translate: text => i18n.translate(text)};
                    for (const axis of [...model.sharedAxes, ...model.plots.flatMap(plot => plot.axes)]) axis.measurement = axis.measure(axis, context);
                    const geometry = chartLayout(model, width, height, vertical, gap, context);
                    if (geometry) interaction.update({...drawChart(host, svg, model, geometry, context), dataset, dataVersion}, focusedLegend);
                    else if (!model.plots.length) interaction.update({regions: [], layers: {}, legends: [], selections: model.selections, dataset, dataVersion});
                    else interaction.suspend();
                    if (sourcePending && dataset == null) this.showStatus(i18n.translate("Loading chart data…"));
                    else if (!svg.querySelector(".serie > *")) this.showStatus(i18n.translate("No chart observations."));
                } catch (error) {
                    interaction.suspend();
                    svg.replaceChildren();
                    this.showStatus(error.message);
                }
            },
            paletteFor(element) {
                // Keep identity chart-local and let discarded elements be collected.
                if (!palette.has(element)) {
                    palette.set(element, nextColor);
                    nextColor = (nextColor + 1) % paletteSize;
                }
                return palette.get(element);
            },
            categoryPaletteFor(element, categories) {
                // A missing snapshot during loading leaves the current palette assignments intact.
                const next = assignCategoryPalette(categoryPalettes.get(element), categories);
                categoryPalettes.set(element, next);
                return next;
            },
            showStatus(message) {
                // Configuration and source errors are visible as plain text in the chart.
                status.textContent = message;
                status.hidden = false;
            }
        };
        return controller;
    }
};
