export const horizontalAxis = position => position === "top" || position === "bottom";
const sides = ["top", "right", "bottom", "left"];
const margins = () => ({top: 0, right: 0, bottom: 0, left: 0});

export function chartLayout({plots, sharedAxes, decorations = []}, width, height, vertical, gap, context) {
    // Chart decorations still have a chart range when every explicit plot is hidden.
    const empty = !plots.length;
    if (empty && !decorations.length) return null;
    if (empty) {
        plots = [{weight: 1, axes: []}];
        sharedAxes = [];
    }
    const sizes = new Map();
    // Measure side legends against the axis-only layout, then wrap horizontal legends in the remaining width.
    let layout = allocate(plots, sharedAxes, decorations, sizes, width, height, vertical, gap);
    if (!layout || !context) return empty ? null : layout;
    for (const horizontal of [false, true]) {
        const scopes = [[decorations, layout.outer], ...plots.map((plot, i) => [plot.decorations, layout.rectangles[i]])];
        for (const [parts, rect] of scopes) {
            for (const part of parts ?? []) {
                if (horizontalAxis(part.position) !== horizontal) continue;
                part.measurement = part.measure(part, {...context, width: rect.width, height: rect.height});
                sizes.set(part, part.measurement.size);
            }
        }
        layout = allocate(plots, sharedAxes, decorations, sizes, width, height, vertical, gap);
        if (!layout) return null;
    }
    return empty ? {...layout, rectangles: []} : layout;
}

function allocate(plots, sharedAxes, decorations, sizes, width, height, vertical, gap) {
    if (!plots.length || ![width, height, gap].every(Number.isFinite)) return null;
    // Reserve room for parallel axes cumulatively and use the largest label overhang per side.
    const measure = axes => {
        const inset = margins(), overhang = margins();
        for (const axis of axes) {
            const {start, end, size} = axis.measurement;
            const side = axis.position;
            const [leading, trailing] = horizontalAxis(side) ? ["left", "right"] : ["top", "bottom"];
            overhang[leading] = Math.max(start, overhang[leading]);
            overhang[trailing] = Math.max(end, overhang[trailing]);
            axis.offset = inset[side];
            inset[side] += size;
        }
        return {inset, overhang};
    };
    const reserve = (inset, parts) => {
        for (const part of parts ?? []) {
            part.offset = inset[part.position];
            inset[part.position] += sizes.get(part) ?? 0;
        }
        return inset;
    };
    const shared = measure(sharedAxes);
    const local = plots.map(plot => {
        const {inset, overhang} = measure(plot.axes);
        for (const side of sides) inset[side] = Math.max(inset[side], overhang[side]);
        return reserve(inset, plot.decorations);
    });
    const [start, end, before, after] = vertical ? ["top", "bottom", "left", "right"] : ["left", "right", "top", "bottom"];
    // Vertical flow uses top/bottom as its main direction and left/right as its shared direction.
    const along = vertical ? height : width, across = vertical ? width : height;
    const padding = 6;
    const crossInset = side => local.reduce((max, inset) => Math.max(max, inset[side]), 0);
    const crossBefore = crossInset(before), crossAfter = crossInset(after);
    const offsets = {[start]: local[0][start], [end]: local.at(-1)[end], [before]: crossBefore, [after]: crossAfter};
    const combined = reserve(Object.fromEntries(sides.map(side => [side, Math.max(offsets[side] + shared.inset[side], shared.overhang[side])])), decorations);
    const sharedStart = combined[start] - offsets[start], sharedEnd = combined[end] - offsets[end];
    const crossOffset = padding + combined[before];
    const crossSize = across - crossOffset - padding - combined[after];
    const usable = along - 2 * padding - sharedStart - sharedEnd - (plots.length - 1) * gap
        - local.reduce((total, inset) => total + inset[start] + inset[end], 0);
    if (!(crossSize > 0 && usable > 0)) return null;
    const maxWeight = plots.reduce((max, plot) => Math.max(max, plot.weight), 0);
    const totalWeight = plots.reduce((total, plot) => total + plot.weight / maxWeight, 0);
    let offset = padding + sharedStart;
    const rectangles = plots.map((plot, i) => {
        offset += local[i][start];
        const size = usable * (plot.weight / maxWeight) / totalWeight;
        const rect = vertical ? {x: crossOffset, y: offset, width: crossSize, height: size}
            : {x: offset, y: crossOffset, width: size, height: crossSize};
        offset += size + local[i][end] + gap;
        return rect;
    });
    // Shared axes surround the full stack of rectangles and leave room for the first and last local axes.
    const first = rectangles[0], last = rectangles.at(-1);
    const outer = {x: first.x, y: first.y, width: last.x + last.width - first.x, height: last.y + last.height - first.y};
    for (const axis of sharedAxes) axis.offset += offsets[axis.position];
    return {rectangles, outer};
}

export function participantRect(rect, {position, offset, measurement: {size}}) {
    // Place each participant in its own strip outside the plot or chart range.
    if (horizontalAxis(position)) return {...rect, y: position === "top" ? rect.y - offset - size : rect.y + rect.height + offset, height: size};
    return {...rect, x: position === "left" ? rect.x - offset - size : rect.x + rect.width + offset, width: size};
}
