import path from "node:path";
import { getWalk, getWalks, walkTitle } from "@/lib/content/walks";
import { shareImageFrom, shareSize } from "@/lib/share-image";
import { site } from "@/lib/site";

// A walk's link preview: the route map `npm run route` draws, with the walk's name on it.
export const size = shareSize;
export const contentType = "image/png";
export const alt = "Map of the walk with its benches numbered in order";

export function generateStaticParams() {
  return getWalks().map((w) => ({ id: w.id }));
}

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const walk = getWalk((await params).id);
  if (!walk) return new Response("Not found", { status: 404 });
  return shareImageFrom({
    file: path.join(process.cwd(), "routes", `${walk.id}.png`),
    kicker: `${site.name} · bench walk`,
    title: walkTitle(walk),
  });
}
