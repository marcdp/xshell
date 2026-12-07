import {totalWeight} from "./chart-relationships.js";

export function sankeyLayout({nodes, edges, stages}, rect, vertical, requestedSize, requestedGap) {
    // Normalize across the whole diagram, then constrain the scale by its most crowded stage.
    const primary = vertical ? rect.height : rect.width, cross = vertical ? rect.width : rect.height;
    const maximum = edges.reduce((max, edge) => Math.max(max, edge.value), 0);
    const items = new Map(), ribbons = [];
    if (!(primary > 0 && cross > 0 && maximum > 0 && requestedSize > 0)) return {items, ribbons};
    const groups = Array.from({length: stages}, () => []), weights = new Map(edges.map(edge => [edge, edge.value / maximum]));
    const sum = links => links.reduce((total, link) => total + weights.get(link), 0);
    const totals = links => totalWeight(links.map(link => ({scale: link.value, units: 1})));
    for (const node of nodes) {
        const incoming = sum(node.incoming), outgoing = sum(node.outgoing), magnitude = Math.max(incoming, outgoing);
        if (!magnitude) continue;
        groups[node.stage].push({node, magnitude, incoming: totals(node.incoming), outgoing: totals(node.outgoing)});
    }
    const gap = groups.reduce((result, group) => group.length > 1 ? Math.min(result, cross / (2 * (group.length - 1))) : result, requestedGap);
    const size = Math.min(requestedSize, primary / stages / 2);
    const stage = groups.map(group => ({group, total: group.reduce((value, {magnitude}) => value + magnitude, 0), gaps: gap * Math.max(0, group.length - 1)}));
    const scale = stage.reduce((limit, {total, gaps}) => total ? Math.min(limit, (cross - gaps) / total) : limit, Infinity);
    const at = (u, v) => vertical ? {x: rect.x + v, y: rect.y + u} : {x: rect.x + u, y: rect.y + v};
    for (const [index, {group, total, gaps}] of stage.entries()) {
        const u = (index + 0.5) * primary / stages - size / 2;
        let v = Math.max(0, (cross - total * scale - gaps) / 2);
        for (const item of group) {
            const extent = item.magnitude * scale, origin = at(u, v);
            Object.assign(item, {u, start: v, inOffset: v, outOffset: v, box: {...origin,
                width: vertical ? extent : size, height: vertical ? size : extent}});
            items.set(item.node, item);
            v += extent + gap;
        }
    }

    // Allocate each source and target attachment independently; unused capacity stays empty.
    for (const edge of edges) {
        const thickness = weights.get(edge) * scale, from = items.get(edge.from), to = items.get(edge.to);
        if (!(thickness > 0) || !from || !to) continue;
        const u1 = from.u + size, u2 = to.u, v1 = from.outOffset, v2 = to.inOffset;
        from.outOffset += thickness;
        to.inOffset += thickness;
        if (!(from.outOffset > v1 && to.inOffset > v2)) continue;
        const middle = (u1 + u2) / 2, position = (u, v) => {const {x, y} = at(u, v); return `${x},${y}`;};
        const d = `M${position(u1, v1)} C${position(middle, v1)} ${position(middle, v2)} ${position(u2, v2)}`
            + ` L${position(u2, v2 + thickness)} C${position(middle, v2 + thickness)} ${position(middle, v1 + thickness)} ${position(u1, v1 + thickness)} Z`;
        ribbons.push({edge, d, thickness, from: at(u1, v1), to: at(u2, v2), anchor: at(middle, (v1 + v2 + thickness) / 2)});
    }
    return {items, ribbons};
}

