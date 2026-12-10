"use client";

import "leaflet/dist/leaflet.css";
import { useEffect, useRef, useState } from "react";
import type { CircleMarker, DivIcon, LayerGroup, Map as LeafletMap, Marker } from "leaflet";
import { bearingDegrees, compassPoint, distanceMeters } from "@/lib/geo";
import { groupByPixels, listNames, zoomToSeparate } from "@/lib/pin-groups";

export type MapBench = {
  slug: string;
  title: string;
  lat: number;
  lng: number;
  summary: string;
  trashCan: boolean;
  /** Tag slugs, used by the filter buttons. */
  tags: string[];
  thumb: string | null;
};

export type MapTrash = { id: string; lat: number; lng: number; dogBags: boolean; thumb: string | null };

export type MapWish = { id: string; lat: number; lng: number; note: string; thumb: string | null };

export type MapFilter = { slug: string; label: string };

type Props = {
  benches: MapBench[];
  trash?: MapTrash[];
  wishes?: MapWish[];
  /** Highlight this bench and centre on it. */
  activeSlug?: string;
  zoom?: number;
  className?: string;
  /** Show the "Benches / Trash cans / Dog bags / Wishes" checkboxes. */
  showToggles?: boolean;
  /** Tag buttons that narrow the benches shown (all chosen tags must match). */
  filters?: MapFilter[];
  /** Show the "Find the nearest bench" button. */
  locate?: boolean;
  label: string;
};

const BENCH_SVG =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 9.5h16M4 6.5h16M3 13h18M6 13v5M18 13v5M6 6.5v6.5M18 6.5v6.5"/></svg>';
const TRASH_SVG =
  '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M5 7h14M6.5 7l1 12h9l1-12"/></svg>';
const DOG_SVG =
  '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><ellipse cx="12" cy="16" rx="5" ry="4.2"/><circle cx="5.5" cy="10" r="2.2"/><circle cx="9.5" cy="5.8" r="2.2"/><circle cx="14.5" cy="5.8" r="2.2"/><circle cx="18.5" cy="10" r="2.2"/></svg>';

// Stable defaults: a fresh `[]` each render would re-run the map effect and rebuild the map.
const NO_TRASH: MapTrash[] = [];
const NO_WISHES: MapWish[] = [];
const NO_FILTERS: MapFilter[] = [];

const WALK_METERS_PER_MINUTE = 80;
/** Farther than this from every bench, the reader is probably not in FishHawk right now. */
const FAR_AWAY_METERS = 5000;
/** Stop waiting on the browser after this long (its own 15 s timeout only covers finding the position). */
const LOCATE_GIVE_UP_MS = 20_000;
/** Bench pins are 30px across; closer than this and they'd cover each other, so they share a numbered pin. */
const GROUP_RADIUS_PX = 34;
const MAX_ZOOM = 19;

function distanceText(meters: number) {
  return meters < 1000 ? `${Math.round(meters / 10) * 10} m` : `${(meters / 1000).toFixed(1)} km`;
}

// Popups are built with DOM APIs and textContent, never HTML strings, so content can't inject markup.
function popup(parts: { title: string; text?: string; href?: string; img?: string | null }) {
  const root = document.createElement("div");
  root.className = "grid gap-2 max-w-[14rem]";
  if (parts.img) {
    const img = document.createElement("img");
    img.src = parts.img;
    img.alt = "";
    img.width = 224;
    img.height = 168;
    img.className = "rounded-md object-cover aspect-[4/3] w-full";
    root.append(img);
  }
  const heading = document.createElement(parts.href ? "a" : "strong");
  heading.textContent = parts.title;
  if (parts.href) (heading as HTMLAnchorElement).href = parts.href;
  heading.className = "text-lg";
  root.append(heading);
  if (parts.text) {
    const p = document.createElement("span");
    p.textContent = parts.text;
    root.append(p);
  }
  return root;
}

// Lists benches that sit too close together to tell apart on the map, as plain links.
function groupPopup(items: { slug: string; title: string }[], zoomIn?: () => void) {
  const root = document.createElement("div");
  root.className = "grid gap-2 max-w-[15rem]";
  const heading = document.createElement("strong");
  heading.className = "text-lg";
  heading.textContent = `${items.length} benches close together`;
  root.append(heading);
  const list = document.createElement("ul");
  list.className = "pin-group-list";
  for (const item of items) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = `/benches/${item.slug}`;
    a.textContent = item.title;
    li.append(a);
    list.append(li);
  }
  root.append(list);
  if (zoomIn) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "pin-group-zoom";
    button.textContent = "Zoom in closer";
    button.addEventListener("click", zoomIn);
    root.append(button);
  }
  return root;
}

