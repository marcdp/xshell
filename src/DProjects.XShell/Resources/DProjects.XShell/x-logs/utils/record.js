const dateTime = new Intl.DateTimeFormat(undefined, {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3
});

export function logMessageText([value]) {
    // Describe the first argument without traversing structured values.
    if (value instanceof Error) return value.name + ": " + value.message;
    if (Array.isArray(value)) return "Array(" + value.length + ")";
    if (value && typeof value === "object") return value.unserializable === true ? "[Unserializable]" : Object.prototype.toString.call(value);
    return typeof value === "bigint" ? String(value) + "n" : String(value);
}

export function presentLogRecord({id, timestamp, level, category, args}) {
    // Format display fields while retaining the original argument array.
    const date = typeof timestamp === "number" ? new Date(timestamp) : null;
    const valid = date && Number.isFinite(date.getTime());
    const message = args.length ? logMessageText(args) : "(no arguments)";
    const preview = message.length > 240 ? message.slice(0, 239) + "…" : message;
    const icon = level === "error" ? "x-error" : level === "warn" ? "x-warning" : "x-file";
    return {id, timestamp, level, icon, category: category === "Uncategorized" ? "Uncategorized (named category)" : category ?? "Uncategorized",
        args, preview, time: valid ? dateTime.format(date) : "Invalid timestamp", iso: valid ? date.toISOString() : null};
}
