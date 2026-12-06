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

export function timeFormatter(locale, options, step) {
    // Keep axis and tooltip time presentation based on the same UTC locale rules.
    const defaults = step >= 86_400_000 ? {dateStyle: "medium"} : step < 1000
        ? {hour: "numeric", minute: "numeric", second: "numeric", fractionalSecondDigits: 3}
        : {dateStyle: "short", timeStyle: "medium"};
    return new Intl.DateTimeFormat(locale, {timeZone: "UTC", ...options ?? defaults}).format;
}

export function formatObservationValue(scale, value, locale) {
    // Keep source precision for observation values and use UTC for normalized time coordinates.
    if (scale.categorical) return String(value);
    if (scale.type !== "time") {
        const magnitude = Math.abs(value), scientific = magnitude >= 1e15 || (magnitude > 0 && magnitude < 1e-6);
        return numberFormatter([value], locale, {maximumSignificantDigits: 17, notation: scientific ? "scientific" : "standard"})(value);
    }
    if (value % 86_400_000 === 0) return timeFormatter(locale, {dateStyle: "medium"})(value);
    return timeFormatter(locale, {year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "numeric",
        second: "numeric", ...(value % 1000 ? {fractionalSecondDigits: 3} : {})})(value);
}

export function observationFields({serie: {columns, scales}, values, normalizedValues}, locale) {
    // Format the source values and keep the labels available for keyboard announcements.
    return Object.keys(columns).map(key => {
        const column = columns[key], scale = scales[key], value = scale.type === "time" ? normalizedValues[key] : values[key];
        return {label: column.label || column.name, value: formatObservationValue(scale, value, locale)};
    });
}
