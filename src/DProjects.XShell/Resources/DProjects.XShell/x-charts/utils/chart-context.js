// Associate mounted configuration elements with their private drawing implementation.
export const configurations = new WeakMap();
const charts = new WeakMap();

export function chartController(host, refresh) {
    // Register the chart only while it is mounted.
    if (refresh) charts.set(host, refresh);
    else charts.delete(host);
}

export function configuration(kind, drawing = {}) {
    // Property bindings notify the chart through the state engine, including non-reflected changes.
    return ({host}) => {
        const changed = () => charts.get(host.closest("x-chart"))?.();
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
            }
        };
    };
}

export function prop(type, value, options = {}) {
    return {type, default: value, state: true, attribute: true, ...options};
}

export const seriesProperties = {
    name: prop("string", ""), label: prop("string", ""), table: prop("string", ""),
    xScale: prop("string", "", {required: true}), yScale: prop("string", "", {required: true}),
    xField: prop("string", "", {required: true}), yField: prop("string", "", {required: true}), visible: prop("boolean", true)
};

