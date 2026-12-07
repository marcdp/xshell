export const pointEvents = {
    pointclick: {description: "An observation was activated.", detail: {observation: {type: "object", required: true}}},
    pointhover: {description: "The active observation changed. Null indicates that it was cleared.", detail: {observation: {type: "any", required: true}}}
};

export const selectionEvent = {description: "A user changed the selection.", detail: {value: {type: "array", required: true}}};
export const viewportEvent = {description: "A user changed the visible domain.", detail: {
    plot: {type: "any", required: true}, scale: {type: "string", required: true}, dimension: {type: "string", required: true},
    value: {type: "any", required: true}, domain: {type: "array", required: true}
}};
export const legendEvent = {description: "A user toggled series or category visibility.", detail: {
    plot: {type: "string", required: true}, series: {type: "string", required: true}, visible: {type: "boolean", required: true},
    category: {type: "any", description: "The original category value when a radial legend entry was activated."}
}};

export function notify(element, name, detail) {
    // Let the Component event reach the chart and its application listeners through normal bubbling.
    element.dispatchEvent(new CustomEvent(name, {bubbles: true, composed: true, detail}));
}
