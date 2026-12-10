"use client";

import "leaflet/dist/leaflet.css";
import { useEffect, useRef, useState } from "react";
import type { Map as LeafletMap, Marker } from "leaflet";
import { groupByPixels, zoomToSeparate } from "@/lib/pin-groups";

export type WalkMapStop = { n: number; slug: string; title: string; lat: number; lng: number; thumb: string | null };

type Props = {
  track: [number, number][];
  stops: WalkMapStop[];
  label: string;
  className?: string;
};

/** Stop pins are 30px; closer than this they'd cover each other, so they share one pin ("3–5"). */
const GROUP_RADIUS_PX = 34;
const MAX_ZOOM = 19;

/** "3–5" for a run, "6, 8" for a few, "6+" when it gets long. */
export function stopRange(ns: number[]): string {
  const sorted = [...ns].sort((a, b) => a - b);
  const run = sorted.every((n, i) => i === 0 || n === sorted[i - 1] + 1);
  if (run) return `${sorted[0]}–${sorted.at(-1)}`;
  return sorted.length <= 2 ? sorted.join(", ") : `${sorted[0]}+`;
}

// The stops sharing a pin, as links, for when no zoom level can draw them apart.
function groupPopup(group: WalkMapStop[], total: number) {
  const root = document.createElement("div");
  root.className = "grid gap-2 max-w-[15rem]";
  const heading = document.createElement("strong");
  heading.className = "text-lg";
  heading.textContent = `Benches ${stopRange(group.map((s) => s.n))} of ${total}, close together`;
  root.append(heading);
  const list = document.createElement("ol");
  list.className = "pin-group-list";
  for (const stop of [...group].sort((a, b) => a.n - b.n)) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = `/benches/${stop.slug}`;
    a.textContent = `${stop.n}. ${stop.title}`;
    li.append(a);
    list.append(li);
  }
  root.append(list);
  return root;
}

/** Fired by "Show on map" buttons in the stop list; `detail` is the stop number. */
export const SHOW_STOP_EVENT = "walk:show-stop";

// Popups are built with DOM APIs and textContent, never HTML strings, so content can't inject markup.
function stopPopup(stop: WalkMapStop, total: number) {
  const root = document.createElement("div");
  root.className = "grid gap-2 max-w-[14rem]";
  if (stop.thumb) {
    const img = document.createElement("img");
    img.src = stop.thumb;
    img.alt = "";
    img.width = 224;
    img.height = 168;
    img.className = "rounded-md object-cover aspect-[4/3] w-full";
    root.append(img);
  }
  const kicker = document.createElement("span");
  kicker.className = "sign";
  kicker.textContent = stop.n === 1 ? `Bench 1 of ${total} · start and finish` : `Bench ${stop.n} of ${total}`;
  root.append(kicker);
  const link = document.createElement("a");
  link.href = `/benches/${stop.slug}`;
  link.textContent = stop.title;
  link.className = "text-lg";
  root.append(link);
  return root;
}

