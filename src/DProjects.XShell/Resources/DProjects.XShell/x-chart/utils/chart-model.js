import {choice, configurations, dimensions, polarDimensions} from "./chart-context.js";
import {calculateDomain, scaleDefinition, tickValues} from "./chart-scales.js";
import {coordinateRanges, coordinateSeries} from "./chart-coordinator.js";
import {bindField, selectTable} from "./chart-data.js";
import {horizontalAxis} from "./chart-layout.js";
import {color, opacity} from "./svg.js";
import {polarSettings} from "./chart-polar.js";
import {prepareViewport} from "./chart-viewport.js";

export function documentOrder(a, b) {
    return a.element === b.element ? 0 : a.element.compareDocumentPosition(b.element) & 4 ? -1 : 1;
}

export function chartModel(chart, dataset, vertical, paletteFor, identityFor, categoryPaletteFor, viewportHistory) {
    // Discover immediate children and reject nested or ambiguous composition.
    const root = discover(chart);
    if (root.plot.length && root.series.length) throw new Error("Put all series inside plots when using explicit plots.");
    if (root.plot.length && root.graphic.some(element => configurations.get(element).plotOnly)) {
        throw new Error("Put chart annotations inside a plot when using explicit plots.");
    }
    uniqueNames(root.plot, "plot");
    const shared = scales(root.scale);
    const rootInteraction = interactionParts(root, shared);
    const plots = [], selections = rootInteraction.selection ? [rootInteraction.selection] : [];
    const viewports = new Map(), allScales = [...shared.values()], hiddenScales = new Set(), hiddenSeries = [];
    registerViewports(root.viewport, shared, null, viewports);
    for (const element of root.plot.length ? root.plot : [null]) {
        const parts = element ? discover(element) : {...root, scale: [], axis: [], polarAxis: [], title: [], legend: [], colorLegend: [], navigator: [], viewport: [], graphic: [], tooltip: [], crosshair: [], selection: []};
        if (parts.plot.length) throw new Error("Plots must be direct children of the chart.");
        const local = scales(parts.scale, shared);
        uniqueNames(parts.series, "series");
        const coordinate = plotCoordinate(element, parts, root), weight = element?.weight ?? 1;
        if (!Number.isFinite(weight) || weight <= 0) throw new Error("Plot weight must be a positive number.");
        // Give hidden series an identity in the same order as initially visible series.
        parts.series.forEach(paletteFor);
        parts.series.forEach(identityFor);
        const scope = coordinate !== "none" ? new Map([...shared, ...local]) : new Map();
        const interaction = interactionParts(parts, scope);
        const gauge = parts.series.find(serie => configurations.get(serie).gauge);
        if (gauge && scope.has(gauge.scaleAngle)) scope.get(gauge.scaleAngle).gauge = true;
        const identity = element ? identityFor(element) : 0;
        const id = scopedId(element, root.plot, "plot", identity);
        allScales.push(...local.values());
        registerViewports(parts.viewport, scope, id, viewports);
        if (interaction.selection) {
            if (rootInteraction.selection) throw new Error("Chart and plot selections cannot be combined.");
            interaction.selection.owner = element;
            selections.push(interaction.selection);
        }
        const polar = coordinate === "polar" ? polarSettings(element) : null;
        if (element?.visible === false) {
            for (const serie of parts.series) hiddenSeries.push({element: serie, ...configurations.get(serie)});
            // Keep owners registered, but track which automatic domains may have lost their contributors.
            for (const scale of local.values()) hiddenScales.add(scale);
            for (const consumer of [...parts.series, ...parts.axis, ...parts.graphic, ...parts.viewport]) {
                for (const name of [consumer.scaleX, consumer.scaleY, consumer.scale]) {
                    if (scope.has(name)) hiddenScales.add(scope.get(name));
                }
            }
            continue;
        }
        const table = selectTable(dataset, element?.table);
        const axes = parts.axis.filter(axis => axis.visible).map(axis => prepareAxis(axis, scope));
        const presentations = parts.series.map(serie => {
            const prepared = prepareSeries(serie, scope, dataset, table, paletteFor(serie), categoryPaletteFor);
            prepared.identity = identityFor(serie);
            prepared.id = scopedId(serie, parts.series, "series", prepared.identity);
            return prepared;
        });
        const series = presentations.filter(serie => !serie.hidden);
        const polarAxes = prepareGraphics(parts.polarAxis, scope);
        const localGraphics = prepareGraphics(parts.graphic, scope);
        const positionConsumers = [...axes, ...polarAxes, ...localGraphics, ...interaction.crosshairs, interaction.tooltip];
        for (const consumer of positionConsumers) validateConsumer(consumer, coordinate, gauge);
        for (const serie of series) {
            for (const [dimension, scale] of Object.entries(serie.scales)) {
                registerRole(scale, dimension);
            }
        }
        coordinateSeries(series);
        plots.push({element, id, coordinate, polar, interaction, weight, clip: element?.clip ?? true, scope,
            axes, localAxes: [...axes], polarAxes, localPolarAxes: [...polarAxes], localGraphics, series, presentations, parts});
    }

    // Shared axes require a common range, or belong to one participating plot.
    const sharedAxes = [], chartAxes = root.axis.filter(axis => axis.visible).map(axis => prepareAxis(axis, shared));
    const chartPolarAxes = prepareGraphics(root.polarAxis, shared);
    const chartGraphics = prepareGraphics(root.graphic, shared);
    const sharedConsumers = [...chartAxes, ...chartPolarAxes, ...chartGraphics, ...rootInteraction.crosshairs, rootInteraction.tooltip];
    for (const part of sharedConsumers) {
        if (part && consumerCoordinate(part) === "polar" && (part.scale || part.kind === "graphic")
            && !root.plot.some(element => element.coordinate === "polar")) throw new Error("Polar scale consumers require an explicit polar plot.");
        validateConsumer(part);
    }
    for (const axis of chartAxes) {
        const users = plots.filter(plot => usesScale(plot, axis));
        if (!users.length && plots.some(plot => plot.coordinate !== "cartesian")) continue;
        if ((axis.dimension === "x") !== vertical && plots.length > 1) {
            if (users.length !== 1) throw new Error(`Chart axis '${axis.scale.name}' has no common range across these plots.`);
            users[0].axes.push(axis);
        } else {
            sharedAxes.push(axis);
        }
    }
    for (const scale of allScales) {
        const domain = calculateDomain(scale);
        if (scale.role === "radius" && scale.type === "linear") {
            if (scale.low < 0 || scale.high < 0) throw new Error(`Radial scale '${scale.name}' needs nonnegative boundaries.`);
            domain[0] = Math.max(0, domain[0]);
            if (domain[1] <= domain[0]) throw new Error(`Radial scale '${scale.name}' needs a positive span.`);
        }
        if (scale.role === "angle" && scale.type === "logarithmic" && !scale.gauge) {
            throw new Error("Logarithmic angular scales require a gauge.");
        }
        scale.domain = scale.fullDomain = domain;
    }
    for (const part of viewports.values()) {
        const {scale} = part;
        const explicit = scale.explicit != null || scale.low != null && scale.high != null;
        const available = explicit || dataset != null && (!hiddenScales.has(scale) || scale.values.size > 0);
        prepareViewport(part, viewportHistory, available);
    }
    coordinateRanges(plots);

    // Resolve shared graphics against actual dimension usage and keep tick arrays shared with axes.
    for (const graphic of [...chartGraphics, ...plots.flatMap(plot => plot.localGraphics)]) graphic.prepareTicks?.(graphic);
    for (const axis of [...chartAxes, ...chartPolarAxes, ...plots.flatMap(plot => [...plot.localAxes, ...plot.localPolarAxes])]) {
        axis.values = tickValues(axis.scale, axis.element.tickCount, axis.element.tickInterval);
    }
    for (const plot of plots) {
        const compatible = part => plot.coordinate === consumerCoordinate(part);
        const sharedGraphics = chartGraphics.filter(graphic => compatible(graphic) && (!plot.element || usesScale(plot, graphic)
            || (plots.length === 1 && chartAxes.some(axis => axis.scale === graphic.scale && axis.dimension === graphic.dimension))));
        plot.polarAxes.push(...chartPolarAxes.filter(axis => compatible(axis) && usesScale(plot, axis)));
        plot.graphics = [...plot.localGraphics, ...sharedGraphics].sort(documentOrder)
            .map(graphic => {
                if (graphic.angleScale && (!plot.polar?.full || (dataset != null || graphic.angleScale.explicit != null) && graphic.angleScale.domain.length < 3)) {
                    throw new Error("Polygonal polar grid needs a full sweep and at least three angular positions.");
                }
                const local = plot.polar ? plot.localPolarAxes : plot.localAxes;
                return {...graphic, values: graphic.ticks?.(graphic, local, plot.polar ? chartPolarAxes : chartAxes)};
            });
        plot.axes.sort(documentOrder);
        plot.polarAxes.sort(documentOrder);
        plot.entries = legendEntries(plot);
        plot.decorations = layoutParts(plot.parts, plot.scope, plot.presentations);
        const participants = [...viewports.values()].filter(part => usesScale(plot, part)
            || chartAxes.some(axis => axis.scale === part.scale && axis.dimension === part.dimension && !plot.element)
            || plot.graphics.some(graphic => graphic.scale === part.scale && graphic.dimension === part.dimension));
        plot.viewports = participants.filter(({element, available}) => available && element.enabled !== false
            && (element.pan !== false || element.zoom !== false && element.wheel === true));
        plot.restricted = plot.coordinate === "cartesian" && (plot.series.some(serie => Object.values(serie.scales).some(scale => scale.viewport?.restricted))
            || plot.axes.some(axis => axis.scale.viewport?.restricted) || participants.some(part => part.restricted));
        if (dimensions.some(dimension => plot.viewports.filter(part => part.dimension === dimension).length > 1)) {
            throw new Error("A plot can navigate only one viewport per dimension.");
        }
    }
    const decorations = layoutParts(root, shared, plots.flatMap(plot => plot.presentations), hiddenSeries);
    const entries = plots.flatMap(plot => plot.entries);
    for (const participant of decorations) participant.entries = entries;
    for (const plot of plots) for (const participant of plot.decorations) participant.entries = plot.entries;
    return {plots, sharedAxes, decorations, interaction: rootInteraction, selections, viewports};
}

