// Bench walks: routes/<id>.json (benches in order + the walked line) joined with the bench content.
// Server-side only (uses fs). A walk that names a missing or draft bench, or whose line misses a
// bench, stops the build with a readable message, like every other content problem.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { planWalk, walkFileSchema, type WalkPlan } from "../walk-plan.ts";
import { getBenches } from "./load.ts";
import type { Bench } from "./parse.ts";
import { SLUG_PATTERN } from "./schema.ts";

const ROUTES_DIR = path.join(process.cwd(), "routes");

export type Walk = WalkPlan<Bench> & {
  id: string;
  name: string;
  track: [number, number][];
};

let cache: Walk[] | null = null;

function loadWalks(): Walk[] {
  if (!existsSync(ROUTES_DIR)) return [];
  const published = new Map(getBenches().map((b) => [b.slug, b]));
  const walks: Walk[] = [];
  const problems: string[] = [];
  for (const file of readdirSync(ROUTES_DIR).filter((f) => f.endsWith(".json")).sort()) {
    const id = file.slice(0, -5);
    const where = `routes/${file}`;
    if (!SLUG_PATTERN.test(id)) {
      problems.push(`${where}: file name must be lowercase words joined by hyphens`);
      continue;
    }
    if (!existsSync(path.join(ROUTES_DIR, `${id}.gpx`))) {
      problems.push(`${where}: no GPX next to it (run \`npm run route\`)`);
      continue;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(path.join(ROUTES_DIR, file), "utf8"));
    } catch (e) {
      problems.push(`${where}: not valid JSON (${(e as Error).message})`);
      continue;
    }
    const parsed = walkFileSchema.safeParse(raw);
    if (!parsed.success) {
      problems.push(...parsed.error.issues.map((i) => `${where}: ${i.path.join(".") || "file"}: ${i.message}`));
      continue;
    }
    const missing = parsed.data.benches.filter((slug) => !published.has(slug));
    if (missing.length > 0) {
      problems.push(`${where}: not a published bench: ${missing.join(", ")}`);
      continue;
    }
    try {
      const plan = planWalk(parsed.data.track, parsed.data.benches.map((slug) => published.get(slug)!));
      walks.push({ id, name: parsed.data.name, track: parsed.data.track, ...plan });
    } catch (e) {
      problems.push(`${where}: ${(e as Error).message}`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`Walk problems (run \`npm run validate\`):\n  - ${problems.join("\n  - ")}`);
  }
  return walks;
}

export function getWalks(): Walk[] {
  // Re-read in development so edits show up; build once in production.
  if (!cache || process.env.NODE_ENV !== "production") cache = loadWalks();
  return cache;
}

export function getWalk(id: string): Walk | null {
  if (!SLUG_PATTERN.test(id)) return null;
  return getWalks().find((w) => w.id === id) ?? null;
}

/** The GPX that `npm run route` wrote (and `npm run validate` checks against the benches). */
export function walkGpx(id: string): string | null {
  if (!getWalk(id)) return null;
  return readFileSync(path.join(ROUTES_DIR, `${id}.gpx`), "utf8");
}

/** Shown in place of the file's name ("FishHawk favorite benches loop" → "Favorite benches loop"). */
export function walkTitle(walk: Pick<Walk, "name">): string {
  const short = walk.name.replace(/^FishHawk\s+/i, "");
  return short.charAt(0).toUpperCase() + short.slice(1);
}