export function WalkMap({ track, stops, label, className = "h-[70vh] min-h-[24rem]" }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<LeafletMap | null>(null);
  const markers = useRef(new Map<number, Marker>());
  /** A "Show on map" press that came before the map had loaded; opened once it has. */
  const pending = useRef<number | null>(null);
  /** Places stop pins for a zoom (default: the current one) and opens a stop's card or its group's list. */
  const reveal = useRef<((n: number) => boolean) | null>(null);
  const [failed, setFailed] = useState(false);
  const focusStop = (n: number) => reveal.current?.(n) ?? false;

  useEffect(() => {
    let cancelled = false;
    let resize: ResizeObserver | undefined;
    let nearby: IntersectionObserver | undefined;
    const pins = markers.current;
    (async () => {
      try {
        // Same as the bench map: no Leaflet script or tile requests until the map is about to show.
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
        const L = (await import("leaflet")).default;
        if (cancelled || !el.current || map.current) return;

        const m = L.map(el.current, { scrollWheelZoom: false, zoomSnap: 0.5 });
        map.current = m;
        m.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        }).addTo(m);

        // A pale casing under the line keeps it readable over busy streets in both themes.
        // Colours come from CSS classes because SVG attributes can't read CSS variables.
        L.polyline(track, { className: "walk-casing", weight: 9, interactive: false, lineJoin: "round", lineCap: "round" }).addTo(m);
        const line = L.polyline(track, { className: "walk-line", weight: 4.5, interactive: false, lineJoin: "round", lineCap: "round" }).addTo(m);

        pins.clear();
        const stopLayer = L.layerGroup().addTo(m);
        // Later stops draw over earlier ones, but the start stays on top: it's where people begin.
        for (const stop of stops) {
          const start = stop.n === 1;
          const marker = L.marker([stop.lat, stop.lng], {
            title: `Bench ${stop.n}: ${stop.title}`,
            keyboard: true,
            riseOnHover: true,
            zIndexOffset: start ? 1000 : stop.n,
            icon: L.divIcon({
              className: "",
              html: `<span class="pin pin-stop" data-start="${start}">${stop.n}</span>`,
              iconSize: [30, 30],
              iconAnchor: [15, 15],
              popupAnchor: [0, -14],
            }),
          }).bindPopup(stopPopup(stop, stops.length));
          pins.set(stop.n, marker);
        }

        // Stops whose pins would overlap at this zoom share one pin labelled with their numbers.
        // Unchanged groupings leave the map alone, so open cards stay open.
        const groupOf = new Map<number, { marker: Marker; list: () => void }>();
        let shownGroups: Marker[] = [];
        let shownKey = "";
        const project = (z: number) => (s: WalkMapStop) => m.project([s.lat, s.lng], z);
        const placeStops = (zoom = m.getZoom()) => {
          const groups = groupByPixels(stops, project(zoom), GROUP_RADIUS_PX);
          const key = groups.map((g) => g.map((s) => s.n).join("+")).join(" ");
          if (key === shownKey) return;
          shownKey = key;
          groupOf.clear();
          const singles = new Set(groups.filter((g) => g.length === 1).map((g) => g[0].n));
          for (const [n, marker] of pins) {
            if (singles.has(n)) stopLayer.addLayer(marker);
            else stopLayer.removeLayer(marker);
          }
          for (const old of shownGroups) stopLayer.removeLayer(old);
          shownGroups = groups
            .filter((g) => g.length > 1)
            .map((g) => {
              const label = stopRange(g.map((s) => s.n));
              const start = g.some((s) => s.n === 1);
              const center = L.latLngBounds(g.map((s) => [s.lat, s.lng] as [number, number])).getCenter();
              const names = [...g].sort((a, b) => a.n - b.n).map((s) => `${s.n} ${s.title}`).join(", ");
              const marker = L.marker(center, {
                title: `Benches ${label}, close together: ${names}`,
                keyboard: true,
                riseOnHover: true,
                zIndexOffset: start ? 1000 : Math.min(...g.map((s) => s.n)),
                icon: L.divIcon({
                  className: "",
                  html: `<span class="pin pin-stop pin-stop-group" data-start="${start}">${label}</span>`,
                  iconSize: [44, 30],
                  iconAnchor: [22, 15],
                }),
              });
              const list = () => L.popup({ offset: [0, -12] }).setLatLng(center).setContent(groupPopup(g, stops.length)).openOn(m);
              // Zoom in until they split up (or far enough to frame them); list the ones no zoom can separate.
              const open = (fromKeyboard: boolean) => {
                const now = m.getZoom();
                const apart = zoomToSeparate(g.map(project(now)), now, GROUP_RADIUS_PX, MAX_ZOOM);
                const stuck = groupByPixels(g, project(MAX_ZOOM), GROUP_RADIUS_PX).length === 1;
                const framed = Math.min(MAX_ZOOM, m.getBoundsZoom(L.latLngBounds(g.map((s) => [s.lat, s.lng] as [number, number])), false, L.point(96, 96)));
                const target = apart ?? framed;
                if (stuck || target <= now) return list();
                if (fromKeyboard) {
                  // Zooming replaces this pin; hand focus to where the lowest of these stops is drawn now.
                  const first = Math.min(...g.map((s) => s.n));
                  m.once("zoomend", () => {
                    const single = pins.get(first);
                    (single && stopLayer.hasLayer(single) ? single : groupOf.get(first)?.marker)?.getElement()?.focus();
                  });
                }
                m.setView(center, target);
              };
              marker.on("click", () => open(false));
              // A button: Enter and Space, on keydown so Space can't scroll the page.
              marker.on("add", () => {
                marker.getElement()?.addEventListener("keydown", (e) => {
                  if (e.key !== "Enter" && e.key !== " ") return;
                  e.preventDefault();
                  open(true);
                });
              });
              for (const s of g) groupOf.set(s.n, { marker, list });
              return marker;
            });
          for (const g of shownGroups) stopLayer.addLayer(g);
        };
        placeStops();
        m.on("zoomend", () => placeStops());

        reveal.current = (n) => {
          const marker = pins.get(n);
          if (!marker) return false;
          const zoom = Math.max(m.getZoom(), 17);
          // Place pins for the zoom we're about to land on, so the card opens on the right pin.
          placeStops(zoom);
          m.setView(marker.getLatLng(), zoom);
          if (stopLayer.hasLayer(marker)) {
            marker.openPopup();
            marker.getElement()?.focus({ preventScroll: true });
          } else {
            const group = groupOf.get(n);
            group?.list();
            group?.marker.getElement()?.focus({ preventScroll: true });
          }
          return true;
        };

        const frame = () => {
          m.invalidateSize();
          m.fitBounds(line.getBounds(), { padding: [28, 28], maxZoom: 17 });
        };
        m.setView([track[0][0], track[0][1]], 15);
        let framed = false;
        resize = new ResizeObserver(([entry]) => {
          if (entry.contentRect.width === 0 || entry.contentRect.height === 0) return;
          if (!framed) {
            framed = true;
            m.once("moveend", () => {
              el.current?.setAttribute("data-framed", "true");
              if (pending.current !== null) focusStop(pending.current);
              pending.current = null;
            });
            frame();
          } else m.invalidateSize();
        });
        resize.observe(el.current);
        m.on("focus click", () => m.scrollWheelZoom.enable());
        m.on("blur mouseout", () => m.scrollWheelZoom.disable());
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      nearby?.disconnect();
      resize?.disconnect();
      map.current?.remove();
      map.current = null;
      reveal.current = null;
      pins.clear();
    };
  }, [track, stops]);

  // "Show on map" in the stop list: bring the map into view, centre that bench and open its card.
  useEffect(() => {
    const show = (e: Event) => {
      const n = (e as CustomEvent<number>).detail;
      el.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      if (!focusStop(n)) pending.current = n;
    };
    window.addEventListener(SHOW_STOP_EVENT, show);
    return () => window.removeEventListener(SHOW_STOP_EVENT, show);
  }, []);

  return (
    <div className={`bench-map relative overflow-hidden rounded-lg border border-rule ${className}`}>
      <div ref={el} role="region" aria-label={label} className="absolute inset-0" />
      {failed && (
        <p className="absolute inset-0 grid place-items-center p-6 text-center">
          The map couldn&apos;t load right now. Every bench on the walk is still listed on this page, in order.
        </p>
      )}
      <noscript>
        <p className="absolute inset-0 grid place-items-center p-6 text-center">
          The map needs JavaScript. Every bench on the walk is still listed on this page, in order.
        </p>
      </noscript>
    </div>
  );
}

/** A small client button for the server-rendered stop list. */
export function ShowOnMap({ n, title }: { n: number; title: string }) {
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new CustomEvent(SHOW_STOP_EVENT, { detail: n }))}
      className="inline-flex min-h-11 items-center rounded-md border border-rule bg-paper-raised px-4 text-ui hover:border-pond"
      // Starts with the visible words, so speech users can say what they see (WCAG 2.5.3).
      aria-label={`Show on map: ${title}`}
    >
      Show on map
    </button>
  );
}