function plotCoordinate(element, parts, root) {
    // Infer only an implicit plot. An authored plot always uses its declared coordinate system.
    const required = new Set(parts.series.map(serie => configurations.get(serie).coordinate ?? "cartesian"));
    if (!element && required.size > 1) throw new Error("An implicit chart cannot mix Cartesian and non-Cartesian series.");
    const coordinate = element ? choice(element, "coordinate", ["cartesian", "polar", "none"], "cartesian") : [...required][0] ?? "cartesian";
    if ([...required].some(value => value !== coordinate)) throw new Error(`A series is incompatible with plot coordinate '${coordinate}'.`);
    if (coordinate === "polar") {
        if (!element) throw new Error("Polar series require an explicit coordinate=polar plot.");
        if (parts.axis.length || parts.viewport.length || parts.navigator.length) throw new Error("Polar plots do not support Cartesian axes, viewports or navigators.");
        if (parts.series.some(serie => configurations.get(serie).gauge)
            && (parts.series.length !== 1 || (element.sweepAngle ?? 360) >= 360)) {
            throw new Error("A gauge requires a partial sweep and must be the only series in its plot.");
        }
    } else if (parts.polarAxis.length) {
        throw new Error("Polar axes require a polar plot.");
    }
    if (coordinate === "none") {
        if (parts.series.length > 1) throw new Error("Only one independent-layout series is allowed in a coordinate-independent plot.");
        const {scale, axis, graphic, crosshair, tooltip, viewport, navigator} = element ? parts : root;
        if (scale.length || axis.length || graphic.length || crosshair.length || viewport.length || navigator.length || tooltip.some(element => element.mode === "scale")) {
            throw new Error("A coordinate-independent plot cannot contain scales or positional scale consumers.");
        }
    }
    return coordinate;
}

