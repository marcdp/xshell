import {svgElement} from "./svg.js";

const namespace = "http://www.w3.org/2000/svg";
const svgType = "image/svg+xml", pngType = "image/png";
const maxSide = 8192, maxPixels = 16_777_216;
const geometry = {
    g: [], rect: ["x", "y", "width", "height", "rx", "ry"], circle: ["cx", "cy", "r"],
    line: ["x1", "x2", "y1", "y2"], path: ["d"], polygon: ["points"], text: ["x", "y", "dx", "dy"]
};
const inherited = ["color", "fill", "fill-opacity", "fill-rule", "stroke", "stroke-opacity", "stroke-width", "stroke-linecap",
    "stroke-linejoin", "stroke-miterlimit", "stroke-dasharray", "stroke-dashoffset", "font-family", "font-size", "font-weight",
    "font-style", "text-anchor", "visibility", "direction"];
const defaults = {"opacity": "1", "dominant-baseline": "auto", "text-decoration": "none", "vector-effect": "none", "paint-order": "normal"};
const numeric = /^[+\-\d.eE,\s]+$/u, path = /^[MmZzLlHhVvCcSsQqTtAa+\-\d.eE,\s]+$/u;
const transforms = /^(?:(?:matrix|translate|scale|rotate|skewX|skewY)\([+\-\d.eE,\s]+\)\s*)+$/u;
const localClip = /^url\(\s*["']?#(x-chart-clip-\d+)["']?\s*\)$/u;
const overlay = new Set(["tooltip", "crosshair", "focus", "selection"]);

function xmlText(value) {
    // XML 1.0 does not permit these controls, noncharacters or unmatched surrogate code units.
    return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/gu, "\uFFFD");
}

function safeColor(value) {
    // Snapshot computed colors and accept only direct color syntax, never a paint server or substitution.
    return /^(?:[a-z]+|#[a-f\d]{3,8}|(?:rgba?|hsla?|hwb|(?:ok)?l(?:ab|ch)|color)\([a-z\d .,%+/\-]+\))$/iu.test(value)
        && !/\b(?:currentcolor|inherit|initial|unset|revert|revert-layer)\b/iu.test(value) && CSS.supports("color", value);
}

export function exportOptions(options, raster) {
    // Validate before allocating an image, following the public defaults for omitted values.
    if (options === undefined) options = {};
    if (options === null || typeof options !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(options))) {
        throw new TypeError("Chart export options must be a plain object.");
    }
    const supported = raster ? ["background", "includeSelection", "pixelRatio"] : ["background", "includeSelection"];
    if (Reflect.ownKeys(options).some(key => !supported.includes(key))) throw new TypeError("Unsupported chart export option.");
    let {background = null, includeSelection = false, pixelRatio = 1} = options;
    if (typeof includeSelection !== "boolean") throw new TypeError("Chart export includeSelection must be a boolean.");
    if (!Number.isFinite(pixelRatio) || pixelRatio <= 0) throw new RangeError("Chart export pixelRatio must be a finite positive number.");
    if (background !== null) {
        if (typeof background !== "string" || background.length > 256 || !safeColor(background.trim())) {
            throw new TypeError("Chart export background must be null or a solid CSS color.");
        }
        // Resolve context-dependent named colors and reject alpha with a one-pixel, detached surface.
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 1;
        try {
            const context = canvas.getContext("2d", {willReadFrequently: true});
            if (!context) throw new Error("Could not validate the chart export background.");
            context.fillStyle = background.trim();
            background = context.fillStyle;
            context.fillRect(0, 0, 1, 1);
            if (context.getImageData(0, 0, 1, 1).data[3] !== 255 || /^rgba\(/iu.test(background)
                || (/\//u.test(background) && !/\/\s*1(?:\.0+)?\)$/u.test(background))) {
                throw new TypeError("Chart export background must be opaque; use null for transparency.");
            }
        } finally {
            canvas.width = canvas.height = 0;
        }
    }
    return {background, includeSelection, pixelRatio};
}

export function exportDimensions(width, height, ratio) {
    // Limit both the per-axis allocation and the total RGBA buffer.
    const w = Math.round(width * ratio), h = Math.round(height * ratio);
    if (!(w >= 1 && h >= 1 && w <= maxSide && h <= maxSide && w * h <= maxPixels)) {
        throw new RangeError(`Chart PNG dimensions must be at least 1 pixel, at most ${maxSide} pixels per side and ${maxPixels} pixels total.`);
    }
    return {width: w, height: h};
}

function attributes(source, target, names) {
    // Copy only the chart's numeric geometry and SVG path/transform grammar, never arbitrary attributes.
    for (const name of names) {
        const value = source.getAttribute(name);
        const pattern = name === "d" ? path : name === "transform" ? transforms : numeric;
        if (value && pattern.test(value)) target.setAttribute(name, value);
    }
}

function presentation(target, style, parentStyle) {
    // Inherited properties need only be emitted where they change. Opacity stays on its original group.
    for (const name of inherited) {
        let value = style.getPropertyValue(name);
        if (!value || value === parentStyle?.getPropertyValue(name)) continue;
        if (name === "fill" || name === "stroke" || name === "color") {
            if (value === "currentcolor") value = style.color;
            if (!safeColor(value)) value = name === "color" ? "black" : "none";
        } else if (name === "font-family") {
            if (value.length > 512 || /[();{}\\<>]/u.test(value)) continue;
        } else if (!/^[\w .,%+\-]+$/u.test(value)) continue;
        target.setAttribute(name, value);
    }
    for (const [name, initial] of Object.entries(defaults)) {
        const value = style.getPropertyValue(name === "text-decoration" ? "text-decoration-line" : name);
        if (value && value !== initial && /^[\w .%+\-]+$/u.test(value)) target.setAttribute(name, value);
    }
}

export function exportSnapshot(svg, {width, height, name, description}, {background, includeSelection}) {
    // Build a detached document from the supported shape vocabulary instead of cloning the live DOM.
    const snapshot = svgElement("svg", {width, height, viewBox: `0 0 ${width} ${height}`, role: "img", "aria-labelledby": "chart-title"});
    svgElement("title", {id: "chart-title"}, snapshot).textContent = xmlText(name);
    if (description) {
        snapshot.setAttribute("aria-describedby", "chart-description");
        svgElement("desc", {id: "chart-description"}, snapshot).textContent = xmlText(description);
    }
    const definitions = svgElement("defs", {}, snapshot), references = new Map();
    const clips = new Map();
    for (const node of svg.querySelectorAll(":scope > defs > clipPath")) {
        if (node.namespaceURI === namespace && /^x-chart-clip-\d+$/u.test(node.id)) clips.set(node.id, node);
    }
    const copy = (source, parent, parentStyle) => {
        const tag = source.localName;
        if (source.namespaceURI !== namespace || !Object.hasOwn(geometry, tag)
            || source.classList.contains("legend-target") || source.classList.contains("navigator-focus")) return;
        const name = source.getAttribute("data-layer");
        if (overlay.has(name) && !(name === "selection" && includeSelection)) return;
        const style = getComputedStyle(source);
        // A hidden group can contain visible descendants, but group opacity applies to the whole subtree.
        if (style.display === "none" || Number(style.opacity) === 0 || (tag !== "g" && style.visibility !== "visible")) return;
        const node = svgElement(tag, {}, parent);
        attributes(source, node, [...geometry[tag], "transform"]);
        presentation(node, style, parentStyle);
        const clip = localClip.exec(style.clipPath)?.[1];
        if (clips.has(clip)) {
            if (!references.has(clip)) references.set(clip, `clip-${references.size + 1}`);
            node.setAttribute("clip-path", `url(#${references.get(clip)})`);
        }
        if (tag === "text") {
            node.textContent = xmlText([...source.childNodes].filter(child => child.nodeType === 3).map(child => child.data).join(""));
        } else for (const child of source.children) copy(child, node, style);
    };

    // Keep resolved chart presentation on a sibling of the explicit background, never its ancestor.
    if (background !== null) svgElement("rect", {width, height, fill: background, stroke: "none"}, snapshot);
    const rootStyle = getComputedStyle(svg), opacity = Number(rootStyle.opacity);
    if (rootStyle.display !== "none" && opacity !== 0) {
        // A hidden outer SVG image can also suppress visible descendants; keep visibility on the graphics group.
        const content = background !== null || rootStyle.visibility !== "visible" ? svgElement("g", {}, snapshot) : snapshot;
        presentation(content, rootStyle);
        for (const child of svg.children) copy(child, content, rootStyle);
    }

    // Emit only referenced chart clip shapes and remap their IDs within the snapshot.
    for (const [original, id] of references) {
        const clip = svgElement("clipPath", {id}, definitions);
        for (const shape of clips.get(original).children) {
            const tag = shape.localName;
            if (shape.namespaceURI !== namespace || !["rect", "circle", "path", "polygon"].includes(tag)) continue;
            attributes(shape, svgElement(tag, {}, clip), [...geometry[tag], "transform"]);
        }
    }
    if (!references.size) definitions.remove();
    return new Blob([new XMLSerializer().serializeToString(snapshot)], {type: svgType});
}

export async function rasterizeSnapshot(blob, {width, height}) {
    // The host's img-src allows blob URLs; no policy overrides or remote rasterization are needed.
    if (typeof Image === "undefined" || typeof URL.createObjectURL !== "function") throw new Error("This browser cannot rasterize chart SVG exports.");
    const image = new Image(), canvas = document.createElement("canvas");
    if (typeof image.decode !== "function" || typeof canvas.toBlob !== "function") throw new Error("This browser cannot decode or encode chart images.");
    const url = URL.createObjectURL(blob);
    try {
        image.src = url;
        try {
            await image.decode();
        } catch (error) {
            throw new Error("Could not decode the chart SVG for PNG export.", {cause: error});
        }
        let context;
        try {
            canvas.width = width;
            canvas.height = height;
            context = canvas.getContext("2d");
        } catch (error) {
            throw new Error("Could not allocate a canvas for chart PNG export.", {cause: error});
        }
        if (!context) throw new Error("Could not allocate a canvas for chart PNG export.");
        try {
            context.drawImage(image, 0, 0, width, height);
            return await new Promise((resolve, reject) => canvas.toBlob(result => result?.size
                ? resolve(result) : reject(new Error("The browser could not encode the chart PNG.")), pngType));
        } catch (error) {
            throw new Error("Could not rasterize and encode the chart PNG.", {cause: error});
        }
    } finally {
        // Release both browser-native resources on success and on any failure path.
        image.removeAttribute("src");
        URL.revokeObjectURL(url);
        canvas.width = canvas.height = 0;
    }
}
