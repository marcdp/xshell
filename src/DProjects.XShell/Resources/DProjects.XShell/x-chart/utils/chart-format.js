export function numberFormatter(values, locale, options, formatNumber = options => new Intl.NumberFormat(locale, options).format) {
    // Explicit Intl options may intentionally round distinct ticks to the same label.
    if (options != null) return formatNumber(options);
    const ticks = [...new Set(values)].sort((a, b) => a - b);
    const magnitude = Math.max(0, ...ticks.map(Math.abs));
    const smallest = Math.min(...ticks.filter(Boolean).map(Math.abs));
    const interval = Math.min(...ticks.slice(1).map((value, i) => value - ticks[i]));
    const scientific = magnitude >= 1e15 || smallest < 1e-6 || interval < 1e-12;
    const decimals = Number.isFinite(interval) ? Math.max(0, Math.ceil(-Math.log10(interval) - 1e-10)) : 3;
    const digits = Number.isFinite(interval) ? Math.max(1, Math.ceil(Math.log10(magnitude) - Math.log10(interval) - 1e-10) + 1) : 6;

    // Start near the precision implied by the tick spacing and increase it only if labels collide.
    for (let precision = Math.min(scientific ? digits : decimals, 17); precision <= 17; precision++) {
        const format = formatNumber(scientific
            ? {notation: "scientific", maximumSignificantDigits: precision, signDisplay: "negative"}
            : {maximumFractionDigits: precision, signDisplay: "negative"});
        if (new Set(ticks.map(format)).size === ticks.length) return format;
    }
    return formatNumber({notation: "scientific", maximumSignificantDigits: 17, signDisplay: "negative"});
}

export function timeFormatter(locale, options, step) {
    // Keep axis and tooltip time presentation based on the same UTC locale rules.
    const defaults = step >= 86_400_000 ? {dateStyle: "medium"} : step < 1000
        ? {hour: "numeric", minute: "numeric", second: "numeric", fractionalSecondDigits: 3}
        : {dateStyle: "short", timeStyle: "medium"};
    return new Intl.DateTimeFormat(locale, {timeZone: "UTC", ...options ?? defaults}).format;
}

export function formatScaleLabels(scale, values, options, locale, interval) {
    // Restrict formatting to Intl options and use the application's language and UTC by default.
    if (options != null && (typeof options !== "object" || Array.isArray(options))) throw new Error("Axis format must be an Intl options object.");
    if (scale.categorical) {
        if (options != null) throw new Error("Axis format applies to numerical and time scales.");
        return String;
    }
    if (scale.type !== "time") return numberFormatter(values, locale, options);
    return timeFormatter(locale, options, interval ?? scale.domain[1] - scale.domain[0]);
}

export function observationFormatting(locale, translate = text => text) {
    // Keep formatters and prepared field text scoped to one render snapshot.
    const numbers = new Map(), dates = new Map(), fields = new WeakMap();
    const formatNumber = options => {
        const key = JSON.stringify(options);
        if (!numbers.has(key)) numbers.set(key, new Intl.NumberFormat(locale, options).format);
        return numbers.get(key);
    };
    const formatObservationValue = (scale, value) => {
        if (scale?.categorical || typeof value !== "number") return String(value);
        if (scale?.type !== "time") {
            const magnitude = Math.abs(value), scientific = magnitude >= 1e15 || (magnitude > 0 && magnitude < 1e-6);
            return formatNumber({maximumSignificantDigits: 17, notation: scientific ? "scientific" : "standard"})(value);
        }
        const kind = value % 86_400_000 === 0 ? "date" : value % 1000 ? "millisecond" : "second";
        if (!dates.has(kind)) {
            dates.set(kind, timeFormatter(locale, kind === "date" ? {dateStyle: "medium"}
                : {year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "numeric",
                    second: "numeric", ...(kind === "millisecond" ? {fractionalSecondDigits: 3} : {})}));
        }
        return dates.get(kind)(value);
    };

    return {formatObservationValue, formatMatchedNumbers: values => numberFormatter(values, locale, null, formatNumber),
        observationFields(observation) {
            // Share the same source labels and formatted values with the tooltip and keyboard announcement.
            if (!fields.has(observation)) {
                const {serie: {scales, fieldScales = scales}, columns = observation.serie.columns, values, normalizedValues, presentation} = observation;
                const result = Object.entries(columns).filter(([key]) => key !== presentation?.omitField
                    && !presentation?.omitFields?.includes(key)).map(([key, column]) => {
                    const scale = fieldScales?.[key], value = scale?.type === "time" ? normalizedValues[key] : values[key];
                    return {label: column.label || column.name, value: formatObservationValue(scale, value)};
                });
                if (presentation?.share != null) {
                    result.push({label: translate("Share"), value: formatNumber({style: "percent", maximumFractionDigits: 2})(presentation.share)});
                }
                // Derived presentation stays outside source values and uses the same locale as source fields.
                for (const {label, value, format} of presentation?.details?.() ?? []) {
                    const formatted = format === "total" ? Number.isFinite(value.scale * value.units)
                        ? formatObservationValue(null, value.scale * value.units) : translate("Outside the numerical range")
                        : format === "percent" ? formatNumber({style: "percent", maximumFractionDigits: 2})(value)
                        : formatObservationValue(null, value);
                    result.push({label: translate(label), value: formatted});
                }
                fields.set(observation, result);
            }
            return fields.get(observation);
        }};
}
