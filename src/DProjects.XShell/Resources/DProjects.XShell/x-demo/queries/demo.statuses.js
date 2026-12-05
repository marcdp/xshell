export default {
    contract: {
        label: "Status DataSet",
        description: "Returns a two-table DataSet for the Cookbook DataSet explorer.",
        tags: ["demo", "datasets"],
        query: {
            returns: {type: "object"}
        }
    },

    controller() {
        return {
            query() {
                // Use the same items as the explorer's static source and add a second table to select.
                const columns = [{name: "key", type: "string"}, {name: "value", type: "string"}];
                const items = [["S", "Suspended"], ["I", "Inactive"], ["A", "Active"], ["R", "Réactive"], ["P", "Pending"], ["E", "Active"]];
                return {tables: [
                    {name: "items", columns, rows: items.map(([key, value]) => ({key, value}))},
                    {name: "archived", columns, rows: [{key: "X", value: "Archived"}]}
                ]};
            }
        };
    }
};
