export function numberFormatter(values, locale, options) {
    // Explicit Intl options may intentionally round distinct ticks to the same label.
    if (options != null) return new Intl.NumberFormat(locale, options).format;
    const ticks = [...new Set(values)].sort((a, b) => a - b);
    const magnitude = Math.max(0, ...ticks.map(Math.abs));
    const smallest = Math.min(...ticks.filter(Boolean).map(Math.abs));
    const interval = Math.min(...ticks.slice(1).map((value, i) => value - ticks[i]));
    const scientific = magnitude >= 1e15 || smallest < 1e-6 || interval < 1e-12;
    const decimals = Number.isFinite(interval) ? Math.max(0, Math.ceil(-Math.log10(interval) - 1e-10)) : 3;
    const digits = Number.isFinite(interval) ? Math.max(1, Math.ceil(Math.log10(magnitude) - Math.log10(interval) - 1e-10) + 1) : 6;

    // Start near the precision implied by the tick spacing and increase it only if labels collide.
    for (let precision = Math.min(scientific ? digits : decimals, 17); precision <= 17; precision++) {
        const format = new Intl.NumberFormat(locale, scientific
            ? {notation: "scientific", maximumSignificantDigits: precision, signDisplay: "negative"}
            : {maximumFractionDigits: precision, signDisplay: "negative"}).format;
        if (new Set(ticks.map(format)).size === ticks.length) return format;
    }
    return new Intl.NumberFormat(locale, {notation: "scientific", maximumSignificantDigits: 17, signDisplay: "negative"}).format;
}
