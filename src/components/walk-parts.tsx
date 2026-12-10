// Server-rendered pieces shared by the walk page, the walks list and the home page.
import Image from "next/image";
import Link from "next/link";
import { blur } from "./bench-parts";
import { photoSrc } from "@/lib/content/parse";
import { walkTitle, type Walk } from "@/lib/content/walks";
import { formatWalkingDistance } from "@/lib/geo";
import { walkingTime } from "@/lib/walk-plan";

export const km = (meters: number) => `${(meters / 1000).toFixed(1)} km`;

/** What the benches along a walk have, counted from their features. */
export function walkFacts(walk: Walk) {
  const benches = walk.stops.map((s) => s.bench);
  return {
    water: benches.filter((b) => b.features.waterView).length,
    shade: benches.filter((b) => b.features.shade !== "none").length,
    trash: benches.filter((b) => b.features.trashCan).length,
  };
}

/** One sentence for listings and link previews, built from the data so it can't drift. */
export function walkSummary(walk: Walk): string {
  const start = walk.stops[0].bench.title;
  return walk.loop
    ? `A ${formatWalkingDistance(walk.meters)} loop past ${walk.stops.length} benches, starting and ending at ${start}.`
    : `A ${formatWalkingDistance(walk.meters)} walk past ${walk.stops.length} benches, starting at ${start}.`;
}

/** Distance, time, benches and start, as a road-sign style fact strip. */
export function WalkStats({ walk, className = "" }: { walk: Walk; className?: string }) {
  const items: [string, string, string?][] = [
    ["Distance", formatWalkingDistance(walk.meters), km(walk.meters)],
    ["Walking time", `About ${walkingTime(walk.meters)}`, "without stops"],
    ["Benches", String(walk.stops.length)],
    [walk.loop ? "Start and finish" : "Start", walk.stops[0].bench.title],
  ];
  return (
    <dl className={`grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-rule bg-rule sm:grid-cols-4 ${className}`}>
      {items.map(([term, value, note]) => (
        <div key={term} className="flex flex-col gap-1 bg-paper-raised px-4 py-3.5">
          <dt className="sign text-ink-soft">{term}</dt>
          <dd className="text-xl leading-tight">
            {value}
            {note && <span className="meta mt-0.5 block">{note}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A walk in a listing: a filmstrip of the first benches' views, then the words. */
export function WalkCard({ walk, headingLevel = 2 }: { walk: Walk; headingLevel?: 2 | 3 }) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const strip = walk.stops.slice(0, 4);
  const href = `/walks/${walk.id}`;
  return (
    <article className="group grid gap-6 rounded-lg border border-rule bg-paper-raised p-4 sm:p-6 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] md:items-center md:gap-8">
      <Link href={href} tabIndex={-1} aria-hidden="true" className="grid grid-cols-4 gap-1.5 overflow-hidden rounded-md">
        {strip.map(({ n, bench }) => {
          const photo = bench.view ?? bench.photos[0];
          return (
            <span key={n} className="photo-frame relative block aspect-[3/4] overflow-hidden">
              <Image
                src={photoSrc(bench.slug, photo)}
                alt=""
                width={photo.width}
                height={photo.height}
                sizes="(max-width: 768px) 25vw, 160px"
                className="h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.04]"
                {...blur(bench.slug, photo.file)}
              />
              <span className="stop-number absolute top-1.5 left-1.5 scale-75" data-start={n === 1}>
                {n}
              </span>
            </span>
          );
        })}
      </Link>
      <div>
        <p className="sign text-moss">Bench walk</p>
        <Heading className="mt-1 text-[2rem] leading-[1.1] tracking-[-0.01em]">
          <Link href={href} className="text-ink no-underline hover:text-pond hover:underline">
            {walkTitle(walk)}
          </Link>
        </Heading>
        <p className="mt-2 text-ink-soft">{walkSummary(walk)}</p>
        <p className="meta mt-3">
          {formatWalkingDistance(walk.meters)} ({km(walk.meters)}) · about {walkingTime(walk.meters)} on foot
        </p>
      </div>
    </article>
  );
}
