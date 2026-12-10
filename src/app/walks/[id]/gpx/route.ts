import { getWalks, walkGpx } from "@/lib/content/walks";

// The walk as a GPX file for walking apps. Written by `npm run route` and checked by
// `npm run validate`, so it always matches the benches. Prerendered for every walk.
export function generateStaticParams() {
  return getWalks().map((w) => ({ id: w.id }));
}

export async function GET(_request: Request, { params }: RouteContext<"/walks/[id]/gpx">) {
  const { id } = await params;
  const gpx = walkGpx(id);
  if (!gpx) return new Response("No such walk", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  return new Response(gpx, {
    headers: {
      "Content-Type": "application/gpx+xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="fishhawk-${id}.gpx"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
