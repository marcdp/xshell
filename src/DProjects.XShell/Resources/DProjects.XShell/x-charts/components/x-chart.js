import {chartController, prop} from "../utils/chart-context.js";
import {chartModel} from "../utils/chart-model.js";
import {chartLayout, horizontalAxis} from "../utils/chart-layout.js";
import {project} from "../utils/chart-scales.js";
import {clipPlot, color, opacity, svgElement, textMeasurer} from "../utils/svg.js";

const paletteSize = 8;

function drawChart(svg, model, layout) {
    // Draw data in light DOM order, then paint plot axes and shared axes above the data.
    const defs = svgElement("defs", {}, svg);
    const axisLayer = svgElement("g", {class: "axes"});
    const projections = rect => {
        const x = new Map(), y = new Map();
        return (scale, horizontal) => {
            const map = horizontal ? x : y;
            if (!map.has(scale)) map.set(scale, horizontal ? project(scale, rect.x, rect.x + rect.width, scale.barRanges?.x)
                : project(scale, rect.y + rect.height, rect.y, scale.barRanges?.y));
            return map.get(scale);
        };
    };
    const drawAxis = (axis, rect, resolve, shared) => {
        const group = svgElement("g", {class: shared ? "axis shared-axis" : "axis", "data-position": axis.position}, axisLayer);
        axis.draw(axis, {group, rect, projection: resolve(axis.scale, horizontalAxis(axis.position))});
    };
    model.plots.forEach((plot, index) => {
        const rect = layout.rectangles[index], resolve = projections(rect);
        const plotGroup = svgElement("g", {class: "plot", "data-name": plot.element?.name || null}, svg);
        const series = svgElement("g", {class: "series", "clip-path": plot.clip ? clipPlot(defs, rect) : null}, plotGroup);
        plot.series.forEach(serie => {
            const style = getComputedStyle(serie.element);
            const group = svgElement("g", {class: `serie ${serie.className ?? ""}`, "data-palette": serie.palette, "aria-label": serie.label || null,
                color: color(style, "--x-chart-serie-color"), opacity: opacity(style)}, series);
            serie.draw(serie, {group, rect, project: resolve, style});
        });
        plot.axes.forEach(axis => drawAxis(axis, rect, resolve, false));
    });
    // Reuse the exact endpoints of an aligned plot to avoid even floating-point differences between ticks and series.
    const anchor = layout.rectangles[0], outerResolve = projections(layout.outer), anchorResolve = projections(anchor);
    model.sharedAxes.forEach(axis => {
        const horizontal = horizontalAxis(axis.position);
        const aligned = layout.rectangles.every(rect => horizontal ? rect.x === anchor.x && rect.width === anchor.width
            : rect.y === anchor.y && rect.height === anchor.height);
        drawAxis(axis, layout.outer, aligned ? anchorResolve : outerResolve, true);
    });
    svg.append(axisLayer);
}

export default {
    contract: {
        description: "Renders a DataSet using declarative plots, scales, axes and series.",
        properties: {
            value: prop("object", null, {attribute: false}), src: prop("string", ""),
            layout: prop("string", "vertical"), gap: prop("number", 12)
        },
        methods: { refresh: {description: "Schedules a redraw of the current data and composition."} },
        slots: { "": {description: "Plots, shared scales and axes, or the scales, axes and series of an implicit plot."} }
    },
    dependencies: { datasetSchema: "schema:dataset", chartStyles: "style:x-charts:/styles/charts.css" },

    controller({host, state, events, loader, bus, i18n, jsonValidator, dependencies}) {
        let svg, status, resize, observer, scheme, frame = null, width = 0, height = 0;
        let revision = 0, sourcePending = false, reloadSource = false, sourceWriting = false, sourceOwnsValue = false, sourceError = null;
        const palette = new WeakMap();
        let nextColor = 0;
        const changed = () => controller.refresh();
        const controller = {
            load() {
                // Adopt the module's stylesheet through the ordinary stylesheet loader.
                host.shadowRoot.adoptedStyleSheets = [...host.shadowRoot.adoptedStyleSheets, dependencies.chartStyles];
                // Subscribe synchronously so a new value can supersede an in-flight load before the next animation frame.
                events.on(state, "change:value", () => {
                    if (!sourceWriting) {
                        ++revision;
                        sourcePending = reloadSource = sourceOwnsValue = false;
                        sourceError = null;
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
                const slot = document.createElement("slot");
                slot.addEventListener("slotchange", changed);
                host.shadowRoot.append(svg, status, slot);
                chartController(host, changed);

                // Observe composition, local CSS attributes, ancestor theme attributes, and content-box changes.
                observer = new MutationObserver(changed);
                observer.observe(host, {childList: true, attributes: true, subtree: true});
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
                observer.disconnect();
                resize.disconnect();
                scheme.removeEventListener("change", changed);
                bus.removeEventListener("x:theme:changed", changed);
                document.fonts.removeEventListener("loadingdone", changed);
                if (frame !== null) cancelAnimationFrame(frame);
                frame = null;
                width = height = 0;
                host.shadowRoot.replaceChildren();
                svg = status = resize = observer = scheme = null;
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
                svg.replaceChildren();
                status.hidden = true;
                if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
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
                    const vertical = layout === "vertical", model = chartModel(host, dataset, vertical, element => this.paletteFor(element));
                    const context = {measureText: textMeasurer(host), locale: i18n.config.lang};
                    for (const axis of [...model.sharedAxes, ...model.plots.flatMap(plot => plot.axes)]) axis.measurement = axis.measure(axis, context);
                    const geometry = chartLayout(model, width, height, vertical, gap);
                    if (geometry) drawChart(svg, model, geometry);
                    if (sourcePending && dataset == null) this.showStatus(i18n.translate("Loading chart data…"));
                    else if (!svg.querySelector(".serie > *")) this.showStatus(i18n.translate("No chart observations."));
                } catch (error) {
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
            showStatus(message) {
                // Configuration and source errors are visible as plain text in the chart.
                status.textContent = message;
                status.hidden = false;
            }
        };
        return controller;
    }
};
