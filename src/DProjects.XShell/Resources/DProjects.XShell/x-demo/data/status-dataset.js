export default function createStatusDataset() {
    // Keep both explorer Queries on the same two-table fixture.
    const columns = [{name: "key", type: "string"}, {name: "value", type: "string"}];
    const items = [["S", "Suspended"], ["I", "Inactive"], ["A", "Active"], ["R", "Réactive"], ["P", "Pending"], ["E", "Active"]];
    return {tables: [
        {name: "items", columns, rows: items.map(([key, value]) => ({key, value}))},
        {name: "archived", columns, rows: [{key: "X", value: "Archived"}]}
    ]};
}
