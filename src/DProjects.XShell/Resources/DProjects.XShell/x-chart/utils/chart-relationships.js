import {bindField, categoryField, magnitudeField, readField, readMagnitude, selectTable} from "./chart-data.js";

export function relationshipColumns(table, element, required, optional = []) {
    // Validate declared columns but let each relationship rule diagnose missing values in schema-less rows.
    return Object.fromEntries([...required, ...optional.filter(key => element[fieldProperty(key)])].map(key => {
        const scale = ["value", "x", "y"].includes(key) ? magnitudeField : categoryField;
        return [key, bindField(table, element[fieldProperty(key)], scale, {allowSparse: true})];
    }));
}

function fieldProperty(key) {
    return "field" + key[0].toUpperCase() + key.slice(1);
}

function sourcePoint(table, columns, row, rowIndex, kind) {
    // Keep source records intact; all relationships and calculated state live on private records.
    const values = Object.fromEntries(Object.entries(columns).map(([key, column]) => [key, readField(row, column)]));
    return {...values, observationSource: {table, columns, row, rowIndex, kind, normalizedValues: values}};
}

function nodesFrom(table, columns) {
    // Preserve primitive identity and the original source order independently.
    const byId = new Map(), nodes = (table?.rows ?? []).map((row, index) => {
        const node = sourcePoint(table, columns, row, index, "node"), {id} = node;
        if (!(typeof id === "string" && id.length || Number.isFinite(id))) throw new Error(`Invalid node identifier in '${table.name}' row ${index}.`);
        if (byId.has(id)) throw new Error(`Duplicate node identifier ${JSON.stringify(id)} in '${table.name}'.`);
        node.text = node.label == null ? String(id) : typeof node.label === "object" ? JSON.stringify(node.label) : String(node.label);
        byId.set(id, node);
        return node;
    });
    return {nodes, byId};
}

export function prepareHierarchy(table, element, weighted) {
    // Link parents once, then walk from the authored roots. Unreachable nodes indicate a cycle.
    const columns = relationshipColumns(table, element, ["id", "parent", ...(weighted ? ["value"] : [])], ["label"]);
    const {nodes, byId} = nodesFrom(table, columns), roots = [], order = [];
    for (const node of nodes) node.children = [];
    for (const node of nodes) {
        if (node.parent == null) roots.push(node);
        else {
            const parent = byId.get(node.parent);
            if (!parent) throw new Error(`Unknown parent ${JSON.stringify(node.parent)} for node ${JSON.stringify(node.id)}.`);
            if (parent === node) throw new Error(`Node ${JSON.stringify(node.id)} cannot be its own parent.`);
            node.parentNode = parent;
            parent.children.push(node);
        }
    }
    const stack = roots.slice().reverse();
    while (stack.length) {
        const node = stack.pop(), parent = node.parentNode;
        node.depth = parent ? parent.depth + 1 : 0;
        node.branch = !parent || (roots.length === 1 && node.depth === 1) ? node.id : parent.branch;
        order.push(node);
        for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
    }
    if (order.length !== nodes.length) throw new Error("Hierarchy contains a parent cycle.");

    // Aggregate bottom-up, rescaling per subtree so small independent totals remain meaningful.
    if (weighted) {
        for (let i = order.length - 1; i >= 0; i--) {
            const node = order[i];
            if (node.children.length) {
                if (node.value != null) throw new Error(`Internal node ${JSON.stringify(node.id)} must omit its magnitude.`);
                node.weight = totalWeight(node.children.map(child => child.weight));
            } else {
                const value = requiredMagnitude(node, columns.value);
                node.weight = {scale: value, units: value > 0 ? 1 : 0};
            }
        }
    }
    return {nodes, roots, order, weight: weighted ? totalWeight(roots.map(root => root.weight)) : null};
}

