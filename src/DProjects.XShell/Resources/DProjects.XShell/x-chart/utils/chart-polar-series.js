import {commonSeriesProperties, positionField, scaleName} from "./chart-context.js";
import {prepareFields} from "./chart-data.js";
import {inDomain} from "./chart-references.js";

export const polarSeriesProperties = {...commonSeriesProperties, scaleAngle: scaleName, scaleRadius: scaleName,
    fieldAngle: positionField, fieldRadius: positionField};

export function preparePolar(serie, context, angleTypes, radiusTypes, {unique = false, zero = false} = {}) {
    // Bind only the resolved positioning dimensions while retaining missing categorical positions.
    const {element} = serie, angle = context.scale(element.scaleAngle), radius = context.scale(element.scaleRadius);
    if (!angleTypes.includes(angle.type) || !radiusTypes.includes(radius.type)) {
        throw new Error(`<${element.localName}> needs an angular scale of type ${angleTypes.join(", ")} and radial scale of type ${radiusTypes.join(", ")}.`);
    }
    serie.scales = {angle, radius};
    serie.label = element.label || serie.columnLabel(element.fieldRadius);
    const seen = new Set();
    serie.points = prepareFields(serie, context, {angle, radius}, {keepMissing: true}).filter(point => {
        if (!point || point.angle == null) return false;
        if (unique && seen.has(point.angle)) throw new Error(`Duplicate angular position in <${element.localName}> at row ${point.rowIndex}.`);
        seen.add(point.angle);
        if (angle.categorical || point.radius != null) angle.values.add(point.angle);
        if (point.radius == null) return false;
        if (point.radius < 0) throw new Error(`Negative radial value in row ${point.rowIndex} of <${element.localName}>.`);
        radius.values.add(point.radius);
        if (zero) radius.values.add(0);
        return true;
    });
}

export function polarPosition(serie, polar, point) {
    // Out-of-domain source rows remain available to scale consumers without artificial geometry.
    const {angle, radius} = serie.scales;
    if (!(polar.outer > 0) || !inDomain(angle, point.angle) || !inDomain(radius, point.radius)) return null;
    const {x, y} = polar.at(polar.project(angle, "angle").map(point.angle), polar.project(radius, "radius").map(point.radius));
    return {cx: x, cy: y};
}

export function polarSymbol(serie, field, symbol) {
    return [{label: serie.label || serie.columnLabel(serie.element[field]), symbol}];
}

