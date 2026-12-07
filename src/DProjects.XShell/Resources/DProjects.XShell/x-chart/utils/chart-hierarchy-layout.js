import {weightShare} from "./chart-relationships.js";

export function partitionWeights(nodes, total, start, end) {
    // Give the final representable child the unused tail without granting area to zero nodes.
    const eligible = nodes.filter(node => weightShare(node.weight, total) > 0);
    const span = end - start;
    let from = start, cumulative = 0, error = 0;
    return eligible.map((node, i) => {
        const adjusted = weightShare(node.weight, total) - error, next = cumulative + adjusted;
        error = (next - cumulative) - adjusted;
        cumulative = next;
        const to = i === eligible.length - 1 ? end : Math.max(from, Math.min(end, start + span * cumulative));
        const part = {node, from, to};
        from = to;
        return part;
    });
}

export function treemapLayout({roots, weight}, rect, maxDepth, {padding, gap, header}) {
    // Slice along each region's longer side, in source order. Spacing is applied after proportional division.
    const result = [], pending = [{nodes: roots, total: weight, rect}];
    while (pending.length) {
        const {nodes, total, rect: bounds} = pending.pop();
        const horizontal = bounds.width >= bounds.height, side = horizontal ? bounds.width : bounds.height;
        for (const {node, from, to} of partitionWeights(nodes, total, 0, side)) {
            const inset = Math.min(gap / 2, (to - from) * 0.15);
            const box = horizontal ? {x: bounds.x + from + inset, y: bounds.y, width: to - from - 2 * inset, height: bounds.height}
                : {x: bounds.x, y: bounds.y + from + inset, width: bounds.width, height: to - from - 2 * inset};
            if (!(box.width > 0 && box.height > 0)) continue;
            const item = {node, box, header: 0};
            result.push(item);
            if (node.depth >= maxDepth || !node.children.length) continue;
            const label = Math.min(header, box.height / 3), inner = {x: box.x + padding, y: box.y + padding + label,
                width: box.width - 2 * padding, height: box.height - 2 * padding - label};
            if (inner.width > 0 && inner.height > 0) {
                item.header = padding + label;
                pending.push({nodes: node.children, total: node.weight, rect: inner});
            }
        }
    }
    return result;
}

export function sunburstLayout({roots, weight}, maxDepth, inner, outer) {
    // Partition representable angular spans first so invisible subtrees don't reserve radial space.
    const result = [];
    if (!(outer > inner && outer > 0)) return result;
    let depth = 0;
    const pending = [{nodes: roots, total: weight, low: 0, high: 2 * Math.PI}];
    while (pending.length) {
        const {nodes, total, low, high} = pending.pop();
        for (const {node, from, to} of partitionWeights(nodes, total, low, high)) {
            if (!(to > from)) continue;
            result.push({node, from, to});
            depth = Math.max(depth, node.depth);
            if (node.depth < maxDepth && node.children.length) pending.push({nodes: node.children, total: node.weight, low: from, high: to});
        }
    }

    // Allocate the same radial thickness to every depth that has visible sectors.
    const band = (outer - inner) / (depth + 1);
    for (const sector of result) {
        sector.inner = inner + band * sector.node.depth;
        sector.outer = sector.node.depth === depth ? outer : inner + band * (sector.node.depth + 1);
    }
    return result;
}

export function treeLayout({order}, rect, maxDepth, vertical, requestedRadius) {
    // Give the visible leaves consecutive slots; internal positions center their outermost child positions.
    const visible = order.filter(node => node.depth <= maxDepth), items = new Map();
    let leaves = 0, depth = 0;
    for (const node of visible) {
        const leaf = node.depth >= maxDepth || !node.children.length;
        items.set(node, {node, slot: leaf ? leaves++ : null});
        depth = Math.max(depth, node.depth);
    }
    for (let i = visible.length - 1; i >= 0; i--) {
        const node = visible[i], item = items.get(node);
        if (item.slot == null) item.slot = (items.get(node.children[0]).slot + items.get(node.children.at(-1)).slot) / 2;
    }

    // Constrain the radius by both layer spacing and leaf spacing.
    const secondary = (vertical ? rect.width : rect.height) / Math.max(1, leaves);
    const primary = (vertical ? rect.height : rect.width) / (depth + 1);
    const radius = Math.min(requestedRadius, secondary * 0.24, primary * 0.24);
    for (const item of items.values()) {
        const u = (item.node.depth + 0.5) * primary, v = (item.slot + 0.5) * secondary;
        Object.assign(item, {cx: rect.x + (vertical ? v : u), cy: rect.y + (vertical ? u : v), r: radius});
    }
    return {items, primary, secondary};
}
