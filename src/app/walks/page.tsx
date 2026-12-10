import type { Metadata } from "next";
import Link from "next/link";
import { WalkCard } from "@/components/walk-parts";
import { getWalks } from "@/lib/content/walks";

export const ensureStatic = "navigation";

export const metadata: Metadata = {
  title: "Bench walks",
  description: "Walks around FishHawk Ranch that string favorite benches together, with a map and a GPX file for your walking app.",
  alternates: { canonical: "/walks" },
};

export default function WalksPage() {
  const walks = getWalks();
  return (
    <div className="frame pt-12 sm:pt-16">
      <h1 className="display text-5xl sm:text-6xl">Bench walks</h1>
      <p className="lede mt-5">
        Routes that link benches worth sitting on, mostly along sidewalks and paths. Walk the whole thing or stop at whichever
        view you like best.
      </p>
      {walks.length > 0 ? (
        <ul className="mt-10 grid gap-8">
          {walks.map((w) => (
            <li key={w.id}>
              <WalkCard walk={w} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-10 rounded-lg border border-rule bg-paper-raised p-6 text-ink-soft">
          No walks yet. The first one is on its way; in the meantime, <Link href="/map">the map</Link> has every bench.
        </p>
      )}
      <p className="meta mt-10">
        Have a route you love? <Link href="/contact">Suggest a walk</Link>.
      </p>
    </div>
  );
}
