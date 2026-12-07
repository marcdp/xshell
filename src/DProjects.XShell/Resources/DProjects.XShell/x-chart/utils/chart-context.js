// Associate mounted configuration elements with their private drawing implementation.
export const configurations = new WeakMap();
const charts = new WeakMap();

export function chartController(host, controller) {
    // Register the chart only while it is mounted.
    if (controller) charts.set(host, controller);
    else charts.delete(host);
}

export function configuration(kind, drawing = {}) {
    // Property bindings notify the chart through the state engine, including non-reflected changes.
    return ({host}) => {
        let owner;
        const changed = () => {
            owner = host.closest("x-chart");
            charts.get(owner)?.refresh();
        };
        return {
            mount() {
                // Keep plot children in the flattened tree so their computed CSS is available.
                configurations.set(host, {kind, ...drawing});
                if (kind === "plot") host.shadowRoot.append(document.createElement("slot"));
                changed();
            },
            stateChange: changed,
            unmount() {
                configurations.delete(host);
                host.shadowRoot.replaceChildren();
                charts.get(owner)?.refresh();
                owner = null;
            }
        };
    };
}

export function selectionChanged(host) {
    // Selection values use the overlay lifecycle without scheduling layout.
    charts.get(host.closest("x-chart"))?.selectionChanged(host);
}

export function prop(type, value, options = {}) {
    return {type, default: value, state: true, attribute: true, ...options};
}

export const alignments = ["start", "center", "end"];
export const positions = ["top", "bottom", "left", "right"];
export const directions = ["auto", "horizontal", "vertical"];
export const referenceLayers = ["background", "foreground"];
export const dimensions = ["x", "y"];
export const polarDimensions = ["angle", "radius"];
export const positioningDimensions = [...dimensions, ...polarDimensions];
export const scaleName = prop("string", "", {required: true});
export const scaleValue = prop("any", null, {required: true, attributeParser: "json"});

export function choice(element, name, values, fallback) {
    // Validate public settings where the chart consumes the composition.
    const value = element[name] ?? fallback;
    if (!values.includes(value)) throw new Error(`Invalid ${name} '${value ?? "(missing)"}' on <${element.localName}>. Expected ${values.join(", ")}.`);
    return value;
}

export function graphicalText(element) {
    return element.textContent.replace(/\s+/gu, " ").trim();
}

export const commonSeriesProperties = {
    name: prop("string", ""), label: prop("string", ""), table: prop("string", ""), visible: prop("boolean", true)
};

export const scaledSeriesProperties = {
    ...commonSeriesProperties,
    scaleX: prop("string", "", {required: true}), scaleY: prop("string", "", {required: true})
};

export const positionField = prop("string", "", {required: true});
export const seriesProperties = {
    ...scaledSeriesProperties, fieldX: positionField, fieldY: positionField
};