export function usesScale(plot, {scale, dimension}) {
    return plot.series.some(serie => serie.scales[dimension] === scale)
        || plot.axes.some(axis => axis.scale === scale && axis.dimension === dimension)
        || plot.polar && [...plot.localPolarAxes, ...plot.localGraphics, ...plot.interaction.crosshairs, plot.interaction.tooltip]
            .some(part => part?.scale === scale && part.dimension === dimension);
}

function consumerCoordinate(part) {
    return part.coordinate ?? (polarDimensions.includes(part.dimension) ? "polar" : "cartesian");
}

function validateConsumer(part, coordinate, gauge) {
    // Consumers keep each scale's positional role unambiguous across plot scopes.
    if (!part) return;
    if (coordinate && (part.scale || part.kind === "graphic" || part.kind === "polarAxis") && consumerCoordinate(part) !== coordinate) {
        throw new Error(`<${part.element.localName}> is incompatible with plot coordinate '${coordinate}'.`);
    }
    if (gauge && part.dimension === "radius") throw new Error("Gauge plots cannot have a radial scale consumer.");
    if (part.scale) registerRole(part.scale, part.dimension);
    if (part.angleScale) registerRole(part.angleScale, "angle");
    if (part.x) registerRole(part.x, "x");
    if (part.y) registerRole(part.y, "y");
}

