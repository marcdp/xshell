const emailPattern = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const telPattern = /^(\+?\d{1,3}[-.\s]?)?(\(?\d{3}\)?[-.\s]?)?\d{3}[-.\s]?\d{4,7}$/;

export function isValidUrl(value) {
    // Let the browser URL parser validate the value.
    try {
        new URL(value);
        return true;
    } catch {
        return false;
    }
}

export function isValidDate(value) {
    // Round-trip the calendar date to reject normalized values such as February 30.
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
    const date = new Date(value + "T00:00:00Z");
    return !isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isValidEmail(value) {
    // Match the supported email address format.
    return emailPattern.test(value);
}

export function isValidTel(value) {
    // Match the supported phone number formats.
    return telPattern.test(value);
}
