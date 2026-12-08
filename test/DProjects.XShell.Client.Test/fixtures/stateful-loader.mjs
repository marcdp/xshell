export let constructions = 0;
let onLoad = (url, context, count) => count;
let constructionFailure;

export function failNextConstruction(cause) {
    constructionFailure = cause;
}

export function handleLoads(callback) {
    onLoad = callback;
}

// class
export default class StatefulLoader {

    // fields
    #loads = 0;

    // ctor
    constructor() {
        // Count attempted constructions and optionally fail before the handler becomes usable.
        constructions++;
        if (constructionFailure) {
            const cause = constructionFailure;
            constructionFailure = undefined;
            throw cause;
        }
    }

    // methods
    load(url, context) {
        // Count operations per instance, independent of the module-level construction count.
        return onLoad(url, context, ++this.#loads);
    }
}