type Found = { slug: string; title: string; meters: number; direction: string } | { far: true; meters: number };

export function BenchMap({
  benches,
  trash = NO_TRASH,
  wishes = NO_WISHES,
  activeSlug,
  zoom,
  className = "h-96",
  showToggles,
  filters = NO_FILTERS,
  locate,
  label,
}: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<LeafletMap | null>(null);
  const layers = useRef<{ benches?: LayerGroup; trash?: LayerGroup; dog?: LayerGroup; wish?: LayerGroup }>({});
  const benchMarkers = useRef(new Map<string, Marker>());
  const youMarker = useRef<CircleMarker | null>(null);
  /** Bumped on each "find nearest" press, so a late answer from an abandoned attempt is ignored. */
  const locateAttempt = useRef(0);
  /** Slugs that pass the filters; read by the grouping, which runs on every zoom. */
  const visibleSlugs = useRef<Set<string>>(new Set(benches.map((b) => b.slug)));
  /** The nearest bench after "Find", drawn on its own in blaze even when neighbours are grouped. */
  const highlighted = useRef<string | null>(null);
  const regroup = useRef<((zoom?: number) => void) | null>(null);
  /** Builds a bench pin icon. Leaflet rebuilds a pin's element from its icon whenever the pin is
   *  re-added, so the blaze has to live in the icon, not in the element. */
  const benchIcon = useRef<((active: boolean) => DivIcon) | null>(null);
  const [ready, setReady] = useState(false);
  const [showBenches, setShowBenches] = useState(true);
  const [showTrash, setShowTrash] = useState(true);
  const [showDog, setShowDog] = useState(true);
  const [showWish, setShowWish] = useState(true);
  const [chosen, setChosen] = useState<string[]>([]);
  const [locating, setLocating] = useState(false);
  const [found, setFound] = useState<Found | null>(null);
  const [locateError, setLocateError] = useState("");
  const plainTrash = trash.filter((t) => !t.dogBags);
  const dogStations = trash.filter((t) => t.dogBags);
  const visible = benches.filter((b) => chosen.every((tag) => b.tags.includes(tag)));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let observer: ResizeObserver | undefined;
    let nearby: IntersectionObserver | undefined;
    const markers = benchMarkers.current;
    (async () => {
      try {
        // Start only when the map is about to scroll into view: maps further down a page then cost
        // no Leaflet script and no OpenStreetMap tile requests for readers who never get there.
        await new Promise<void>((resolve) => {
          if (!el.current || !("IntersectionObserver" in window)) return resolve();
          nearby = new IntersectionObserver(
            (entries) => {
              if (!entries.some((e) => e.isIntersecting)) return;
              nearby?.disconnect();
              resolve();
            },
            { rootMargin: "600px 0px" },
          );
          nearby.observe(el.current);
        });
        if (cancelled) return;
        // Leaflet touches `window` on import, so load it only in the browser.
        const L = (await import("leaflet")).default;
        if (cancelled || !el.current || map.current) return;

        const m = L.map(el.current, { scrollWheelZoom: false, zoomSnap: 0.5 });
        map.current = m;
        m.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        }).addTo(m);

        markers.clear();
        const benchLayer = L.layerGroup();
        const makeIcon = (active: boolean) =>
          L.divIcon({
            className: "",
            html: `<span class="pin pin-bench" data-active="${active}">${BENCH_SVG}</span>`,
            iconSize: [30, 30],
            iconAnchor: [15, 15],
            popupAnchor: [0, -14],
          });
        benchIcon.current = makeIcon;
        benches.forEach((b) => {
          const active = b.slug === activeSlug;
          const marker = L.marker([b.lat, b.lng], {
            title: b.title,
            alt: `Bench: ${b.title}`,
            keyboard: true,
            zIndexOffset: active ? 1000 : 0,
            icon: makeIcon(active),
          });
          const note = b.trashCan ? `${b.summary} Has a trash can beside it.` : b.summary;
          marker.bindPopup(
            popup({ title: b.title, text: active ? "You're looking at this one." : note, href: active ? undefined : `/benches/${b.slug}`, img: b.thumb }),
          );
          markers.set(b.slug, marker);
        });
        benchLayer.addTo(m);

        // Benches whose pins would overlap at this zoom share one numbered pin. Re-run on every zoom
        // and filter change; unchanged groupings leave the map alone so open popups stay open.
        let shownGroups: Marker[] = [];
        let shownKey = "";
        /** Which numbered pin each grouped bench is in right now. */
        const groupOf = new Map<string, Marker>();
        /** The open "N benches close together" list, if any; it goes stale when the groups change. */
        let listPopup: ReturnType<typeof L.popup> | null = null;
        const placePins = (zoom = m.getZoom()) => {
          const pinned = new Set([activeSlug, highlighted.current].filter((s): s is string => !!s));
          const loose = benches.filter((b) => visibleSlugs.current.has(b.slug) && !pinned.has(b.slug));
          const groups = groupByPixels(loose, (b) => m.project([b.lat, b.lng], zoom), GROUP_RADIUS_PX);
          const singles = new Set([...pinned].filter((s) => visibleSlugs.current.has(s)));
          for (const g of groups) if (g.length === 1) singles.add(g[0].slug);
          const key = groups.map((g) => g.map((b) => b.slug).join("+")).join(" ") + "|" + [...pinned].join(" ");
          if (key === shownKey) return;
          shownKey = key;
          if (listPopup) m.closePopup(listPopup);
          listPopup = null;
          groupOf.clear();

          for (const [slug, marker] of markers) {
            if (singles.has(slug)) benchLayer.addLayer(marker);
            else benchLayer.removeLayer(marker);
          }
          for (const old of shownGroups) benchLayer.removeLayer(old);
          shownGroups = groups
            .filter((g) => g.length > 1)
            .map((g) => {
              const names = listNames(g.map((b) => b.title));
              const center = L.latLngBounds(g.map((b) => [b.lat, b.lng] as [number, number])).getCenter();
              const marker = L.marker(center, {
                title: `${g.length} benches close together: ${names}`,
                alt: `${g.length} benches: ${names}`,
                keyboard: true,
                riseOnHover: true,
                icon: L.divIcon({
                  className: "",
                  html: `<span class="pin pin-group" data-count="${g.length}">${g.length}</span>`,
                  iconSize: [34, 34],
                  iconAnchor: [17, 17],
                }),
              });
              for (const b of g) groupOf.set(b.slug, marker);
              const list = () => {
                const now = m.getZoom();
                const closer = now < MAX_ZOOM ? () => m.setView(center, Math.min(MAX_ZOOM, now + 2)) : undefined;
                listPopup = L.popup({ offset: [0, -12] }).setLatLng(center).setContent(groupPopup(g, closer)).openOn(m);
              };
              // Zoom in until they split up: all the way apart if the map can, or else far enough to
              // frame them, which still splits off any that aren't stacked. List the ones that stay together.
              const open = (fromKeyboard: boolean) => {
                const now = m.getZoom();
                const project = (z: number) => (b: MapBench) => m.project([b.lat, b.lng], z);
                const apart = zoomToSeparate(g.map(project(now)), now, GROUP_RADIUS_PX, MAX_ZOOM);
                const stuck = groupByPixels(g, project(MAX_ZOOM), GROUP_RADIUS_PX).length === 1;
                const framed = Math.min(MAX_ZOOM, m.getBoundsZoom(L.latLngBounds(g.map((b) => [b.lat, b.lng] as [number, number])), false, L.point(96, 96)));
                const target = apart ?? framed;
                if (stuck || target <= now) return list();
                // Zooming replaces this pin, which would drop keyboard focus onto the page body.
                // Hand it to where the first of these benches is drawn now (the pins regroup on zoomend first).
                if (fromKeyboard) {
                  m.once("zoomend", () => {
                    const single = markers.get(g[0].slug);
                    const next = single && benchLayer.hasLayer(single) ? single : groupOf.get(g[0].slug);
                    next?.getElement()?.focus();
                  });
                }
                m.setView(center, target);
              };
              marker.on("click", () => open(false));
              // Leaflet only wires Enter for markers with a bound popup. This pin is a button, so take
              // Enter and Space on keydown, before Space can scroll the page.
              marker.on("add", () => {
                marker.getElement()?.addEventListener("keydown", (e) => {
                  if (e.key !== "Enter" && e.key !== " ") return;
                  e.preventDefault();
                  open(true);
                });
              });
              return marker;
            });
          for (const g of shownGroups) benchLayer.addLayer(g);
        };
        regroup.current = placePins;
        m.on("zoomend", () => placePins());

        const smallPins = (spots: MapTrash[], title: string, className: string, svg: string, text?: string) =>
          L.layerGroup(
            spots.map((t) =>
              L.marker([t.lat, t.lng], {
                title,
                alt: title,
                keyboard: true,
                // Small pins tuck under bench pins when they share a spot.
                zIndexOffset: -500,
                icon: L.divIcon({
                  className: "",
                  html: `<span class="pin ${className}">${svg}</span>`,
                  iconSize: [20, 20],
                  iconAnchor: [10, 10],
                  popupAnchor: [0, -10],
                }),
              }).bindPopup(popup({ title, text, img: t.thumb })),
            ),
          ).addTo(m);
        const trashLayer = smallPins(trash.filter((t) => !t.dogBags), "Trash can", "pin-trash", TRASH_SVG);
        const dogLayer = smallPins(trash.filter((t) => t.dogBags), "Dog bag station", "pin-dog", DOG_SVG, "Free bags and a trash can.");
        const wishLayer = L.layerGroup(
          wishes.map((w) =>
            L.marker([w.lat, w.lng], {
              title: "A bench would be nice here",
              alt: "Bench wish: no bench here yet",
              keyboard: true,
              icon: L.divIcon({
                className: "",
                html: `<span class="pin pin-wish">${BENCH_SVG}</span>`,
                iconSize: [30, 30],
                iconAnchor: [15, 15],
                popupAnchor: [0, -14],
              }),
            }).bindPopup(popup({ title: "A bench would be nice here", text: w.note, img: w.thumb })),
          ),
        ).addTo(m);
        layers.current = { benches: benchLayer, trash: trashLayer, dog: dogLayer, wish: wishLayer };
        setReady(true);

        // Frame the pins once the container has a real size; fitting at 0×0 jumps to max zoom.
        const active = benches.find((b) => b.slug === activeSlug);
        const points = [...benches, ...trash, ...wishes].map((p) => [p.lat, p.lng] as [number, number]);
        const frame = () => {
          m.invalidateSize();
          if (active) m.setView([active.lat, active.lng], zoom ?? 17);
          else if (points.length > 0) m.fitBounds(L.latLngBounds(points), { padding: [32, 32], maxZoom: 17 });
          else m.setView([27.8517, -82.2123], 15);
        };
        m.setView([27.8517, -82.2123], 15);
        placePins();
        let framed = false;
        observer = new ResizeObserver(([entry]) => {
          if (entry.contentRect.width === 0 || entry.contentRect.height === 0) return;
          if (!framed) {
            framed = true;
            // Lets tests (and anything else) know the first view has landed and pins are placed for it.
            m.once("moveend", () => el.current?.setAttribute("data-framed", "true"));
            frame();
          } else m.invalidateSize();
        });
        observer.observe(el.current);
        // Let readers scroll the page past the map; wheel zoom turns on after they click into it.
        m.on("focus click", () => m.scrollWheelZoom.enable());
        m.on("blur mouseout", () => m.scrollWheelZoom.disable());
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      nearby?.disconnect();
      observer?.disconnect();
      map.current?.remove();
      map.current = null;
      youMarker.current = null;
      regroup.current = null;
      benchIcon.current = null;
      markers.clear();
      setReady(false);
    };
  }, [benches, trash, wishes, activeSlug, zoom]);

  const visibleKey = visible.map((b) => b.slug).join(" ");
  useEffect(() => {
    const m = map.current;
    const { benches: b, trash: t, dog: d, wish: w } = layers.current;
    if (!ready || !m || !b || !t || !d || !w) return;
    // Bench pins follow both the "Benches" checkbox and the chosen filters.
    visibleSlugs.current = new Set(visibleKey ? visibleKey.split(" ") : []);
    regroup.current?.();
    if (showBenches) b.addTo(m);
    else b.remove();
    if (showTrash) t.addTo(m);
    else t.remove();
    if (showDog) d.addTo(m);
    else d.remove();
    if (showWish) w.addTo(m);
    else w.remove();
  }, [ready, visibleKey, showBenches, showTrash, showDog, showWish]);

  // Blaze marks the nearest bench; pass null to hand the blaze back.
  const highlight = (slug: string | null) => {
    const previous = highlighted.current;
    if (previous === slug) return;
    highlighted.current = slug;
    for (const s of [previous, slug]) {
      if (!s || s === activeSlug) continue;
      const marker = benchMarkers.current.get(s);
      const icon = benchIcon.current?.(s === slug);
      if (!marker || !icon) continue;
      marker.setZIndexOffset(s === slug ? 1000 : 0);
      // setIcon, not a DOM tweak: the pin may be inside a group right now, and Leaflet rebuilds
      // its element from the icon each time it comes back onto the map.
      marker.setIcon(icon);
    }
  };

  const toggleFilter = (slug: string) => {
    setFound(null);
    highlight(null);
    map.current?.closePopup();
    setChosen((c) => (c.includes(slug) ? c.filter((s) => s !== slug) : [...c, slug]));
  };

  // The position is used only here in the browser; it's never sent anywhere or stored.
  const findNearest = () => {
    setLocateError("");
    setFound(null);
    highlight(null);
    regroup.current?.();
    if (!("geolocation" in navigator)) {
      setLocateError("Your browser can't share its location, so this button can't help here.");
      return;
    }
    setLocating(true);
    const attempt = ++locateAttempt.current;
    // The browser's own timeout only starts once permission is given. If the permission prompt is
    // ignored, or a desktop browser has no way to find its location, no answer ever comes, so give up here.
    const watchdog = window.setTimeout(() => {
      if (locateAttempt.current !== attempt) return;
      locateAttempt.current++;
      setLocating(false);
      setLocateError(
        "Your browser didn't share a location. If it asked, choose Allow and try again. On a computer, location may also be off in system settings, and some browsers can't find it at all. This works best on a phone.",
      );
    }, LOCATE_GIVE_UP_MS);
    const current = () => {
      if (locateAttempt.current !== attempt) return false;
      window.clearTimeout(watchdog);
      return true;
    };
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        if (!current()) return;
        setLocating(false);
        const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        const pool = visible.length > 0 ? visible : benches;
        const ranked = pool
          .map((b) => ({ b, meters: distanceMeters(here, b) }))
          .sort((x, y) => x.meters - y.meters);
        const best = ranked[0];
        const m = map.current;
        if (!best || !m) return;
        if (best.meters > FAR_AWAY_METERS) {
          setFound({ far: true, meters: best.meters });
          return;
        }
        const L = (await import("leaflet")).default;
        // SVG attributes can't read CSS variables, so resolve the theme colours first.
        const css = getComputedStyle(document.documentElement);
        youMarker.current?.remove();
        youMarker.current = L.circleMarker([here.lat, here.lng], {
          radius: 9,
          color: css.getPropertyValue("--on-blaze").trim() || "#1b2621",
          weight: 3,
          fillColor: css.getPropertyValue("--blaze").trim() || "#f0c419",
          fillOpacity: 1,
        })
          .bindTooltip("You are here")
          .addTo(m);
        setShowBenches(true);
        highlight(best.b.slug);
        // Place the pins for the zoom we're about to land on, so the nearest bench stands alone
        // (and its popup stays open) instead of hiding in a group mid-animation.
        const bounds = L.latLngBounds([[here.lat, here.lng], [best.b.lat, best.b.lng]]);
        regroup.current?.(Math.min(18, m.getBoundsZoom(bounds, false, L.point(96, 96))));
        m.fitBounds(bounds, { padding: [48, 48], maxZoom: 18 });
        benchMarkers.current.get(best.b.slug)?.openPopup();
        setFound({
          slug: best.b.slug,
          title: best.b.title,
          meters: best.meters,
          direction: compassPoint(bearingDegrees(here, best.b)),
        });
      },
      (err) => {
        if (!current()) return;
        setLocating(false);
        setLocateError(
          err.code === err.PERMISSION_DENIED
            ? "Your browser said no to sharing your location. Allow it for this site. On an iPhone, also check Settings › Privacy & Security › Location Services › Safari Websites."
            : "Couldn't get your location just now. Try again in a moment.",
        );
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  };

  return (
    <div>
      {filters.length > 0 && (
        <div className="mb-3">
          <p id="map-filter-label" className="meta mb-2">
            Only show benches with…
          </p>
          <div role="group" aria-labelledby="map-filter-label" className="flex flex-wrap gap-2">
            {filters.map((f) => {
              const on = chosen.includes(f.slug);
              return (
                <button
                  key={f.slug}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleFilter(f.slug)}
                  className={`min-h-11 rounded-md border px-4 text-ui ${on ? "border-ink bg-ink font-semibold text-paper-raised" : "border-rule bg-paper-raised hover:border-pond"}`}
                >
                  {f.label}
                </button>
              );
            })}
          </div>
          <p className="meta mt-2" aria-live="polite">
            {chosen.length === 0
              ? `Showing all ${benches.length} benches.`
              : visible.length === 0
                ? "No bench has all of those yet. Try fewer filters."
                : `Showing ${visible.length} of ${benches.length} benches.`}
          </p>
        </div>
      )}
      {showToggles && (
        <fieldset className="mb-4 flex flex-wrap gap-x-6 gap-y-1 text-ui">
          <legend className="sr-only">Show on the map</legend>
          <label className="inline-flex min-h-11 cursor-pointer items-center gap-2">
            <input type="checkbox" checked={showBenches} onChange={(e) => setShowBenches(e.target.checked)} className="h-5 w-5 accent-[var(--pond)]" />
            <span className="pin pin-bench scale-75" aria-hidden="true" dangerouslySetInnerHTML={{ __html: BENCH_SVG }} />
            Benches ({visible.length})
          </label>
          <label className="inline-flex min-h-11 cursor-pointer items-center gap-2">
            <input type="checkbox" checked={showTrash} onChange={(e) => setShowTrash(e.target.checked)} className="h-5 w-5 accent-[var(--pond)]" />
            <span className="pin pin-trash" aria-hidden="true" dangerouslySetInnerHTML={{ __html: TRASH_SVG }} />
            Trash cans ({plainTrash.length})
          </label>
          {dogStations.length > 0 && (
            <label className="inline-flex min-h-11 cursor-pointer items-center gap-2">
              <input type="checkbox" checked={showDog} onChange={(e) => setShowDog(e.target.checked)} className="h-5 w-5 accent-[var(--pond)]" />
              <span className="pin pin-dog" aria-hidden="true" dangerouslySetInnerHTML={{ __html: DOG_SVG }} />
              Dog bag stations ({dogStations.length})
            </label>
          )}
          {wishes.length > 0 && (
            <label className="inline-flex min-h-11 cursor-pointer items-center gap-2">
              <input type="checkbox" checked={showWish} onChange={(e) => setShowWish(e.target.checked)} className="h-5 w-5 accent-[var(--pond)]" />
              <span className="pin pin-wish scale-75" aria-hidden="true" dangerouslySetInnerHTML={{ __html: BENCH_SVG }} />
              Bench wishes ({wishes.length})
            </label>
          )}
        </fieldset>
      )}
      {locate && (
        <div className="mb-4">
          <button
            type="button"
            onClick={findNearest}
            disabled={locating || !ready}
            className="min-h-11 rounded-md bg-pond px-5 font-semibold text-paper-raised hover:bg-pond-deep disabled:opacity-60"
          >
            {locating ? "Finding you…" : chosen.length > 0 ? "Find the nearest matching bench" : "Find the nearest bench"}
          </button>
          <p className="meta mt-2" aria-live="polite">
            {(locating && "Waiting for your location. If your browser asks to share it, choose Allow.") ||
              locateError ||
              (found && "far" in found
                ? `The nearest bench is ${distanceText(found.meters)} away, so you're probably not in FishHawk right now.`
                : found && (
                    <>
                      Nearest: <a href={`/benches/${found.slug}`}>{found.title}</a>, {distanceText(found.meters)} to the{" "}
                      {found.direction} (about{" "}
                      {Math.max(1, Math.round(found.meters / WALK_METERS_PER_MINUTE))} min walk).
                    </>
                  )) ||
              "Uses your location in this browser only. It isn't sent or saved."}
          </p>
        </div>
      )}
      <div className={`bench-map relative overflow-hidden rounded-lg border border-rule ${className}`}>
        <div ref={el} role="region" aria-label={label} className="absolute inset-0" />
        {failed && (
          <p className="absolute inset-0 grid place-items-center p-6 text-center">
            The map couldn&apos;t load right now. Every bench is still listed on this page.
          </p>
        )}
        <noscript>
          <p className="absolute inset-0 grid place-items-center p-6 text-center">
            The map needs JavaScript. Every bench is still listed on this page.
          </p>
        </noscript>
      </div>
    </div>
  );
}
