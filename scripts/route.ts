/**
 * Builds the bench walking routes in routes/*.json into a GPX file (for Strava and GPS apps)
 * and a map picture, using the bench content as the source for names, spots and links.
 *
 *   NEXT_PUBLIC_SITE_URL=https://fishhawk-benches.vercel.app npm run route
 *   npm run route -- --rebuild    re-route the walk along OpenStreetMap paths and sidewalks
 *   npm run route -- --refresh    also re-download the OpenStreetMap data (cached in .route-cache/)
 *
 * Map data and tiles © OpenStreetMap contributors (ODbL); the picture carries that credit.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { loadContent } from "../src/lib/content/load.ts";
import { site } from "../src/lib/site.ts";
import {
  buildGraph,
  buildTrack,
  checkTrack,
  toGpx,
  trackLength,
  type BenchStop,
  type RouteFile,
} from "./lib/route.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const ROUTES = path.join(ROOT, "routes");
const CACHE = path.join(ROOT, ".route-cache");
const USER_AGENT = "fishhawk-benches-route-builder/1.0";
const args = new Set(process.argv.slice(2));

if (new URL(site.url).hostname === "localhost") {
  console.error(
    "Set NEXT_PUBLIC_SITE_URL to the live site (e.g. https://fishhawk-benches.vercel.app) so the GPX links work.",
  );
  process.exit(1);
}

const { benches } = loadContent();
const bySlug = new Map(benches.map((b) => [b.slug, b]));
fs.mkdirSync(CACHE, { recursive: true });

async function main() {
  for (const file of fs
    .readdirSync(ROUTES)
    .filter((f) => f.endsWith(".json"))) {
    const id = file.replace(/\.json$/, "");
    const jsonPath = path.join(ROUTES, file);
    const route = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as RouteFile;
    const stops: BenchStop[] = route.benches.map((slug) => {
      const bench = bySlug.get(slug);
      if (!bench || bench.status !== "published")
        throw new Error(`${file}: ${slug} is not a published bench`);
      return { slug, title: bench.title, location: bench.location };
    });

    if (args.has("--rebuild") || args.has("--refresh") || !route.track) {
      const ways = await osmWays(stops, args.has("--refresh"));
      route.track = buildTrack(buildGraph(ways), stops);
      fs.writeFileSync(
        jsonPath,
        JSON.stringify({ ...route, track: route.track }, null, 0).replace(
          /\],\[/g,
          "],\n[",
        ) + "\n",
      );
    }

    const problems = checkTrack(route.track, stops);
    if (problems.length) {
      for (const p of problems) console.error(`  ${file}: ${p}`);
      process.exit(1);
    }
    fs.writeFileSync(
      path.join(ROUTES, `${id}.gpx`),
      toGpx(route, stops, site.url),
    );
    await renderMap(route, stops, path.join(ROUTES, `${id}.png`));
    console.log(
      `${id}: ${(trackLength(route.track) / 1000).toFixed(1)} km, ${stops.length} benches → routes/${id}.gpx, routes/${id}.png`,
    );
  }
}

// ---------------------------------------------------------------- OpenStreetMap data

async function osmWays(stops: BenchStop[], refresh: boolean) {
  const cached = path.join(CACHE, "osm.json");
  if (!refresh && fs.existsSync(cached))
    return JSON.parse(fs.readFileSync(cached, "utf8")).elements;
  const lats = stops.map((s) => s.location.lat);
  const lngs = stops.map((s) => s.location.lng);
  const pad = 0.01; // about 1 km, so detours around ponds are still on the graph
  const bbox = [
    Math.min(...lats) - pad,
    Math.min(...lngs) - pad,
    Math.max(...lats) + pad,
    Math.max(...lngs) + pad,
  ].join(",");
  const res = await fetch("https://overpass-api.de/api/interpreter", {
    method: "POST",
    headers: {
      "User-Agent": USER_AGENT,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      data: `[out:json][timeout:60];way["highway"](${bbox});out geom tags;`,
    }),
  });
  if (!res.ok)
    throw new Error(
      `Overpass API answered ${res.status}; try again in a minute`,
    );
  const text = await res.text();
  fs.writeFileSync(cached, text);
  return JSON.parse(text).elements;
}

// ---------------------------------------------------------------- map picture

const W = 1200,
  H = 900,
  MAP_W = 820,
  PAD = 48,
  R = 13;
const COLOR = {
  paper: "#f8f9f5",
  ink: "#1b2621",
  soft: "#4a5751",
  pond: "#1d5c64",
  deep: "#14434a",
  rule: "#d3d9cf",
};

const worldX = (lng: number, z: number) => ((lng + 180) / 360) * 256 * 2 ** z;
const worldY = (lat: number, z: number) => {
  const φ = (lat * Math.PI) / 180;
  return (
    ((1 - Math.log(Math.tan(φ) + 1 / Math.cos(φ)) / Math.PI) / 2) * 256 * 2 ** z
  );
};

async function tile(z: number, x: number, y: number): Promise<Buffer> {
  const file = path.join(CACHE, "tiles", `${z}-${x}-${y}.png`);
  if (fs.existsSync(file)) return fs.readFileSync(file);
  const res = await fetch(`https://tile.openstreetmap.org/${z}/${x}/${y}.png`, {
    headers: { "User-Agent": USER_AGENT },
  });
  if (!res.ok) throw new Error(`tile ${z}/${x}/${y}: ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return buf;
}

async function renderMap(route: RouteFile, stops: BenchStop[], out: string) {
  const track = route.track!;
  const lats = track.map((p) => p[0]);
  const lngs = track.map((p) => p[1]);
  // Largest zoom where the whole walk fits, leaving room for the credit line at the bottom.
  let z = 18;
  while (
    z > 12 &&
    (worldX(Math.max(...lngs), z) - worldX(Math.min(...lngs), z) >
      MAP_W - 2 * PAD ||
      worldY(Math.min(...lats), z) - worldY(Math.max(...lats), z) >
        H - 2 * PAD - 30)
  )
    z--;
  const cx = (worldX(Math.max(...lngs), z) + worldX(Math.min(...lngs), z)) / 2;
  const cy =
    (worldY(Math.min(...lats), z) + worldY(Math.max(...lats), z)) / 2 - 12;
  const x0 = Math.round(cx - MAP_W / 2),
    y0 = Math.round(cy - H / 2);
  const px = (lat: number, lng: number) =>
    [worldX(lng, z) - x0, worldY(lat, z) - y0] as const;

  // Tile mosaic, cropped to the map panel.
  const tx0 = Math.floor(x0 / 256),
    ty0 = Math.floor(y0 / 256);
  const tx1 = Math.floor((x0 + MAP_W) / 256),
    ty1 = Math.floor((y0 + H) / 256);
  const tiles = [];
  for (let tx = tx0; tx <= tx1; tx++)
    for (let ty = ty0; ty <= ty1; ty++)
      tiles.push({
        input: await tile(z, tx, ty),
        left: (tx - tx0) * 256,
        top: (ty - ty0) * 256,
      });
  const mosaic = await sharp({
    create: {
      width: (tx1 - tx0 + 1) * 256,
      height: (ty1 - ty0 + 1) * 256,
      channels: 4,
      background: "#ffffff",
    },
  })
    .composite(tiles)
    .png()
    .toBuffer();
  const base = await sharp(mosaic)
    .extract({
      left: x0 - tx0 * 256,
      top: y0 - ty0 * 256,
      width: MAP_W,
      height: H,
    })
    .modulate({ saturation: 0.6 })
    .toBuffer();

  // Number labels: start on each bench, then push overlapping ones apart; a thin line
  // leads back to the real spot when a label had to move.
  const anchors = stops.map((s) => px(s.location.lat, s.location.lng));
  const labels = anchors.map(([x, y]) => [x, y]);
  for (let it = 0; it < 400; it++) {
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) {
        let dx = labels[j][0] - labels[i][0],
          dy = labels[j][1] - labels[i][1];
        if (dx === 0 && dy === 0) {
          dx = j - i;
          dy = i - j;
        }
        const d = Math.hypot(dx, dy),
          min = 2 * R + 8;
        if (d < min) {
          const push = (min - d) / 2 / d;
          labels[i][0] -= dx * push;
          labels[i][1] -= dy * push;
          labels[j][0] += dx * push;
          labels[j][1] += dy * push;
        }
      }
      // Gentle pull back toward the bench, but never closer than a label's width once moved.
      labels[i][0] += (anchors[i][0] - labels[i][0]) * 0.02;
      labels[i][1] += (anchors[i][1] - labels[i][1]) * 0.02;
    }
  }
  // Moved labels sit a clear distance away so the leader line is visible.
  labels.forEach((l, i) => {
    const [ax, ay] = anchors[i];
    const d = Math.hypot(l[0] - ax, l[1] - ay);
    if (d > 3 && d < 3 * R) {
      l[0] = ax + ((l[0] - ax) / d) * 3 * R;
      l[1] = ay + ((l[1] - ay) / d) * 3 * R;
    }
  });
  for (let it = 0; it < 200; it++)
    for (let i = 0; i < labels.length; i++)
      for (let j = i + 1; j < labels.length; j++) {
        const dx = labels[j][0] - labels[i][0],
          dy = labels[j][1] - labels[i][1];
        const d = Math.hypot(dx, dy) || 1,
          min = 2 * R + 6;
        if (d < min) {
          const push = (min - d) / 2 / d;
          labels[i][0] -= dx * push;
          labels[i][1] -= dy * push;
          labels[j][0] += dx * push;
          labels[j][1] += dy * push;
        }
      }

  const esc = (s: string) =>
    s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const line = track
    .map(([la, ln]) =>
      px(la, ln)
        .map((v) => v.toFixed(1))
        .join(","),
    )
    .join(" ");
  const font = `font-family="Segoe UI, Arial, sans-serif"`;
  const km = (trackLength(track) / 1000).toFixed(1);
  const credit = "© OpenStreetMap contributors";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <rect x="0" y="0" width="${MAP_W}" height="${H}" fill="#ffffff" opacity="0.25"/>
  <polyline points="${line}" fill="none" stroke="#ffffff" stroke-width="9" stroke-linejoin="round" stroke-linecap="round"/>
  <polyline points="${line}" fill="none" stroke="${COLOR.pond}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>
  ${anchors
    .map(([x, y], i) => {
      const [lx, ly] = labels[i];
      const moved = Math.hypot(lx - x, ly - y) > 3;
      return `${moved ? `<line x1="${x}" y1="${y}" x2="${lx}" y2="${ly}" stroke="${COLOR.ink}" stroke-width="1.5"/><circle cx="${x}" cy="${y}" r="4" fill="${COLOR.ink}" stroke="#fff" stroke-width="1.5"/>` : ""}
  <circle cx="${lx}" cy="${ly}" r="${R}" fill="${COLOR.deep}" stroke="#ffffff" stroke-width="2.5"/>
  <text x="${lx}" y="${ly + 5}" text-anchor="middle" ${font} font-size="14" font-weight="700" fill="#ffffff">${i + 1}</text>`;
    })
    .join("\n")}
  <rect x="${MAP_W - 214}" y="${H - 28}" width="214" height="28" fill="${COLOR.paper}" opacity="0.92"/>
  <text x="${MAP_W - 10}" y="${H - 9}" text-anchor="end" ${font} font-size="13" fill="${COLOR.ink}">${esc(credit)}</text>
  <rect x="${MAP_W}" y="0" width="${W - MAP_W}" height="${H}" fill="${COLOR.paper}"/>
  <line x1="${MAP_W}" y1="0" x2="${MAP_W}" y2="${H}" stroke="${COLOR.rule}" stroke-width="2"/>
  <text x="${MAP_W + 28}" y="62" ${font} font-size="20" font-weight="700" fill="${COLOR.ink}">${esc(route.name)}</text>
  <text x="${MAP_W + 28}" y="94" ${font} font-size="16" fill="${COLOR.soft}">${km} km loop · ${stops.length} benches · starts and ends at 1</text>
  ${stops
    .map((s, i) => {
      const y = 150 + i * 46;
      return `<circle cx="${MAP_W + 42}" cy="${y}" r="${R}" fill="${COLOR.deep}"/>
  <text x="${MAP_W + 42}" y="${y + 5}" text-anchor="middle" ${font} font-size="14" font-weight="700" fill="#ffffff">${i + 1}</text>
  <text x="${MAP_W + 66}" y="${y + 6}" ${font} font-size="16" fill="${COLOR.ink}">${esc(s.title)}</text>`;
    })
    .join("\n")}
  <text x="${MAP_W + 28}" y="${H - 40}" ${font} font-size="13" fill="${COLOR.soft}">Mostly sidewalks and paths.</text>
  <text x="${MAP_W + 28}" y="${H - 20}" ${font} font-size="13" fill="${COLOR.soft}">Map data ${esc(credit)}</text>
</svg>`;

  await sharp({
    create: { width: W, height: H, channels: 4, background: COLOR.paper },
  })
    .composite([
      { input: base, left: 0, top: 0 },
      { input: Buffer.from(svg), left: 0, top: 0 },
    ])
    .png({ compressionLevel: 9 })
    .toFile(out);
}

await main();