function registerRole(scale, dimension) {
    const role = polarDimensions.includes(dimension) ? dimension : "cartesian";
    if (scale.role && scale.role !== role) throw new Error(`Scale '${scale.name}' has incompatible positional roles: ${scale.role} and ${role}.`);
    const supported = role === "angle" ? ["point", "band", "linear", "time", "logarithmic"] : ["linear", "logarithmic"];
    if (role !== "cartesian" && !supported.includes(scale.type)) throw new Error(`Unsupported ${role} scale type '${scale.type}'.`);
    scale.role = role;
}

function interactionParts(parts, scope) {
    // Visible tooltips compete for the overlay. Selection ownership applies to the whole scope.
    const tooltips = parts.tooltip.filter(element => element.visible !== false);
    if (tooltips.length > 1) throw new Error("Only one chart tooltip may be visible per scope.");
    if (parts.selection.length > 1) throw new Error("Only one chart selection is allowed per scope.");
    const prepare = element => {
        const part = {element, ...configurations.get(element)};
        part.prepare(part, name => scaleReference(scope, name, element));
        return part;
    };
    return {tooltip: tooltips.length ? prepare(tooltips[0]) : null,
        crosshairs: parts.crosshair.filter(element => element.visible !== false).map(prepare),
        selection: parts.selection.length ? prepare(parts.selection[0]) : null};
}

function scopedId(element, siblings, kind, identity) {
    // Preserve authored names and reserve a unique generated address for an unnamed Component.
    if (element?.name) return element.name;
    let id = "@" + kind + "-" + identity;
    while (siblings.some(sibling => sibling.name === id)) id += "~";
    return id;
}

function registerViewports(elements, scope, plot, viewports) {
    // Shared references resolve to the same scale object even when their owners are in different plots.
    for (const element of elements) {
        const scale = scaleReference(scope, element.scale, element);
        if (viewports.has(scale)) throw new Error(`Duplicate viewport for scale '${scale.name}'.`);
        const dimension = choice(element, "dimension", dimensions);
        registerRole(scale, dimension);
        viewports.set(scale, {element, scale, plot, dimension});
    }
}

function layoutParts(parts, scope, presentations, hiddenSeries = []) {
    // Reserve room from the data outward in axis, navigator, color legend, legend, title order.
    return [...parts.navigator, ...parts.colorLegend, ...parts.legend, ...parts.title].filter(element => element.visible !== false).map(element => {
        const protocol = configurations.get(element);
        const part = {...protocol, element, position: choice(element, "position", protocol.positions, protocol.position)};
        if (part.kind === "navigator") {
            const scale = scaleReference(scope, element.scale, element), dimension = choice(element, "dimension", dimensions);
            if (scale.viewport?.dimension !== dimension) throw new Error(`Navigator '${scale.name}' needs a viewport in dimension '${dimension}'.`);
            if (horizontalAxis(part.position) !== (dimension === "x")) throw new Error("Navigator position must match its dimension.");
            Object.assign(part, {dimension, viewport: scale.viewport});
        } else if (part.kind === "colorLegend") {
            // Hidden plot membership still counts when validating unambiguous chart-level names.
            const matches = [...presentations, ...hiddenSeries].filter(serie => element.series && serie.element.name === element.series);
            const target = matches[0];
            if (matches.length > 1 || !target?.colorEncoded) throw new Error(`Color legend needs an unambiguous color-encoded series '${element.series}'.`);
            part.presentation = target.colorPresentation;
        }
        return part;
    });
}

