// Pure helpers for bench walking routes (routes/*.json → GPX + map). No I/O here, so
// `scripts/route.ts` and `scripts/validate.ts` can share them.
import { distanceMeters, type LatLng } from "../../src/lib/geo.ts";

/** routes/<id>.json: the benches in walking order, plus the walked line once built. */
export type RouteFile = {
  name: string;
  /** Bench slugs in the order the walk visits them. The walk returns to the first one. */
  benches: string[];
  /** [lat, lng] pairs, written by `npm run route -- --rebuild`. */
  track?: [number, number][];
};

export type BenchStop = { slug: string; title: string; location: LatLng };

/** Every bench must be this close to the line, so GPS "arrived" alerts fire. */
export const MAX_BENCH_OFFSET_M = 10;
/** Longer straight steps would let the drawn line cut across lots. */
export const MAX_STEP_M = 25;

// ---------------------------------------------------------------- walking graph from OSM

type OsmWay = {
  type: "way";
  tags?: Record<string, string>;
  geometry?: { lat: number; lon: number }[];
};

/**
 * Cost per metre of walking along a way, or null if walkers shouldn't use it. Separate
 * sidewalks and paths are cheapest; quiet streets are fine; the carriageway of a busy road
 * is a last resort, so routes use its sidewalk and marked crossings instead.
 */
export function walkCost(tags: Record<string, string>): number | null {
  const hw = tags.highway;
  if (tags.foot === "no" || tags.access === "no") return null;
  if (
    tags.access === "private" &&
    tags.foot !== "yes" &&
    tags.foot !== "designated"
  )
    return null;
  switch (hw) {
    case "footway":
    case "path":
    case "pedestrian":
    case "steps":
    case "cycleway":
    case "track":
      return 1;
    case "living_street":
    case "residential":
      return 1.3;
    case "service":
      return tags.service === "parking_aisle" ||
        tags.service === "drive-through"
        ? 3
        : 2;
    case "unclassified":
      return 2.5;
    case "tertiary":
    case "tertiary_link":
    case "secondary":
    case "secondary_link":
    case "primary":
    case "primary_link": {
      // A sidewalk tagged on the road itself (not drawn as its own way) is fine to follow.
      const sw = tags.sidewalk ?? tags["sidewalk:both"];
      if (sw === "both" || sw === "left" || sw === "right" || sw === "yes")
        return 2.5;
      // Sidewalks drawn as their own ways ("separate"), or none at all: stay off the road.
      if (sw === "separate" || sw === "no" || !hw.startsWith("tertiary"))
        return 40;
      // Two-lane collector streets here (Dorman Road) have sidewalks that OSM often leaves untagged.
      return 1.4;
    }
    default:
      return null; // motorways, trunks, construction, proposed, etc.
  }
}

type Node = { lat: number; lng: number; edges: { to: number; cost: number }[] };
export type Graph = { nodes: Node[] };

/** Builds a graph with a node at least every `spacing` metres along every walkable way. */
export function buildGraph(ways: OsmWay[], spacing = 8): Graph {
  const nodes: Node[] = [];
  const index = new Map<string, number>();
  const nodeAt = (lat: number, lng: number) => {
    const key = `${lat.toFixed(7)},${lng.toFixed(7)}`;
    let i = index.get(key);
    if (i === undefined) {
      i = nodes.push({ lat, lng, edges: [] }) - 1;
      index.set(key, i);
    }
    return i;
  };
  const link = (a: number, b: number, perMetre: number) => {
    const cost = distanceMeters(nodes[a], nodes[b]) * perMetre;
    nodes[a].edges.push({ to: b, cost });
    nodes[b].edges.push({ to: a, cost });
  };
  for (const way of ways) {
    const perMetre = way.tags ? walkCost(way.tags) : null;
    if (perMetre === null || !way.geometry || way.geometry.length < 2) continue;
    // OSM vertices are shared between ways at junctions, so keying by coordinate joins them.
    let prev = nodeAt(way.geometry[0].lat, way.geometry[0].lon);
    for (let k = 1; k < way.geometry.length; k++) {
      const a = way.geometry[k - 1];
      const b = way.geometry[k];
      const steps = Math.max(
        1,
        Math.ceil(
          distanceMeters(
            { lat: a.lat, lng: a.lon },
            { lat: b.lat, lng: b.lon },
          ) / spacing,
        ),
      );
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const next =
          s === steps
            ? nodeAt(b.lat, b.lon)
            : nodes.push({
                lat: a.lat + (b.lat - a.lat) * t,
                lng: a.lon + (b.lon - a.lon) * t,
                edges: [],
              }) - 1;
        link(prev, next, perMetre);
        prev = next;
      }
    }
  }
  return { nodes };
}