function requiredMagnitude(point, column) {
    const value = readMagnitude(point.observationSource.row, column);
    if (value == null) throw new Error(`Missing magnitude '${column.name}' in '${point.observationSource.table.name}' row ${point.observationSource.rowIndex}.`);
    return value;
}

export function totalWeight(weights) {
    // Use a finite maximum and sum scaled units, not the original magnitudes.
    const scale = weights.reduce((maximum, item) => Math.max(maximum, item.scale), 0);
    if (!scale) return {scale: 0, units: 0};
    let units = 0, error = 0;
    for (const item of weights) {
        const delta = item.scale / scale * item.units - error, next = units + delta;
        error = (next - units) - delta;
        units = next;
    }
    return {scale, units};
}

export function weightShare(weight, total) {
    // For nonnegative weights each share is bounded even when the unscaled sum overflows.
    return total.units ? Math.min(1, weight.scale / total.scale * (weight.units / total.units)) : 0;
}

export function prepareNetwork(dataset, table, element, sankey) {
    // Resolve both bindings through the current chart/plot DataSet, never a separate loader.
    if (typeof element.edgeTable !== "string" || !element.edgeTable.trim()) throw new Error("A relationship series needs an edgeTable binding.");
    const edgeTable = selectTable(dataset, element.edgeTable);
    if (table && edgeTable === table) throw new Error("Node and edge bindings must resolve to different DataSet tables.");
    const fixed = !sankey && element.layout === "fixed";
    const columns = relationshipColumns(table, element, ["id", ...(fixed ? ["x", "y"] : [])], ["label"]);
    const edgeColumns = relationshipColumns(edgeTable, element, ["source", "target", ...(sankey ? ["value"] : [])]);
    const {nodes, byId} = nodesFrom(table, columns);
    for (const node of nodes) {
        node.incoming = [];
        node.outgoing = [];
        node.stage = 0;
        if (fixed && ![node.x, node.y].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) {
            throw new Error(`Fixed network coordinates for node ${JSON.stringify(node.id)} must be finite numbers in [0, 1].`);
        }
    }
    const {value: magnitude, ...endpoints} = edgeColumns;
    const edges = (edgeTable?.rows ?? []).map((row, index) => {
        // Resolve endpoints before reading the optional magnitude; parallel rows stay independent.
        const edge = sourcePoint(edgeTable, endpoints, row, index, "edge"), {source, target} = edge.observationSource.normalizedValues;
        edge.from = byId.get(source);
        edge.to = byId.get(target);
        if (!edge.from || !edge.to) {
            const missing = edge.from ? "target" : "source";
            throw new Error(`Unknown edge ${missing} ${JSON.stringify(edge.observationSource.normalizedValues[missing])} in '${edgeTable.name}' row ${index}.`);
        }
        if (edge.from === edge.to) throw new Error(`Self-links are not supported in '${edgeTable.name}' row ${index}.`);
        edge.from.outgoing.push(edge);
        edge.to.incoming.push(edge);
        if (magnitude) {
            edge.value = requiredMagnitude(edge, magnitude);
            edge.observationSource.columns = edgeColumns;
            edge.observationSource.normalizedValues.value = edge.value;
        }
        return edge;
    });
    return {nodes, edges, stages: sankey ? stageNetwork(nodes) : null};
}

function stageNetwork(nodes) {
    // Kahn traversal counts every source edge, including parallel and zero-valued relationships.
    const degree = new Map(nodes.map(node => [node, node.incoming.length]));
    const queue = nodes.filter(node => !degree.get(node));
    for (let i = 0; i < queue.length; i++) {
        const node = queue[i];
        for (const {to} of node.outgoing) {
            to.stage = Math.max(to.stage, node.stage + 1);
            const remaining = degree.get(to) - 1;
            degree.set(to, remaining);
            if (!remaining) queue.push(to);
        }
    }
    if (queue.length !== nodes.length) throw new Error("Sankey relationships must form a directed acyclic graph.");
    return nodes.reduce((length, node) => Math.max(length, node.stage + 1), 0);
}
