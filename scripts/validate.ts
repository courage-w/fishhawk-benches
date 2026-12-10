/**
 * Checks every bench and trash spot before publishing.
 *   npm run validate
 * Exits non-zero on errors. Warnings (drafts, missing panorama, odd photo sizes) don't fail.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { loadContent, placeholderFor } from "../src/lib/content/load.ts";
import { distanceMeters } from "../src/lib/geo.ts";
import { site } from "../src/lib/site.ts";
import {
  checkTrack,
  toGpx,
  type BenchStop,
  type RouteFile,
} from "./lib/route.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const { benches, trash, wishes, errors } = loadContent();
const warnings: string[] = [];

for (const bench of benches) {
  const where = `content/benches/${bench.slug}.md`;
  if (bench.status === "draft")
    warnings.push(`${where}: still a draft (won't appear on the site)`);
  if (!bench.panorama) warnings.push(`${where}: no panorama photo`);
  else if (!bench.panorama.seatView && bench.view)
    warnings.push(
      `${where}: panorama has no seat-view lines yet (run \`npm run locate-views\`)`,
    );
  if (bench.facingDegrees === null)
    warnings.push(
      `${where}: facing direction unknown (no heading on the view photo)`,
    );
  if (/!\[|<[a-z]/i.test(bench.body))
    errors.push(
      `${where}: body must not contain images or HTML; use the photos list`,
    );

  for (const photo of bench.photos) {
    if (!placeholderFor(bench.slug, photo.file))
      warnings.push(
        `${where}: ${photo.file} has no loading preview (run \`npm run placeholders\`)`,
      );
    const file = path.join(ROOT, "public", "photos", bench.slug, photo.file);
    try {
      const meta = await sharp(file).metadata();
      if (meta.width !== photo.width || meta.height !== photo.height) {
        errors.push(
          `${where}: ${photo.file} is ${meta.width}x${meta.height} but the file says ${photo.width}x${photo.height}`,
        );
      }
      if (meta.exif || meta.xmp)
        errors.push(
          `${where}: ${photo.file} still has EXIF/XMP metadata (may include GPS)`,
        );
    } catch {
      // Missing files are already reported by loadContent().
    }
  }

  for (const other of benches) {
    if (
      other.slug < bench.slug &&
      distanceMeters(other.location, bench.location) < 10
    ) {
      warnings.push(
        `${where}: within 10 m of ${other.slug}; is it the same bench?`,
      );
    }
  }
}

for (const spot of trash) {
  if (!spot.photo) continue;
  const meta = await sharp(
    path.join(ROOT, "public", "photos", "trash", spot.photo),
  )
    .metadata()
    .catch(() => null);
  if (meta?.exif || meta?.xmp)
    errors.push(
      `content/trash-cans.json ${spot.id}: photo still has EXIF/XMP metadata`,
    );
}

for (const wish of wishes) {
  if (!wish.photo) continue;
  const meta = await sharp(
    path.join(ROOT, "public", "photos", "wishes", wish.photo),
  )
    .metadata()
    .catch(() => null);
  if (meta?.exif || meta?.xmp)
    errors.push(
      `content/bench-wishes.json ${wish.id}: photo still has EXIF/XMP metadata`,
    );
}

// Walking routes (routes/*.json → .gpx + .png via `npm run route`): the benches must still
// exist, the line must reach every seat, and the GPX must match the bench content.
const routesDir = path.join(ROOT, "routes");
for (const file of fs.existsSync(routesDir)
  ? fs.readdirSync(routesDir).filter((f) => f.endsWith(".json"))
  : []) {
  const where = `routes/${file}`;
  const route = JSON.parse(
    fs.readFileSync(path.join(routesDir, file), "utf8"),
  ) as RouteFile;
  const stops: BenchStop[] = [];
  for (const slug of route.benches) {
    const bench = benches.find((b) => b.slug === slug);
    if (!bench) errors.push(`${where}: no bench called ${slug}`);
    else if (bench.status !== "published")
      errors.push(`${where}: ${slug} is a draft`);
    else stops.push({ slug, title: bench.title, location: bench.location });
  }
  if (stops.length !== route.benches.length) continue;
  for (const problem of checkTrack(route.track ?? [], stops))
    errors.push(`${where}: ${problem}`);

  const gpxPath = path.join(routesDir, file.replace(/\.json$/, ".gpx"));
  const gpx = fs.existsSync(gpxPath) ? fs.readFileSync(gpxPath, "utf8") : null;
  const stale = `${path.relative(ROOT, gpxPath)} is out of date with the bench content (run \`npm run route\`)`;
  if (!gpx) errors.push(`${where}: no GPX yet (run \`npm run route\`)`);
  else {
    const host = gpx.match(/<link href="(https?:\/\/[^/"]+)/)?.[1];
    if (!host) errors.push(stale);
    else {
      if (gpx !== toGpx(route, stops, host)) errors.push(stale);
      if (!site.url.includes("localhost") && host !== site.url)
        errors.push(
          `${path.relative(ROOT, gpxPath)} links to ${host}, not ${site.url} (run \`npm run route\`)`,
        );
    }
  }
}

const published = benches.filter((b) => b.status === "published").length;
console.log(
  `${published} published bench(es), ${benches.length - published} draft(s), ${trash.length} trash spot(s), ${wishes.length} bench wish(es).`,
);
for (const w of warnings) console.log(`  warning: ${w}`);
for (const e of errors) console.error(`  error:   ${e}`);
if (errors.length > 0) {
  console.error(`\n${errors.length} problem(s) to fix before publishing.`);
  process.exit(1);
}
console.log("Content looks good.");
