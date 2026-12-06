export const pointEvents = {
    pointclick: {description: "An observation was activated.", detail: {observation: {type: "object", required: true}}},
    pointhover: {description: "The active observation changed. Null indicates that it was cleared.", detail: {observation: {type: "any", required: true}}}
};

export const selectionEvent = {description: "A user changed the selection.", detail: {value: {type: "array", required: true}}};
export const legendEvent = {description: "A user toggled series visibility.", detail: {
    plot: {type: "string", required: true}, series: {type: "string", required: true}, visible: {type: "boolean", required: true}
}};

export function notify(element, name, detail) {
    // Let the Component event reach the chart and its application listeners through normal bubbling.
    element.dispatchEvent(new CustomEvent(name, {bubbles: true, composed: true, detail}));
}
