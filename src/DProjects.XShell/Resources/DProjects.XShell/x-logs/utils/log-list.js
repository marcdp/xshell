const levels = ["trace", "debug", "info", "warn", "error"];

export const logFilterEvents = ["level", "category", "message", "from", "to"].map(name => `change:${name}`);

export function logQueryFilters({from, to, level, category, message}) {
    // Interpret the date controls in local time and omit cleared filters.
    const start = from ? new Date(from).getTime() : undefined;
    const end = to ? new Date(to).getTime() : undefined;
    if (Number.isNaN(start) || Number.isNaN(end)) throw new Error("Enter a valid From and To date and time.");
    if (start > end) throw new Error("From must be at or before To.");
    const severity = level.trim().toLowerCase(), categoryQuery = category.trim(), messageQuery = message.trim();
    return {
        ...(severity ? {levels: levels.filter(value => value.includes(severity))} : {}),
        ...(categoryQuery ? {categoryQuery} : {}), ...(messageQuery ? {message: messageQuery} : {}),
        ...(start === undefined ? {} : {from: start}), ...(end === undefined ? {} : {to: end})
    };
}

export function inspectLogRecord(items, id, navigation, page) {
    // Identify the stored record in the stack URL and keep its arguments in the log source.
    const item = items.find(record => record.id === id);
    if (!item) return;
    return navigation.navigate({
        href: "page:x-logs:/pages/log-record.js",
        page,
        open: "stack",
        params: {id: item.id, timestamp: item.timestamp}
    });
}