export function networkLayout({nodes, edges}, rect, layout, requestedRadius, parallelGap, labelRoom) {
    // Keep an inset for boundary marks and use source order around the circle.
    const radius = Math.max(0, Math.min(requestedRadius, rect.width / 4, rect.height / 4));
    const inset = Math.min(radius + 2, rect.width / 2, rect.height / 2);
    const width = Math.max(0, rect.width - 2 * inset), height = Math.max(0, rect.height - 2 * inset - labelRoom);
    const orbit = Math.min(width, height) / 2, items = new Map(), links = [];
    const positions = new Map(nodes.map((node, i) => [node, i]));
    for (const [i, node] of nodes.entries()) {
        const angle = -Math.PI / 2 + i * 2 * Math.PI / nodes.length;
        const x = layout === "fixed" ? node.x * width : width / 2 + (nodes.length > 1 ? orbit * Math.cos(angle) : 0);
        const y = layout === "fixed" ? node.y * height : height / 2 + (nodes.length > 1 ? orbit * Math.sin(angle) : 0);
        items.set(node, {x: rect.x + inset + x, y: rect.y + inset + y});
    }

    // Group an unordered endpoint pair so parallel and reciprocal rows occupy separate offsets.
    const pairs = new Map();
    for (const edge of edges) {
        const a = positions.get(edge.from), b = positions.get(edge.to), key = a < b ? `${a},${b}` : `${b},${a}`;
        if (!pairs.has(key)) pairs.set(key, []);
        pairs.get(key).push(edge);
    }
    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    for (const pair of pairs.values()) {
        for (const [index, edge] of pair.entries()) {
            const from = items.get(edge.from), to = items.get(edge.to);
            const dx = to.x - from.x, dy = to.y - from.y, extent = Math.hypot(dx, dy), forward = positions.get(edge.from) < positions.get(edge.to);
            const sign = forward ? 1 : -1;
            const midpoint = {x: (from.x + to.x) / 2, y: (from.y + to.y) / 2};
            const normalX = extent ? -sign * dy / extent : 0, normalY = extent ? sign * dx / extent : 1;
            const requested = (index - (pair.length - 1) / 2) * parallelGap;

            // Compress the entire offset range together near edges instead of collapsing curves onto one bound.
            const cap = (x, y) => Math.min(x ? ((x > 0 ? rect.x + rect.width : rect.x) - midpoint.x) / x : Infinity,
                y ? ((y > 0 ? rect.y + rect.height : rect.y) - midpoint.y) / y : Infinity);
            const maximum = (pair.length - 1) / 2 * parallelGap;
            const factor = maximum ? Math.min(1, cap(normalX, normalY) / maximum, cap(-normalX, -normalY) / maximum) : 1;
            const offset = requested * factor;
            if (!extent) {
                // Coincident authored positions are allowed. Route between opposite sides of the shared disk.
                const p0 = {x: from.x - sign * radius, y: from.y}, p2 = {x: to.x + sign * radius, y: to.y};
                const p1 = {x: from.x, y: clamp(from.y + Math.max(2 * radius, 6) + offset, rect.y, rect.y + rect.height)};
                links.push({edge, p0, p1, p2});
                continue;
            }
            const p1 = {x: midpoint.x + normalX * offset, y: midpoint.y + normalY * offset};
            const trim = point => {
                const x = p1.x - point.x, y = p1.y - point.y, length = Math.hypot(x, y), ratio = Math.min(radius / length, 0.98);
                return {x: point.x + x * ratio, y: point.y + y * ratio};
            };
            links.push({edge, p0: trim(from), p1, p2: trim(to)});
        }
    }
    links.sort((a, b) => a.edge.observationSource.rowIndex - b.edge.observationSource.rowIndex);
    return {items, links, radius, labelWidth: nodes.length > 1 ? Math.max(0, Math.min(width, 2 * orbit * Math.sin(Math.PI / nodes.length))) : width};
}

export function quadraticPoint({p0, p1, p2}, t) {
    const s = 1 - t;
    return {x: s * s * p0.x + 2 * s * t * p1.x + t * t * p2.x, y: s * s * p0.y + 2 * s * t * p1.y + t * t * p2.y};
}
