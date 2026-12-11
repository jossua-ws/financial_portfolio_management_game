/**
 * Placement of the labels at the end of the lines of a chart, kept out of the component so that it
 * can be tested: two lines that end close to each other must never print their labels on top of
 * each other.
 */

/**
 * Vertical positions for labels that each want to sit at `wanted[i]`, at least `gap` apart and
 * inside [min, max]. Labels that would touch are grouped and the group is centred on what its
 * labels wanted, so each stays as close to its line as the others allow. The order from top to
 * bottom is kept; two labels that want the same place keep the order they were given in.
 */
export function spreadLabels(wanted: readonly number[], gap: number, min: number, max: number): number[] {
  const order = wanted.map((y, index) => ({ y, index })).sort((a, b) => a.y - b.y || a.index - b.index);
  const clusters: Array<{ sum: number; count: number }> = [];
  /** Where the first label of a group goes: the group centred on its mean, pushed back inside the bounds. */
  const top = (cluster: { sum: number; count: number }): number => {
    const span = (cluster.count - 1) * gap;
    return Math.max(min, Math.min(cluster.sum / cluster.count - span / 2, max - span));
  };

  for (const item of order) {
    clusters.push({ sum: item.y, count: 1 });
    while (clusters.length > 1) {
      const last = clusters[clusters.length - 1];
      const previous = clusters[clusters.length - 2];
      if (!last || !previous) break;
      if (top(last) - (top(previous) + (previous.count - 1) * gap) >= gap) break;
      previous.sum += last.sum;
      previous.count += last.count;
      clusters.pop();
    }
  }

  const placed = new Array<number>(wanted.length).fill(0);
  let next = 0;
  for (const cluster of clusters) {
    const start = top(cluster);
    for (let offset = 0; offset < cluster.count; offset++) {
      const item = order[next++];
      if (item) placed[item.index] = start + offset * gap;
    }
  }
  return placed;
}
