import {commonSeriesProperties, configuration, positionField, prop, scaleName} from "../utils/chart-context.js";
import {prepareFields} from "../utils/chart-data.js";
import {pointSegmentDistance} from "../utils/chart-observations.js";
import {polarSymbol} from "../utils/chart-polar-series.js";
import {inDomain} from "../utils/chart-references.js";
import {color, fitText, fontSize, length, opacity, svgElement, svgText} from "../utils/svg.js";

function present(serie) {
    // Snapshot paints and dimensions for both the diagram and overlay.
    const {style} = serie;
    serie.thickness = length(style, "--x-chart-gauge-thickness", 14);
    serie.track = {fill: color(style, "--x-chart-gauge-track-color"), "fill-opacity": opacity(style, "--x-chart-gauge-track-opacity") ?? 0.25};
    serie.needle = {stroke: color(style, "--x-chart-gauge-needle-color"), "stroke-width": length(style, "--x-chart-gauge-needle-width", 2)};
    serie.hub = length(style, "--x-chart-gauge-hub-radius", 4);
    serie.font = fontSize(style, "--x-chart-gauge-value-font-size", "small", 14);
    serie.ink = color(style, "--x-chart-gauge-value-color");
}

function prepare(serie, context) {
    // A gauge's authored scale supplies its complete range, even without an observation.
    const {element} = serie, angle = context.scale(element.scaleAngle);
    if (!["linear", "logarithmic"].includes(angle.type) || angle.low == null || angle.high == null) {
        throw new Error("Gauge needs explicit linear or logarithmic angular boundaries.");
    }
    serie.scales = {angle};
    serie.points = prepareFields(serie, context, {value: angle}).filter(Boolean);
    if (serie.points.length > 1) throw new Error("Gauge needs at most one valid source row.");
    serie.label = element.label || serie.columnLabel(element.fieldValue);
    if (serie.points.length) serie.points[0].coordinates = {angle: serie.points[0].value};
}

function draw(serie, {group, polar, observe, context}) {
    // Derive progress, needle position and track from the same angular projection as the axis.
    const {element, points: [point], scales: {angle}, thickness, track, needle, hub, font, ink} = serie;
    const inner = Math.max(0, polar.outer - thickness);
    const background = element.track && polar.sector(0, polar.sweep, inner);
    if (background) svgElement("path", {class: "gauge-track", d: background.path, ...track}, group);
    if (!point) return;
    if (!polar.outer || !inDomain(angle, point.value)) {
        observe?.(point, null);
        return;
    }
    const projection = polar.project(angle, "angle"), start = projection.map(angle.domain[0]), offset = projection.map(point.value);
    const progress = polar.sector(Math.min(start, offset), Math.max(start, offset), inner);
    if (progress) svgElement("path", {class: "gauge-progress", d: progress.path}, group);
    const line = element.needle && needle["stroke-width"] > 0 ? polar.spoke(offset, 0, Math.max(inner, polar.outer * 0.55)) : null;
    if (line) {
        svgElement("line", {class: "gauge-needle", ...line, ...needle}, group);
        if (hub > 0) svgElement("circle", {class: "gauge-hub", cx: polar.cx, cy: polar.cy, r: Math.min(hub, polar.outer), fill: needle.stroke}, group);
    }
    if (element.showValue) {
        const label = context.formatObservationValue(angle, point.value);
        const text = fitText(label, polar.outer, value => context.measureText(value, font));
        const at = polar.at(polar.sweep / 2, polar.outer * 0.38);
        if (text) svgText(group, {class: "gauge-value", x: at.x, y: at.y, fill: ink, "font-size": font}, text);
    }

    // Treat all active geometry as one observation. The track is decoration.
    const geometry = line || progress ? {
        anchor: line ? {x: line.x2, y: line.y2} : progress.anchor,
        hit(x, y, matrix) {
            return progress?.hit(x, y) || line && pointSegmentDistance({x, y, matrix}, line) <= Math.min(2, needle["stroke-width"] / 2);
        },
        distance: line ? pointer => pointSegmentDistance(pointer, line) : null,
        indicate(target, paint) {
            progress?.indicate(target, paint);
            if (line) svgElement("line", {...line, ...paint}, target);
        }
    } : null;
    observe?.(point, geometry);
}

function legend(serie) {
    return polarSymbol(serie, "fieldValue", (group, x, y, size) => {
        svgElement("path", {class: "gauge-symbol", d: `M${x},${y + size / 4} a${size / 2},${size / 2} 0 0 1 ${size},0 M${x + size / 2},${y + size / 4} l${size / 4},${-size / 3}`}, group);
    });
}

export default {
    contract: {description: "Represents a value within an explicitly bounded angular scale.", properties: {...commonSeriesProperties,
        scaleAngle: scaleName, fieldValue: positionField, track: prop("boolean", true), needle: prop("boolean", true), showValue: prop("boolean", true)}},
    controller: configuration("series", {coordinate: "polar", gauge: true, className: "gauge", present, prepare, draw, legend})
};
