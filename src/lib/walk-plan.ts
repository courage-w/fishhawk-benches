// Turns a walk file (routes/<id>.json: benches in order + the walked line) into what the walk
// page shows: total length, and how far along the line each bench sits. Pure, so it's unit-tested.
import { z } from "zod";
import { distanceMeters, type LatLng } from "./geo.ts";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const latLng = z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)]);

export const walkFileSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    /** Bench slugs in the order the walk visits them; the walk ends back at the first. */
    benches: z.array(z.string().regex(SLUG)).min(2).max(60),
    /** [lat, lng] pairs along sidewalks and paths, written by `npm run route -- --rebuild`. */
    track: z.array(latLng).min(2).max(20_000),
  })
  .strict();

export type WalkFile = z.infer<typeof walkFileSchema>;

/** Average walking pace, the same one the map's "nearest bench" uses. */
export const WALK_METERS_PER_MINUTE = 80;

/** Points this close (m) to a bench belong to one pass by it. */
const REACH_METERS = 30;
/** Closer than this counts as arriving at the bench (the route script keeps every bench within 10 m). */
const ARRIVE_METERS = 12;

export type PlannedStop<B> = {
  /** 1-based position in the walk. */
  n: number;
  bench: B;
  /** Metres along the line from the start to this bench. */
  along: number;
  /** Metres along the line from the previous bench (0 for the first). */
  leg: number;
};

export type WalkPlan<B> = {
  meters: number;
  stops: PlannedStop<B>[];
  /** Metres from the last bench back to the start. */
  home: number;
  /** True when the line ends where it started. */
  loop: boolean;
};

const point = ([lat, lng]: [number, number]): LatLng => ({ lat, lng });

/** Running distance along the line at each point. */
export function cumulative(track: [number, number][]): number[] {
  const out = [0];
  for (let i = 1; i < track.length; i++) out.push(out[i - 1] + distanceMeters(point(track[i - 1]), point(track[i])));
  return out;
}

/**
 * Places each bench on the line in walking order: at the closest point of the line's first pass by
 * that bench after the previous one. "First pass" matters on a loop, where the line comes back to
 * the first bench at the very end, and on out-and-back stretches that pass a bench twice.
 * Throws if a bench is never reached, so a broken walk fails the build.
 */
export function planWalk<B extends { slug: string; location: LatLng }>(track: [number, number][], benches: B[]): WalkPlan<B> {
  const along = cumulative(track);
  const meters = along.at(-1) ?? 0;
  const stops: PlannedStop<B>[] = [];
  let from = 0;
  for (const [i, bench] of benches.entries()) {
    // A pass is a run of points within REACH_METERS; it counts once it comes within ARRIVE_METERS.
    // So walking along a parallel street first doesn't count as reaching the bench.
    let best = -1;
    let bestDistance = Infinity;
    for (let j = from; j < track.length; j++) {
      const d = distanceMeters(bench.location, point(track[j]));
      if (d <= REACH_METERS) {
        if (d < bestDistance) {
          bestDistance = d;
          best = j;
        }
      } else if (best >= 0) {
        if (bestDistance <= ARRIVE_METERS) break; // the line has moved on from this visit
        best = -1; // only passed nearby; keep looking for the real visit
        bestDistance = Infinity;
      }
    }
    if (best < 0 || bestDistance > ARRIVE_METERS) {
      throw new Error(`walk line never comes within ${ARRIVE_METERS} m of ${bench.slug} after the previous bench`);
    }
    const previous = stops.at(-1);
    stops.push({ n: i + 1, bench, along: along[best], leg: previous ? along[best] - previous.along : along[best] });
    from = best;
  }
  const last = stops.at(-1);
  const loop = distanceMeters(point(track[0]), point(track.at(-1)!)) <= 20;
  return { meters, stops, home: last ? meters - last.along : 0, loop };
}

/** "About 1 hr 35 min" style, rounded to 5 minutes. */
export function walkingTime(meters: number): string {
  const minutes = Math.max(5, Math.round(meters / WALK_METERS_PER_MINUTE / 5) * 5);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} hr` : `${h} hr ${m} min`;
}
