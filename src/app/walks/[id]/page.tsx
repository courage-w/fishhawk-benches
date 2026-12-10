import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { blur, featureLine } from "@/components/bench-parts";
import { DownloadIcon } from "@/components/icons";
import { JsonLd } from "@/components/json-ld";
import { ShareControls } from "@/components/share-controls";
import { ShowOnMap, WalkMap, type WalkMapStop } from "@/components/walk-map";
import { walkFacts, walkSummary, WalkStats } from "@/components/walk-parts";
import { photoSrc } from "@/lib/content/parse";
import { getWalk, getWalks, walkTitle } from "@/lib/content/walks";
import { formatWalkingDistance } from "@/lib/geo";
import { thumbUrl } from "@/lib/images";
import { absoluteUrl, site } from "@/lib/site";
import { walkingTime } from "@/lib/walk-plan";

export const ensureStatic = "navigation";

export function generateStaticParams() {
  return getWalks().map((w) => ({ id: w.id }));
}

export async function generateMetadata({ params }: PageProps<"/walks/[id]">): Promise<Metadata> {
  const walk = getWalk((await params).id);
  if (!walk) return { title: "Walk not found" };
  const title = walkTitle(walk);
  const description = `${walkSummary(walk)} Follow it on the map or download the GPX for your walking app.`;
  const path = `/walks/${walk.id}`;
  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: { type: "article", title, description, url: path },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function WalkPage({ params }: PageProps<"/walks/[id]">) {
  const walk = getWalk((await params).id);
  if (!walk) notFound();

  const title = walkTitle(walk);
  const url = absoluteUrl(`/walks/${walk.id}`);
  const facts = walkFacts(walk);
  const total = walk.stops.length;
  const mapStops: WalkMapStop[] = walk.stops.map(({ n, bench }) => {
    const photo = bench.view ?? bench.photos[0];
    return { n, slug: bench.slug, title: bench.title, lat: bench.location.lat, lng: bench.location.lng, thumb: photo ? thumbUrl(photoSrc(bench.slug, photo)) : null };
  });

  return (
    <article>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Walks", item: absoluteUrl("/walks") },
            { "@type": "ListItem", position: 2, name: title, item: url },
          ],
        }}
      />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "ItemList",
          name: title,
          description: walkSummary(walk),
          numberOfItems: total,
          itemListOrder: "https://schema.org/ItemListOrderAscending",
          itemListElement: walk.stops.map(({ n, bench }) => ({
            "@type": "ListItem",
            position: n,
            name: bench.title,
            url: absoluteUrl(`/benches/${bench.slug}`),
          })),
        }}
      />

      <header className="frame pt-10 pb-8 sm:pt-14">
        <nav aria-label="Breadcrumb" className="meta">
          <Link href="/walks" className="inline-flex min-h-11 items-center">
            Walks
          </Link>
          <span aria-hidden="true"> / </span>
          <span aria-current="page">{title}</span>
        </nav>
        <p className="sign mt-4 text-moss">Bench walk</p>
        <h1 className="display mt-2 text-[2.5rem] sm:text-6xl">{title}</h1>
        <p className="lede mt-5">
          {walkSummary(walk)} Sit down as often as you like: every stop is a bench with a view.
        </p>

        <WalkStats walk={walk} className="mt-8" />

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <a
            href={`/walks/${walk.id}/gpx`}
            download={`fishhawk-${walk.id}.gpx`}
            className="inline-flex min-h-11 items-center gap-2 rounded-md bg-pond px-5 font-sans font-semibold text-paper-raised no-underline hover:bg-pond-deep"
          >
            <DownloadIcon className="h-5 w-5" />
            Download the GPX
          </a>
          <a href="#stops" className="inline-flex min-h-11 items-center rounded-md border border-rule bg-paper-raised px-4 font-sans text-ui no-underline hover:border-pond">
            See the {total} stops
          </a>
        </div>
        <p className="meta mt-3">For Strava, Komoot, AllTrails and other walking apps. Each bench is saved as a waypoint.</p>
      </header>

      <section aria-labelledby="map-heading" className="frame">
        <h2 id="map-heading" className="sr-only">
          Map of the walk
        </h2>
        <WalkMap track={walk.track} stops={mapStops} label={`Map of ${title}, with the ${total} benches numbered in walking order`} />
        <p className="meta mt-3">
          The line follows sidewalks and paths where OpenStreetMap has them. Numbers are the benches in walking order
          {walk.loop ? "; the dark pin is where it starts and finishes." : "."}
        </p>
      </section>

      <div className="frame mt-16 grid gap-14 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <section aria-labelledby="stops-heading" id="stops" className="min-w-0 scroll-mt-6">
          <h2 id="stops-heading" className="border-b border-rule pb-3 text-3xl">
            The benches, in order
          </h2>
          <ol className="stop-list mt-8 grid gap-10">
            {walk.stops.map(({ n, bench, along, leg }) => {
              const photo = bench.view ?? bench.photos[0];
              return (
                <li key={n} id={`stop-${n}`} className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-x-4 scroll-mt-6">
                  <span className="stop-number" data-start={n === 1} aria-hidden="true">
                    {n}
                  </span>
                  <div className="min-w-0">
                    <p className="sign text-ink-soft">
                      {n === 1
                        ? walk.loop
                          ? "Start and finish"
                          : "Start"
                        : `${formatWalkingDistance(leg)} from bench ${n - 1} · ${formatWalkingDistance(along)} in`}
                    </p>
                    <h3 className="mt-1 text-[1.65rem] leading-tight">
                      <span className="sr-only">Bench {n} of {total}: </span>
                      <Link href={`/benches/${bench.slug}`} className="text-ink no-underline hover:text-pond hover:underline">
                        {bench.title}
                      </Link>
                    </h3>
                    <div className="mt-4 grid gap-4 sm:grid-cols-[minmax(0,15rem)_1fr] sm:gap-6">
                      <Link href={`/benches/${bench.slug}`} tabIndex={-1} aria-hidden="true" className="group photo-frame block aspect-[4/3] overflow-hidden rounded-lg">
                        <Image
                          src={photoSrc(bench.slug, photo)}
                          alt=""
                          width={photo.width}
                          height={photo.height}
                          sizes="(max-width: 640px) 100vw, 240px"
                          className="h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.03]"
                          {...blur(bench.slug, photo.file)}
                        />
                      </Link>
                      <div>
                        <p className="text-ink-soft">{bench.summary}</p>
                        <p className="meta mt-2">{featureLine(bench)}.</p>
                        <div className="mt-3">
                          <ShowOnMap n={n} title={bench.title} />
                        </div>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
          {walk.loop && (
            <p className="mt-10 flex items-center gap-4 border-t border-rule pt-6">
              <span className="stop-number" data-start="true" aria-hidden="true">
                1
              </span>
              <span>
                <span className="sign block text-ink-soft">
                  {formatWalkingDistance(walk.home)} from bench {total} · {formatWalkingDistance(walk.meters)} in all
                </span>
                <span className="block">
                  Back to <Link href={`/benches/${walk.stops[0].bench.slug}`}>{walk.stops[0].bench.title}</Link>, where you started.
                </span>
              </span>
            </p>
          )}
        </section>

        <aside className="grid content-start gap-10 lg:sticky lg:top-6">
          <section aria-labelledby="glance-heading">
            <h2 id="glance-heading" className="text-2xl">
              Along the way
            </h2>
            <ul className="mt-4 divide-y divide-rule border-y border-rule font-sans text-ui">
              <li className="flex justify-between gap-4 py-2.5">
                <span>Water views</span>
                <span className="tabular-nums">
                  {facts.water} of {total} benches
                </span>
              </li>
              <li className="flex justify-between gap-4 py-2.5">
                <span>Some shade or more</span>
                <span className="tabular-nums">
                  {facts.shade} of {total} benches
                </span>
              </li>
              <li className="flex justify-between gap-4 py-2.5">
                <span>Trash can beside it</span>
                <span className="tabular-nums">
                  {facts.trash} of {total} benches
                </span>
              </li>
            </ul>
          </section>

          <section aria-labelledby="gpx-heading">
            <h2 id="gpx-heading" className="text-2xl">
              Taking it with you
            </h2>
            <ol className="mt-4 grid list-decimal gap-2 pl-5 text-ink-soft">
              <li>Download the GPX file.</li>
              <li>Open or import it in your walking or running app.</li>
              <li>Follow the line; each bench shows up as a named point.</li>
            </ol>
            <p className="meta mt-3">
              About {walkingTime(walk.meters)} at an easy pace, plus however long you sit. Bring water on warm days.
            </p>
          </section>

          <section aria-labelledby="share-heading">
            <h2 id="share-heading" className="text-2xl">
              Share this walk
            </h2>
            <div className="mt-4">
              <ShareControls url={url} title={`${title} | ${site.name}`} />
            </div>
          </section>
        </aside>
      </div>
    </article>
  );
}
