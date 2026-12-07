import {project} from "./chart-scales.js";
import {color} from "./svg.js";

export function heatmapColors(style) {
    // Resolve validated CSS colors to RGBA in the browser, including alpha and wide-gamut inputs.
    const scheme = style.colorScheme ?? "";
    const dark = scheme.includes("dark") && (!scheme.includes("light") || matchMedia("(prefers-color-scheme: dark)").matches);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", {willReadFrequently: true});
    return ["low", "high"].map((end, i) => {
        const fallback = dark ? ["#202e45", "#85c1ff"][i] : ["#e6effc", "#174c96"][i];
        let value = color(style, `--x-chart-heatmap-${end}-color`) ?? fallback;
        if (value.toLowerCase() === "currentcolor") value = style.color;
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = fallback;
        context.fillStyle = value;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data];
    });
}

export function colorDomain(values, min, max) {
    // Calculate both automatic extrema in one pass over the eligible full series.
    if ([min, max].some(value => value != null && !Number.isFinite(value)) || min != null && max != null && min > max) {
        throw new Error("Heatmap color boundaries must be finite and ascending.");
    }
    let low = Infinity, high = -Infinity;
    for (const value of values) {
        low = Math.min(low, value);
        high = Math.max(high, value);
    }
    if (low === Infinity) return null;
    return [min ?? Math.min(low, max ?? Infinity), max ?? Math.max(high, min ?? -Infinity)];
}

export function colorMapping(domain, [low, high]) {
    // Project in scale units so clamping and interpolation stay finite at extreme data magnitudes.
    const axis = domain?.[0] !== domain?.[1] ? project({type: "linear", domain}, 0, 1) : null;
    return value => {
        const t = axis ? axis.map(Math.max(domain[0], Math.min(domain[1], value))) : 0.5;
        const [r, g, b, a] = low.map((channel, i) => Math.round(channel + (high[i] - channel) * t));
        return `rgba(${r},${g},${b},${a / 255})`;
    };
}
