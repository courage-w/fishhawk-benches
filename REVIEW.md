# Review instructions

How to review changes to FishHawk Benches. Project rules live in `CLAUDE.md`; this file only
changes what a review reports and how loudly. Read by Claude Code Review on pull requests and by
`/code-review` in Claude Code.

## What Important means here

Mark a finding Important only when a reader of the live site, or the owner, would be hurt:

- A page, map, panorama, photo or the contact form breaks, shows wrong bench facts, or errors in
  the console.
- Something leaks: a secret, a reader's location, or photo metadata (EXIF or GPS).
- A page stops being static or loses a security header.
- A keyboard or screen-reader user can't do something a mouse user can.
- A deploy would fail: the build, lint, typecheck, `npm run validate` or the tests.

Treat any clear break of a rule under "Security rules" in `CLAUDE.md` as Important. Breaks of the
other `CLAUDE.md` rules are Nit unless they also hit one of the points above.

Everything else (naming, wording in comments, small refactors) is Nit at most.

## Always check

- **Untrusted content.** Anything read from `content/` goes through the zod schemas in
  `src/lib/content/schema.ts`. No new `dangerouslySetInnerHTML`, no raw HTML or MDX, and no
  Markdown plugin that parses HTML (`rehype-raw` and the like). Leaflet popups and pins are built
  with DOM APIs and `textContent`; bench titles, summaries and notes must never be put into an
  HTML string.
- **Static pages.** No `cookies()`, `headers()`, `Date.now()`, `new Date()` without an argument,
  or random values in a page's render path. The contact Server Action is the only exception.
- **Privacy.** The reader's location stays in the browser: it isn't sent, logged or stored. No
  cookies, analytics or third-party scripts. A new origin in `next.config.ts` (CSP) or anywhere
  else needs a matching update to `src/app/privacy/page.tsx`.
- **Secrets.** `RESEND_API_KEY` and `CONTACT_*` are read only in server code that imports
  `server-only`, never under a `NEXT_PUBLIC_` name and never in a client component.
- **Photos.** New files under `public/photos/` must be web JPEGs with metadata stripped, and each
  needs alt text in its bench's frontmatter that describes what's visible.
- **Bench facts.** A change to a bench's `features`, `extraPros` or `extraCons` must match what its
  photos show. Flag a change that sets `status: published` and say the owner must approve it.
- **Map behaviour.** Changes to `src/components/bench-map.tsx` must keep: every visible bench on the
  map exactly once (alone or inside a numbered pin), blaze yellow only on the active or nearest
  bench, keyboard access to every pin, and no OpenStreetMap requests before the map scrolls near.
- **Accessibility.** Interactive things need an accessible name and a 44px touch target, focus has
  to stay visible and land somewhere sensible, and text and icons meet WCAG AA contrast in light
  and dark themes.
- **Tests.** A behaviour change in `src/` comes with a unit test (`tests/unit/`) or a browser test
  (`tests/e2e/site.spec.ts`) that would fail without it.

## Do not report

- Formatting, import order, or anything `npm run lint` and `npm run typecheck` already enforce.
- `package-lock.json`, `next-env.d.ts`, `tsconfig.tsbuildinfo`, and the generated Next.js block in
  `AGENTS.md`.
- Binary files: photos, icons, fonts in `assets/`, the PNGs and GPX files in `routes/`.
- Copy you'd simply word differently. Do report copy that is wrong, unclear, not in sentence case,
  or claims something the photos don't show.
- Suggestions to add a UI library, a font, a color, analytics or a database.

## Higher bar

- `scripts/` (ingest, validate, route) runs only on the owner's machine. Report only problems that
  are near-certain and would publish wrong content, keep metadata in a photo, or crash the script.
- `tests/`: report a test that can't fail, or that waits a fixed time where it could wait on a
  condition. Skip style.

## Cap the nits

Report at most five Nits per review. Back every claim about behaviour with a `file:line`.