function prepareGraphics(elements, scope) {
    // Scale consumers resolve configuration without access to the data preparation pipeline.
    return elements.filter(element => element.visible !== false).map(element => {
        const graphic = {element, ...configurations.get(element)};
        graphic.prepare(graphic, name => scaleReference(scope, name, element));
        return graphic;
    });
}

function legendEntries(plot) {
    // Share each series' resolved paint with every symbol it provides.
    return plot.presentations.flatMap(serie => {
        serie.legendEntries = (serie.legend?.(serie) ?? []).map((entry, index) => ({...entry, index,
            plot, serie, hidden: serie.hidden || entry.hidden, paint: entry.paint ?? serie.paint}));
        return serie.legendEntries.filter(entry => entry.label?.trim());
    });
}

function discover(parent) {
    // Report unregistered children now. Their eventual mount schedules a fresh discovery pass.
    const parts = {plot: [], scale: [], axis: [], polarAxis: [], series: [], title: [], legend: [], colorLegend: [], graphic: [], tooltip: [], crosshair: [], selection: [], viewport: [], navigator: []};
    for (const child of parent.children) {
        const configuration = configurations.get(child);
        if (!configuration || !Object.hasOwn(parts, configuration.kind)) throw new Error(`Unexpected <${child.localName}> in <${parent.localName}>.`);
        parts[configuration.kind].push(child);
    }
    return parts;
}

function uniqueNames(elements, kind) {
    const names = new Set();
    for (const {name} of elements) {
        if (!name) continue;
        if (names.has(name)) throw new Error(`Duplicate ${kind} name '${name}'.`);
        names.add(name);
    }
}

function scales(elements, shared = new Map()) {
    const scope = new Map();
    for (const element of elements) {
        const {name} = element;
        if (typeof name !== "string" || !name.trim()) throw new Error("Every chart scale needs a name.");
        if (scope.has(name) || shared.has(name)) throw new Error(`Duplicate or shadowed scale '${name}'.`);
        scope.set(name, {...scaleDefinition(element), element});
    }
    return scope;
}

function scaleReference(scope, name, consumer) {
    if (!scope.has(name)) throw new Error(`Unknown chart scale '${name || "(missing)"}'${consumer ? ` on <${consumer.localName}>` : ""}.`);
    return scope.get(name);
}

function prepareAxis(element, scope) {
    const position = element.position ?? "left";
    if (!["top", "bottom", "left", "right"].includes(position)) throw new Error(`Unsupported axis position '${position}'.`);
    return {element, position, dimension: horizontalAxis(position) ? "x" : "y", scale: scaleReference(scope, element.scale), ...configurations.get(element)};
}

function prepareSeries(element, scope, dataset, defaultTable, palette, categoryPaletteFor) {
    // Hidden series resolve presentation and column labels without validating bindings or preparing observations.
    const hidden = element.visible === false;
    const table = element.table ? (hidden ? dataset?.tables.find(table => table.name === element.table) : selectTable(dataset, element.table)) : defaultTable;
    const style = getComputedStyle(element);
    const paint = {"data-palette": palette, color: color(style, "--x-chart-serie-color"), opacity: opacity(style)};
    const columnLabel = field => table?.columns?.find(column => column.name === field)?.label || field || element.name;
    const serie = {element, table, scales: {}, label: element.label || (hidden ? "" : element.name), hidden, style, paint, columnLabel, ...configurations.get(element)};
    if (typeof serie.draw !== "function") throw new Error(`Chart series <${element.localName}> has no drawing implementation.`);
    serie.present?.(serie);
    if (!hidden || serie.prepareHidden) serie.prepare?.(serie, {dataset, rows: table?.rows ?? [], scale: name => scaleReference(scope, name),
        bind: (field, scale) => bindField(table, field, scale), categoryPalette: categories => categoryPaletteFor(element, categories)});
    return serie;
}
