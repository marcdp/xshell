export const horizontalAxis = position => position === "top" || position === "bottom";
const sides = ["top", "right", "bottom", "left"];
const margins = () => ({top: 0, right: 0, bottom: 0, left: 0});

export function chartLayout({plots, sharedAxes}, width, height, vertical, gap) {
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
        for (const side of sides) inset[side] = Math.max(inset[side], overhang[side]);
        return inset;
    };
    const shared = measure(sharedAxes);
    const local = plots.map(plot => measure(plot.axes));
    const [start, end, before, after] = vertical ? ["top", "bottom", "left", "right"] : ["left", "right", "top", "bottom"];
    // Vertical flow uses top/bottom as its main direction and left/right as its shared direction.
    const along = vertical ? height : width, across = vertical ? width : height;
    const padding = 6;
    const crossOffset = padding + (plots.length === 1 ? shared[before] + local[0][before] : Math.max(shared[before], ...local.map(inset => inset[before])));
    const crossSize = across - crossOffset - padding - (plots.length === 1 ? shared[after] + local[0][after] : Math.max(shared[after], ...local.map(inset => inset[after])));
    const usable = along - 2 * padding - shared[start] - shared[end] - Math.max(0, plots.length - 1) * gap
        - local.reduce((total, inset) => total + inset[start] + inset[end], 0);
    if (crossSize <= 0 || usable <= 0 || !plots.length) return null;
    const maxWeight = plots.reduce((max, plot) => Math.max(max, plot.weight), 0);
    const totalWeight = plots.reduce((total, plot) => total + plot.weight / maxWeight, 0);
    let offset = padding + shared[start];
    const rectangles = plots.map((plot, i) => {
        offset += local[i][start];
        const size = usable * (plot.weight / maxWeight) / totalWeight;
        const rect = vertical ? {x: crossOffset, y: offset, width: crossSize, height: size}
            : {x: offset, y: crossOffset, width: size, height: crossSize};
        offset += size + local[i][end] + gap;
        return rect;
    });
    // Shared axes surround the full stack of rectangles and leave room for the first and last local axes.
    const first = rectangles[0], last = rectangles.at(-1), firstInset = local[0], lastInset = local.at(-1);
    const outer = {x: first.x, y: first.y, width: last.x + last.width - first.x, height: last.y + last.height - first.y};
    for (const axis of sharedAxes) axis.offset += ["top", "left"].includes(axis.position) ? firstInset[axis.position] : lastInset[axis.position];
    return {rectangles, outer};
}

