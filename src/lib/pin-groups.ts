// Decides which map pins would sit on top of each other at a zoom level, so the map can show
// one numbered pin for them instead. Works in screen pixels and knows nothing about Leaflet.

export type PixelPoint = { x: number; y: number };

/**
 * Groups items whose pins would be closer than `radius` pixels. Chains count: if A touches B and
 * B touches C, all three share a group, because drawing any of them alone would still overlap.
 * Groups keep the input order, and so do the items inside each group.
 */
export function groupByPixels<T>(items: readonly T[], at: (item: T) => PixelPoint, radius: number): T[][] {
  const points = items.map(at);
  const parent = items.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y) < radius) {
        const a = root(i);
        const b = root(j);
        if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
      }
    }
  }
  const groups = new Map<number, T[]>();
  items.forEach((item, i) => {
    const r = root(i);
    const group = groups.get(r);
    if (group) group.push(item);
    else groups.set(r, [item]);
  });
  return [...groups.values()];
}

/** The smallest pixel distance between any two points, or Infinity with fewer than two. */
export function closestPair(points: readonly PixelPoint[]): number {
  let best = Infinity;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      best = Math.min(best, Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y));
    }
  }
  return best;
}

/**
 * The zoom at which every pin in a group stands clear of the others, rounded up to the map's
 * zoom step. Each zoom level doubles pixel distances. Returns null when even `maxZoom` isn't
 * enough (two benches a few metres apart), so the caller lists them instead of zooming.
 */
export function zoomToSeparate(
  points: readonly PixelPoint[],
  atZoom: number,
  radius: number,
  maxZoom: number,
  step = 0.5,
): number | null {
  const closest = closestPair(points);
  if (closest === Infinity) return atZoom;
  if (closest === 0) return null;
  const needed = atZoom + Math.log2(radius / closest);
  const snapped = Math.ceil(needed / step - 1e-9) * step;
  if (snapped > maxZoom) return null;
  return Math.max(snapped, atZoom);
}

/** "A", "A and B", "A, B and C". */
export function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