/** Nearest node that can reach `anchor` (the biggest connected piece), so no stop lands on an island. */
export function nearestNode(
  graph: Graph,
  at: LatLng,
  reachable?: Set<number>,
): number {
  let best = -1;
  let bestD = Infinity;
  graph.nodes.forEach((n, i) => {
    if (reachable && !reachable.has(i)) return;
    const d = distanceMeters(n, at);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

export function component(graph: Graph, start: number): Set<number> {
  const seen = new Set([start]);
  const stack = [start];
  while (stack.length)
    for (const e of graph.nodes[stack.pop()!].edges)
      if (!seen.has(e.to)) {
        seen.add(e.to);
        stack.push(e.to);
      }
  return seen;
}

/** Cheapest path between two nodes (Dijkstra with a binary heap). */
export function shortestPath(graph: Graph, from: number, to: number): number[] {
  const dist = new Float64Array(graph.nodes.length).fill(Infinity);
  const prev = new Int32Array(graph.nodes.length).fill(-1);
  const heap: [number, number][] = [[0, from]];
  dist[from] = 0;
  const push = (item: [number, number]) => {
    heap.push(item);
    for (let i = heap.length - 1; i > 0;) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  while (heap.length) {
    const [d, u] = pop();
    if (u === to) break;
    if (d > dist[u]) continue;
    for (const e of graph.nodes[u].edges) {
      const nd = d + e.cost;
      if (nd < dist[e.to]) {
        dist[e.to] = nd;
        prev[e.to] = u;
        push([nd, e.to]);
      }
    }
  }
  if (from !== to && prev[to] === -1)
    throw new Error("no walkable path between two stops");
  const path = [to];
  while (path[0] !== from) path.unshift(prev[path[0]]);
  return path;
}

/**
 * Walks the stops in order and back to the first. Each bench gets a short out-and-back
 * spur from the nearest path, so the line actually reaches the seat.
 */
export function buildTrack(
  graph: Graph,
  stops: BenchStop[],
): [number, number][] {
  const anchor = nearestNode(graph, stops[0].location);
  const reachable = component(graph, anchor);
  const snapped = stops.map((s) => nearestNode(graph, s.location, reachable));
  const out: LatLng[] = [];
  const add = (p: LatLng) => {
    const last = out.at(-1);
    if (!last || distanceMeters(last, p) > 0.5) out.push(p);
  };
  for (let i = 0; i <= stops.length; i++) {
    const stop = stops[i % stops.length];
    const node = snapped[i % stops.length];
    if (i > 0)
      for (const n of shortestPath(graph, snapped[i - 1], node))
        add(graph.nodes[n]);
    // Spur to the seat and back to the path (skipped when the bench is right on it).
    if (distanceMeters(graph.nodes[node], stop.location) > 2) {
      add(graph.nodes[node]);
      add(stop.location);
      if (i < stops.length) add(graph.nodes[node]);
    } else add(stop.location);
  }
  return densify(simplify(out)).map((p) => [round6(p.lat), round6(p.lng)]);
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

/** Drops points that sit on a straight line between their neighbours (within 1 m). */
function simplify(pts: LatLng[]): LatLng[] {
  if (pts.length < 3) return pts;
  const keep = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = keep.at(-1)!;
    const b = pts[i + 1];
    if (
      offsetFromSegment(pts[i], a, b) > 1 ||
      distanceMeters(a, b) > MAX_STEP_M
    )
      keep.push(pts[i]);
  }
  keep.push(pts.at(-1)!);
  return keep;
}

function densify(pts: LatLng[]): LatLng[] {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const n = Math.ceil(distanceMeters(a, b) / (MAX_STEP_M - 1));
    for (let s = 1; s <= n; s++)
      out.push({
        lat: a.lat + ((b.lat - a.lat) * s) / n,
        lng: a.lng + ((b.lng - a.lng) * s) / n,
      });
  }
  return out;
}

/** Distance in metres from p to the segment ab (flat-earth approximation; fine at this scale). */
export function offsetFromSegment(p: LatLng, a: LatLng, b: LatLng): number {
  const k = Math.cos((p.lat * Math.PI) / 180);
  const ax = (a.lng - p.lng) * k,
    ay = a.lat - p.lat;
  const bx = (b.lng - p.lng) * k,
    by = b.lat - p.lat;
  const dx = bx - ax,
    dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t =
    len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
  return Math.hypot(ax + t * dx, ay + t * dy) * 111_320;
}

// ---------------------------------------------------------------- checks + GPX

export const trackLength = (track: [number, number][]) =>
  track
    .slice(1)
    .reduce(
      (sum, p, i) => sum + distanceMeters(toLatLng(track[i]), toLatLng(p)),
      0,
    );
const toLatLng = ([lat, lng]: [number, number]): LatLng => ({ lat, lng });

/** Problems that would make the route wrong to hand to a walker. */
export function checkTrack(
  track: [number, number][],
  stops: BenchStop[],
): string[] {
  const problems: string[] = [];
  if (track.length < 2)
    return ["no track yet (run `npm run route -- --rebuild`)"];
  if (distanceMeters(toLatLng(track[0]), toLatLng(track.at(-1)!)) > 20)
    problems.push("track does not end where it starts");
  for (let i = 1; i < track.length; i++) {
    const d = distanceMeters(toLatLng(track[i - 1]), toLatLng(track[i]));
    if (d > MAX_STEP_M + 1)
      problems.push(
        `track jumps ${Math.round(d)} m in a straight line at point ${i}`,
      );
  }
  for (const stop of stops) {
    let best = Infinity;
    for (let i = 1; i < track.length; i++)
      best = Math.min(
        best,
        offsetFromSegment(
          stop.location,
          toLatLng(track[i - 1]),
          toLatLng(track[i]),
        ),
      );
    if (best > MAX_BENCH_OFFSET_M)
      problems.push(`track passes ${Math.round(best)} m from ${stop.slug}`);
  }
  return problems;
}

const xml = (s: string) =>
  s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function toGpx(
  route: RouteFile,
  stops: BenchStop[],
  siteUrl: string,
): string {
  const wpts = stops.map(
    (s) =>
      `  <wpt lat="${s.location.lat}" lon="${s.location.lng}"><name>${xml(s.title)}</name>` +
      `<link href="${xml(new URL(`/benches/${s.slug}`, siteUrl).toString())}"><text>${xml(s.title)}</text></link></wpt>`,
  );
  const pts = route.track!.map(
    ([lat, lng]) => `    <trkpt lat="${lat}" lon="${lng}"/>`,
  );
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx version="1.1" creator="FishHawk Benches" xmlns="http://www.topografix.com/GPX/1/1">`,
    `  <metadata><name>${xml(route.name)}</name><copyright author="OpenStreetMap contributors"><license>https://opendatacommons.org/licenses/odbl/</license></copyright></metadata>`,
    ...wpts,
    `  <trk><name>${xml(route.name)}</name><trkseg>`,
    ...pts,
    `  </trkseg></trk>`,
    `</gpx>`,
    ``,
  ].join("\n");
}
