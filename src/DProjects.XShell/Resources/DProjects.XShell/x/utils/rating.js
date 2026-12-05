// Interpret the numeric values accepted by rating fields and attributes.
export function toRatingNumber(value) {
    return typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
}

// Each whole unit of the maximum has a corresponding star.
export function getRatingMax(max) {
    const stars = Math.floor(toRatingNumber(max));
    return Number.isSafeInteger(stars) && stars > 0 ? stars : 5;
}

// Readonly displays can show half stars independently of the editing increment.
export function getRatingStep(step, readonly) {
    return readonly || toRatingNumber(step) === 0.5 ? 0.5 : 1;
}
