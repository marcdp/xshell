export function formatVaultSessionDuration(minutes) {
    // Choose the largest unit that preserves the exact duration.
    if (minutes % 1440 === 0) return minutes === 1440 ? "1 day" : `${minutes / 1440} days`;
    if (minutes % 60 === 0) return minutes === 60 ? "1 hour" : `${minutes / 60} hours`;
    return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

export function formatBytes(bytes) {
    // Use binary units for browser storage diagnostics.
    if (bytes == null) return "Unavailable";
    if (bytes < 1024) return `${bytes} B`;
    const unit = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)));
    return `${(bytes / (1024 ** unit)).toFixed(2)} ${["B", "KiB", "MiB", "GiB", "TiB"][unit]}`;
}
