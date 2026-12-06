export function getDatasetColumns(table) {
    // Match the framework's column discovery across the independently versioned packages.
    if (table.columns?.length) return table.columns;
    const names = new Set();
    for (const row of table.rows ?? []) {
        for (const name of Object.keys(row ?? {})) names.add(name);
    }
    return Array.from(names, name => ({name}));
}
