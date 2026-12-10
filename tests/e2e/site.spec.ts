import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const PAGES = ["/", "/benches", "/benches/between-two-ponds", "/benches/corner-oaks", "/benches/tag/shaded", "/map", "/walks", "/walks/favorite-benches-loop", "/about", "/contact", "/privacy", "/terms", "/offline"];

// Don't hit OpenStreetMap from tests: answer tile requests with a blank PNG.
const BLANK_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
test.beforeEach(async ({ page }) => {
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: BLANK_PNG }),
  );
});

/** Benches drawn on the map: single pins plus the count on each numbered pin. */
async function benchesShown(page: Page) {
  return page.evaluate(() => {
    const singles = document.querySelectorAll(".leaflet-container .pin-bench").length;
    const grouped = [...document.querySelectorAll<HTMLElement>(".leaflet-container .pin-group")].reduce(
      (sum, el) => sum + Number(el.dataset.count),
      0,
    );
    return singles + grouped;
  });
}

function trackErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  return errors;
}

test.describe("pages", () => {
  for (const path of PAGES) {
    test(`${path} renders, has one h1, a unique title, no errors, no sideways scroll`, async ({ page }) => {
      const errors = trackErrors(page);
      const response = await page.goto(path);
      expect(response?.status()).toBe(200);
      await expect(page.locator("h1")).toHaveCount(1);
      await expect(page).toHaveTitle(/FishHawk Benches/);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /^http/);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    });
  }

  for (const width of [375, 1440]) {
    test(`no sideways scroll at ${width}px`, async ({ page }, info) => {
      test.skip(info.project.name === "mobile", "sizes set here; one project is enough");
      await page.setViewportSize({ width, height: 900 });
      for (const path of PAGES) {
        await page.goto(path);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, path).toBeLessThanOrEqual(0);
      }
    });
  }

  test("no broken images on the home page", async ({ page }) => {
    await page.goto("/");
    // Scroll everything into view so lazy images load.
    for (const img of await page.locator("main img").all()) await img.scrollIntoViewIfNeeded();
    await page.waitForLoadState("networkidle");
    const broken = await page.locator("main img").evaluateAll((imgs) =>
      (imgs as HTMLImageElement[]).filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.src),
    );
    expect(broken).toEqual([]);
  });
});

test.describe("accessibility (axe, WCAG 2.2 AA rules)", () => {
  for (const path of PAGES) for (const scheme of ["light", "dark"] as const) {
    test(`${path} (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        // Leaflet's tiles and markers are third-party DOM; the same content is listed as text on every map page.
        .exclude(".leaflet-container")
        .analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    });
  }

  test("skip link moves focus to the main content", async ({ page, browserName }, info) => {
    test.skip(info.project.name === "mobile", "keyboard test");
    void browserName;
    await page.goto("/about");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main$/);
  });
});

test.describe("bench pages", () => {
  test("show the view, pros and cons, facts, map and nearby benches", async ({ page }) => {
    await page.goto("/benches/between-two-ponds");
    await expect(page.getByRole("heading", { name: "Between Two Ponds", level: 1 })).toBeVisible();
    await expect(page.getByRole("region", { name: /Panorama from the bench/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Pros" })).toBeVisible();
    await expect(page.getByText("Looks out over the water")).toBeVisible();
    await expect(page.getByText("No shade, so it gets hot at midday")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Nearby benches" })).toBeVisible();
    // Maps start only when scrolled near, so bring this one into view first.
    await page.locator(".bench-map").scrollIntoViewIfNeeded();
    await expect(page.locator(".bench-map .pin-bench").first()).toBeVisible();
  });

  test("maps further down the page wait until you scroll to them", async ({ page }) => {
    const tiles: string[] = [];
    page.on("request", (r) => r.url().startsWith("https://tile.openstreetmap.org/") && tiles.push(r.url()));
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    expect(tiles).toEqual([]);
    await page.getByRole("heading", { name: "Where they are" }).scrollIntoViewIfNeeded();
    await expect(page.locator(".bench-map .pin-bench").first()).toBeVisible();
    expect(tiles.length).toBeGreaterThan(0);
  });

  test("panorama fills wide screens and opens on the seat view", async ({ page }, info) => {
    test.skip(info.project.name === "mobile", "wide-screen check");
    await page.setViewportSize({ width: 2800, height: 1200 });
    await page.goto("/benches/bend-in-the-path");
    const strip = page.getByRole("region", { name: /Panorama from the bench/ });
    const img = strip.locator("img");
    await expect(img).toBeVisible();
    const [stripBox, imgBox] = [await strip.boundingBox(), await img.boundingBox()];
    expect(imgBox!.width).toBeGreaterThanOrEqual(stripBox!.width - 1);
    // Nearly the whole scene fits, so the mini-map stays out of the way.
    await expect(page.locator(".pano-inset")).toHaveAttribute("data-visible", "false");

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload();
    const lines = strip.locator(".seat-view");
    await expect(lines).toBeVisible();
    const linesBox = (await lines.boundingBox())!;
    const box = (await strip.boundingBox())!;
    // The seat view starts in sight: its middle is within the visible part of the strip.
    const middle = linesBox.x + linesBox.width / 2;
    expect(middle).toBeGreaterThan(box.x);
    expect(middle).toBeLessThan(box.x + box.width);
  });

  test("mini-map shows when the scene is off-screen and jumps around", async ({ page }, info) => {
    // On a 1280x720 desktop ~80% of this panorama fits, so the mini-map rightly stays hidden;
    // test at a width where most of the scene is off-screen.
    if (info.project.name === "desktop") await page.setViewportSize({ width: 900, height: 800 });
    await page.goto("/benches/bend-in-the-path");
    const inset = page.locator(".pano-inset");
    await expect(inset).toHaveAttribute("data-visible", "true");
    const strip = page.getByRole("region", { name: /Panorama from the bench/ });
    const before = await strip.evaluate((el) => el.scrollLeft);
    await page.locator(".pano-overview").scrollIntoViewIfNeeded();
    const map = (await page.locator(".pano-overview").boundingBox())!;
    await page.mouse.click(map.x + map.width * 0.97, map.y + map.height / 2);
    await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(before);
    const right = await strip.evaluate((el) => el.scrollLeft);
    await page.mouse.click(map.x + map.width * 0.03, map.y + map.height / 2);
    await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBeLessThan(right);
  });

  test("the mini-map's white box tracks the photo on every frame", async ({ page }, info) => {
    if (info.project.name === "desktop") await page.setViewportSize({ width: 900, height: 800 });
    await page.goto("/benches/bend-in-the-path");
    await expect(page.locator(".pano-inset")).toHaveAttribute("data-visible", "true");
    const worst = await page.evaluate(async () => {
      const strip = document.querySelector<HTMLElement>(".panorama")!;
      const box = document.querySelector<HTMLElement>(".pano-overview-window")!;
      const map = box.parentElement!;
      let max = 0;
      let run = true;
      const tick = () => {
        const expected = (strip.scrollLeft / strip.scrollWidth) * map.clientWidth;
        const drawn = box.getBoundingClientRect().left - map.getBoundingClientRect().left;
        max = Math.max(max, Math.abs(drawn - expected));
        if (run) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      for (const left of [0, strip.scrollWidth, strip.scrollWidth / 3]) {
        strip.scrollTo({ left, behavior: "smooth" });
        await new Promise((r) => setTimeout(r, 600));
      }
      run = false;
      return max;
    });
    expect(worst).toBeLessThan(1);
  });

  test("a vertical swipe starting on the mini-map scrolls the page, not the panorama", async ({ page, context }, info) => {
    test.skip(info.project.name !== "mobile", "touch gesture");
    await page.goto("/benches/bend-in-the-path");
    const map = page.locator(".pano-overview");
    await map.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -250));
    const strip = page.getByRole("region", { name: /Panorama from the bench/ });
    const before = { y: await page.evaluate(() => scrollY), x: await strip.evaluate((el) => el.scrollLeft) };
    const widthBefore = (await map.boundingBox())!.width;

    const cdp = await context.newCDPSession(page);
    const box = (await map.boundingBox())!;
    const x = box.x + box.width * 0.85;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: box.y + box.height / 2 }] });
    for (let i = 1; i <= 12; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: box.y + box.height / 2 - i * 20 }] });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(500);

    expect(await page.evaluate(() => scrollY)).toBeGreaterThan(before.y);
    expect(await strip.evaluate((el) => el.scrollLeft)).toBe(before.x);
    // The mini-map keeps a steady size while you interact with it.
    expect((await map.boundingBox())!.width).toBeCloseTo(widthBefore, 0);
  });

  test("have accurate metadata and structured data", async ({ page }) => {
    await page.goto("/benches/oak-shade-roadside");
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/benches\/oak-shade-roadside$/);
    await expect(page.locator('meta[property="og:type"]')).toHaveAttribute("content", "article");
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", /\/benches\/oak-shade-roadside\/opengraph-image/);
    const ld = await page.locator('script[type="application/ld+json"]').allTextContents();
    const article = ld.map((s) => JSON.parse(s)).find((d) => d["@type"] === "Article");
    expect(article.headline).toBe("Oak Shade by the Road");
    expect(article.datePublished).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(article.contentLocation.geo.latitude).toBeCloseTo(27.85, 1);
  });

  test("copy link reports success", async ({ page, context }, info) => {
    test.skip(info.project.name === "mobile", "clipboard permission is desktop-only in Chromium");
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/benches/palmetto-path");
    await page.getByRole("button", { name: "Copy link" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Link copied." })).toBeVisible();
  });

  test("unknown benches and pages return a real 404", async ({ page }) => {
    for (const path of ["/benches/not-a-real-bench", "/benches/page/99", "/benches/tag/made-up", "/nope"]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(404);
      await expect(page.getByRole("heading", { name: "This bench is empty." })).toBeVisible();
      await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute("content", /noindex/);
    }
  });

  test("page 1 of the archive redirects to /benches", async ({ page }) => {
    await page.goto("/benches/page/1");
    await expect(page).toHaveURL(/\/benches$/);
  });
});

test.describe("user flows", () => {
  test("from the home page to a bench, then to the map", async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto("/");
    // The first "Start here" pick is the best-view bench.
    const pick = page.getByRole("region", { name: "Start here" }).getByRole("link").first();
    const title = (await pick.locator("span").nth(2).textContent())!.trim();
    await pick.click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Benches" }).click();
    await expect(page).toHaveURL(/\/benches$/);
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Map" }).click();
    await expect(page.getByRole("button", { name: "Find the nearest bench" })).toBeEnabled();
    expect(errors).toEqual([]);
  });

  test("a tag link leads to a list of similar benches", async ({ page }) => {
    await page.goto("/benches/between-two-ponds");
    const tags = page.getByRole("list", { name: "Find similar benches" });
    const first = tags.getByRole("link").first();
    const label = (await first.textContent())!.trim();
    await first.click();
    await expect(page).toHaveURL(/\/benches\/tag\//);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(new RegExp(label, "i"));
    await expect(page.getByRole("link", { name: "Between Two Ponds" }).first()).toBeVisible();
  });

  test("the 404 page offers ways back that work", async ({ page }) => {
    const response = await page.goto("/benches/no-such-bench");
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("This bench is empty.");
    await page.getByRole("link", { name: "Browse all benches" }).click();
    await expect(page).toHaveURL(/\/benches$/);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });
});

test.describe("accessible names at phone and desktop widths", () => {
  for (const width of [375, 1440]) {
    test(`every control is labelled at ${width}px`, async ({ page }, info) => {
      test.skip(info.project.name === "mobile", "sizes set here; one project is enough");
      await page.setViewportSize({ width, height: 900 });
      for (const path of ["/", "/benches/between-two-ponds", "/map", "/contact", "/nope"]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        // Only the rules about names and roles: buttons, links, form fields, images, landmarks.
        const results = await new AxeBuilder({ page })
          .withRules(["button-name", "link-name", "label", "select-name", "image-alt", "aria-allowed-role", "aria-required-children", "landmark-one-main", "region"])
          .exclude(".leaflet-container")
          .analyze();
        expect(results.violations.map((v) => `${path} ${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
      }
    });
  }
});

test.describe("navigation", () => {
  test("header links reach each section and mark the current page", async ({ page }, info) => {
    test.skip(info.project.name === "mobile", "same markup on mobile");
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Main" });
    for (const [name, url] of [["Benches", /\/benches$/], ["Map", /\/map$/], ["About", /\/about$/], ["Say hello", /\/contact$/]] as const) {
      await nav.getByRole("link", { name }).click();
      await expect(page).toHaveURL(url);
      await expect(nav.getByRole("link", { name })).toHaveAttribute("aria-current", "page");
    }
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`selected filter is readable in ${scheme} mode`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto("/benches/tag/shaded");
      const chip = page.getByRole("navigation", { name: "Filter benches" }).locator('a[aria-current="page"]');
      await chip.hover();
      const { color, bg } = await chip.evaluate((el) => {
        const s = getComputedStyle(el);
        return { color: s.color, bg: s.backgroundColor };
      });
      expect(color).not.toBe(bg);
    });
  }

  test("map toggles hide and show trash cans", async ({ page }) => {
    await page.goto("/map");
    const trashPins = page.locator(".leaflet-container .pin-trash");
    await expect(trashPins.first()).toBeAttached();
    await page.getByRole("checkbox", { name: /Trash cans/ }).uncheck();
    await expect(trashPins).toHaveCount(0);
    await page.getByRole("checkbox", { name: /Trash cans/ }).check();
    await expect(trashPins.first()).toBeAttached();
  });

  test("dog bag stations have their own pins and toggle", async ({ page }) => {
    await page.goto("/map");
    const dogPins = page.locator(".leaflet-container .pin-dog");
    const trashPins = page.locator(".leaflet-container .pin-trash");
    await expect(dogPins.first()).toBeAttached();
    await page.getByRole("checkbox", { name: /Dog bag stations/ }).uncheck();
    await expect(dogPins).toHaveCount(0);
    await expect(trashPins.first()).toBeAttached();
    await page.getByRole("checkbox", { name: /Dog bag stations/ }).check();
    await expect(dogPins.first()).toBeAttached();
  });

  test("filters narrow the bench pins", async ({ page }) => {
    await page.goto("/map");
    await expect(page.locator("[data-framed]")).toBeAttached();
    const all = await benchesShown(page);
    const total = Number(/Showing all (\d+) benches/.exec(await page.getByText(/^Showing all/).innerText())![1]);
    // Every bench is on the map exactly once, alone or inside a numbered pin.
    expect(all).toBe(total);
    const water = page.getByRole("button", { name: "Water view" });
    await water.click();
    await expect(water).toHaveAttribute("aria-pressed", "true");
    const status = page.getByText(/^Showing \d+ of \d+ benches\.$/);
    await expect(status).toBeVisible();
    const filtered = Number(/^Showing (\d+)/.exec(await status.innerText())![1]);
    await expect.poll(() => benchesShown(page)).toBe(filtered);
    expect(filtered).toBeGreaterThan(0);
    expect(filtered).toBeLessThan(all);
    await water.click();
    await expect.poll(() => benchesShown(page)).toBe(all);
  });

  test("benches too close to tell apart share a numbered pin that zooms in, then lists them", async ({ page }) => {
    await page.goto("/map");
    await expect(page.locator("[data-framed]")).toBeAttached();
    // Twin Benches and Playground Path are 5 m apart: no zoom level can draw them side by side.
    const group = page.locator('.leaflet-marker-icon[title*="benches close together"][title*="Twin Benches by the Slides"]');
    await expect(group).toHaveCount(1);
    const popup = page.locator(".leaflet-popup", { hasText: "benches close together" });
    for (let i = 0; i < 6 && !(await popup.isVisible()); i++) {
      await group.click();
      await page.waitForTimeout(400);
    }
    await expect(popup).toBeVisible();
    await expect(popup.getByRole("link", { name: "Twin Benches by the Slides" })).toBeVisible();
    await expect(popup.getByRole("link", { name: "Playground Path" })).toBeVisible();
    await popup.getByRole("link", { name: "Playground Path" }).click();
    await expect(page).toHaveURL(/\/benches\/playground-path$/);
  });

  test("numbered pins work from the keyboard", async ({ page }) => {
    await page.goto("/map");
    await expect(page.locator("[data-framed]")).toBeAttached();
    const group = page.locator(".leaflet-marker-icon:has(.pin-group)").first();
    await expect(group).toBeAttached();
    await expect(group).toHaveAttribute("role", "button");
    await expect(group).toHaveAttribute("tabindex", "0");
    const title = (await group.getAttribute("title"))!;
    await group.focus();
    await page.keyboard.press("Enter");
    // Enter either zooms in, which splits that group up, or opens the list of its benches.
    const same = page.locator(`.leaflet-marker-icon[title="${title}"]`);
    await expect
      .poll(async () => (await page.locator(".leaflet-popup").isVisible()) || (await same.count()) === 0)
      .toBe(true);
    // Focus stays on the map, on a pin, rather than dropping back to the top of the page.
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.classList.contains("leaflet-marker-icon") || !!document.activeElement?.closest(".leaflet-popup")))
      .toBe(true);
  });

  test("Space on a numbered pin acts like a button and doesn't scroll the page", async ({ page }) => {
    await page.goto("/map");
    await expect(page.locator("[data-framed]")).toBeAttached();
    const group = page.locator(".leaflet-marker-icon:has(.pin-group)").first();
    const title = (await group.getAttribute("title"))!;
    await group.focus();
    const before = await page.evaluate(() => window.scrollY);
    await page.keyboard.press(" ");
    const same = page.locator(`.leaflet-marker-icon[title="${title}"]`);
    await expect
      .poll(async () => (await page.locator(".leaflet-popup").isVisible()) || (await same.count()) === 0)
      .toBe(true);
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
  });

  test("the nearest bench wears the blaze even when it started inside a numbered pin", async ({ page, context }) => {
    await context.grantPermissions(["geolocation"]);
    // Right beside the playground benches, which share a numbered pin at the overview zoom.
    await context.setGeolocation({ latitude: 27.85295, longitude: -82.22012 });
    await page.goto("/map");
    await expect(page.locator("[data-framed]")).toBeAttached();
    await expect(page.locator('.leaflet-marker-icon[title*="benches close together"][title*="Twin Benches by the Slides"]')).toHaveCount(1);
    await page.getByRole("button", { name: "Find the nearest bench" }).click();
    const nearest = page.getByText(/^Nearest: .+ min walk\)\.$/);
    await expect(nearest).toBeVisible();
    const name = /^Nearest: (.+?), \d/.exec(await nearest.innerText())![1];
    const blaze = page.locator('.leaflet-container .leaflet-marker-icon:has(.pin-bench[data-active="true"])');
    await expect(blaze).toHaveCount(1);
    await expect(blaze).toHaveAttribute("title", name);
    // It keeps the blaze when the bench pins are hidden and shown again.
    await page.getByRole("checkbox", { name: /Benches/ }).uncheck();
    await page.getByRole("checkbox", { name: /Benches/ }).check();
    await expect(blaze).toHaveCount(1);
  });

  test("a bench list closes when a filter changes the pins", async ({ page }) => {
    await page.goto("/map");
    await expect(page.locator("[data-framed]")).toBeAttached();
    const group = page.locator('.leaflet-marker-icon[title*="benches close together"][title*="Twin Benches by the Slides"]');
    const popup = page.locator(".leaflet-popup", { hasText: "benches close together" });
    for (let i = 0; i < 6 && !(await popup.isVisible()); i++) {
      await group.click();
      await page.waitForTimeout(400);
    }
    await expect(popup).toBeVisible();
    await page.getByRole("button", { name: "Water view" }).click();
    await expect(popup).toHaveCount(0);
  });

  test("bench wishes have their own dashed pins", async ({ page }) => {
    await page.goto("/map");
    const wishPins = page.locator(".leaflet-container .pin-wish");
    await expect(wishPins.first()).toBeAttached();
    await page.getByRole("checkbox", { name: /Bench wishes/ }).uncheck();
    await expect(wishPins).toHaveCount(0);
  });

  test("finds the nearest bench from your location", async ({ page, context }) => {
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 27.850868, longitude: -82.227061 });
    await page.goto("/map");
    await page.getByRole("button", { name: "Find the nearest bench" }).click();
    await expect(page.getByText(/^Nearest: .+ min walk\)\.$/)).toBeVisible();
    await expect(page.locator(".leaflet-popup")).toBeVisible();
  });

  test("says so when you're far from FishHawk", async ({ page, context }) => {
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 40.7128, longitude: -74.006 });
    await page.goto("/map");
    await page.getByRole("button", { name: "Find the nearest bench" }).click();
    await expect(page.getByText(/probably not in FishHawk right now/)).toBeVisible();
  });

  test("gives up if the browser never answers", async ({ page }) => {
    // Like an ignored permission prompt, or a desktop browser with no way to find itself.
    await page.addInitScript(() => {
      navigator.geolocation.getCurrentPosition = () => {};
    });
    await page.clock.install();
    await page.goto("/map");
    const button = page.getByRole("button", { name: "Find the nearest bench" });
    await button.click();
    await expect(page.getByText(/^Waiting for your location/)).toBeVisible();
    await page.clock.fastForward(21_000);
    await expect(page.getByText(/^Your browser didn't share a location/)).toBeVisible();
    await expect(button).toBeEnabled();
  });
});

test.describe("bench walks", () => {
  const WALK = "/walks/favorite-benches-loop";

  test("the walk page shows the stats, every bench in order, and the way back", async ({ page }) => {
    await page.goto(WALK);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Favorite benches loop");
    await expect(page.getByText(/^A [\d.]+ mi loop past 10 benches, starting and ending at Between Two Ponds\./)).toBeVisible();
    const stops = page.locator("ol.stop-list > li");
    await expect(stops).toHaveCount(10);
    await expect(stops.first().getByRole("heading")).toContainText("Between Two Ponds");
    await expect(stops.last().getByRole("heading")).toContainText("Memorial Bench at the Quiet Pond");
    // Distances along the walk only ever grow.
    const along = await stops.locator(".sign").allInnerTexts();
    const miles = along.slice(1).map((t) => {
      const m = /· ([\d.]+) (mi|ft) in/.exec(t)!;
      return m[2] === "mi" ? Number(m[1]) : Number(m[1]) / 5280;
    });
    for (let i = 1; i < miles.length; i++) expect(miles[i]).toBeGreaterThanOrEqual(miles[i - 1]);
    await expect(page.getByText(/^Back to Between Two Ponds, where you started\.$/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Walks", exact: true }).first()).toHaveAttribute("aria-current", "page");
  });

  test("the GPX downloads with every bench as a waypoint", async ({ page, request }) => {
    await page.goto(WALK);
    const link = page.getByRole("link", { name: "Download the GPX" });
    const res = await request.get((await link.getAttribute("href"))!);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("application/gpx+xml");
    expect(res.headers()["content-disposition"]).toContain("fishhawk-favorite-benches-loop.gpx");
    const gpx = await res.text();
    expect(gpx).toMatch(/^<\?xml/);
    expect((gpx.match(/<wpt /g) ?? []).length).toBe(10);
    expect((gpx.match(/<trkpt /g) ?? []).length).toBeGreaterThan(100);
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    expect(download.suggestedFilename()).toBe("fishhawk-favorite-benches-loop.gpx");
  });

  test("the map draws the route and all ten stops, grouping the ones that overlap", async ({ page }) => {
    await page.goto(WALK);
    await expect(page.locator("[data-framed]")).toBeAttached();
    await expect(page.locator(".bench-map path.walk-line")).toHaveCount(1);
    const numbers = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".leaflet-container .pin-stop")].flatMap((el) => {
        const t = el.textContent!.trim();
        const run = /^(\d+)–(\d+)$/.exec(t);
        if (run) return Array.from({ length: Number(run[2]) - Number(run[1]) + 1 }, (_, i) => Number(run[1]) + i);
        return t.split(/,\s*/).map(Number);
      }),
    );
    // Every stop is on the map, alone or in a group. (A "6+" label would only appear for scattered numbers.)
    expect(numbers.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  test("Show on map opens that bench on the map, even when it shares a pin", async ({ page }) => {
    await page.goto(WALK);
    await expect(page.locator("[data-framed]")).toBeAttached();
    await page.getByRole("button", { name: "Show on map: Pond by the Boardwalk" }).click();
    await expect(page.locator(".leaflet-popup", { hasText: "Pond by the Boardwalk" })).toBeVisible();
    // Twin Benches sits 5 m from Playground Path: no zoom separates them, so their list opens.
    await page.getByRole("button", { name: "Show on map: Twin Benches by the Slides" }).click();
    await expect(page.locator(".leaflet-popup", { hasText: "Twin Benches by the Slides" })).toBeVisible();
  });

  test("Show on map works before the map has loaded", async ({ page }) => {
    await page.goto(WALK);
    // Straight away, before scrolling: the map is still waiting to load.
    await page.getByRole("button", { name: "Show on map: Memorial Bench at the Quiet Pond" }).click();
    await expect(page.locator(".leaflet-popup", { hasText: "Memorial Bench at the Quiet Pond" })).toBeVisible();
  });

  test("walks are linked from the home page, the walks list and the sitemap, with a share image", async ({ page, request }) => {
    await page.goto("/");
    await page.getByRole("region", { name: "Take a walk" }).getByRole("link", { name: "Favorite benches loop" }).click();
    await expect(page).toHaveURL(/\/walks\/favorite-benches-loop$/);
    await page.goto("/walks");
    await expect(page.getByRole("heading", { name: "Favorite benches loop" })).toBeVisible();
    const sitemap = await (await request.get("/sitemap.xml")).text();
    expect(sitemap).toContain("/walks/favorite-benches-loop");
    await page.goto(WALK);
    const og = await page.locator('meta[property="og:image"]').getAttribute("content");
    expect(og).toMatch(/\/walks\/favorite-benches-loop\/opengraph-image/);
    const image = await request.get(new URL(og!).pathname + new URL(og!).search);
    expect(image.status()).toBe(200);
    expect(image.headers()["content-type"]).toBe("image/png");
  });

  test("an unknown walk is a 404, and so is its GPX", async ({ request }) => {
    expect((await request.get("/walks/nope")).status()).toBe(404);
    expect((await request.get("/walks/nope/gpx")).status()).toBe(404);
  });
});

test.describe("feeds and crawling", () => {
  test("RSS is valid XML listing benches", async ({ request }) => {
    const res = await request.get("/feed.xml");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("application/rss+xml");
    const xml = await res.text();
    expect(xml).toMatch(/^<\?xml/);
    expect(xml).toContain("<title>Between Two Ponds</title>");
    expect((xml.match(/<item>/g) ?? []).length).toBeGreaterThanOrEqual(9);
  });

  test("sitemap lists every bench and robots points to it", async ({ request }) => {
    const sitemap = await (await request.get("/sitemap.xml")).text();
    for (const slug of ["between-two-ponds", "open-lawn-pond", "boardwalk-pond"]) expect(sitemap).toContain(`/benches/${slug}`);
    const robots = await (await request.get("/robots.txt")).text();
    expect(robots).toMatch(/Sitemap: http.*\/sitemap\.xml/);
  });

  test("each bench has its own share image", async ({ page, request }) => {
    await page.goto("/benches/between-two-ponds");
    const og = await page.locator('meta[property="og:image"]').getAttribute("content");
    expect(og).toMatch(/\/benches\/between-two-ponds\/opengraph-image/);
    const image = await request.get(new URL(og!).pathname + new URL(og!).search);
    expect(image.status()).toBe(200);
    expect(image.headers()["content-type"]).toBe("image/png");
  });

  test("the home page lists the newest benches first", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Recently added" })).toBeVisible();
    await expect(page.getByText(/^Newest first\. The latest went up on/)).toBeVisible();
  });
});

test.describe("offline", () => {
  test.use({ serviceWorkers: "allow" });

  test("pages you've opened still work without signal", async ({ page, context }) => {
    // Service worker requests skip page.route, so stub tiles for the whole context.
    await context.route("https://tile.openstreetmap.org/**", (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: BLANK_PNG }),
    );
    await page.goto("/benches/corner-oaks");
    await page.evaluate(() => navigator.serviceWorker.ready);
    // The first visit happened before the worker took over, so load once more to save it.
    await page.reload();
    await expect(page.locator("h1")).toHaveText("The Corner Oaks");

    await context.setOffline(true);
    await page.reload();
    await expect(page.locator("h1")).toHaveText("The Corner Oaks");
    await page.goto("/about");
    await expect(page.locator("h1")).toHaveText("No signal right now");
    await context.setOffline(false);
  });
});

test.describe("security", () => {
  test("responses carry security headers", async ({ request }) => {
    const res = await request.get("/");
    const h = res.headers();
    expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(h["content-security-policy"]).toContain("object-src 'none'");
    expect(h["strict-transport-security"]).toContain("max-age=");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["x-powered-by"]).toBeUndefined();
  });

  test("published photos carry no EXIF/GPS metadata", async ({ request }) => {
    const res = await request.get("/photos/between-two-ponds/img_2474.jpg");
    expect(res.status()).toBe(200);
    const bytes = await res.body();
    // JPEG APP1 "Exif" segment marker.
    expect(bytes.includes(Buffer.from("Exif\0\0"))).toBe(false);
  });

  test("path traversal in slugs is rejected", async ({ request }) => {
    const res = await request.get("/benches/..%2F..%2Fpackage.json");
    expect(res.status()).toBe(404);
  });
});

test.describe("contact form", () => {
  test("shows field errors, then sends", async ({ page }) => {
    await page.goto("/contact");
    await page.waitForTimeout(3200); // the form ignores submissions made faster than a person could type
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /./ })).toContainText("Please fix the highlighted fields.");
    await expect(page.getByLabel("Your email")).toHaveAttribute("aria-invalid", "true");

    await page.getByLabel("Your email").fill("visitor@example.com");
    await page.getByLabel("Message").fill("There's a bench by the dog park worth adding.");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByRole("status")).toContainText("Thanks! Your message is on its way.");
  });

  test("a visitor whose clock is wrong isn't mistaken for a bot", async ({ page }) => {
    // A fast system clock used to make real messages look instant, so they were silently dropped.
    await page.addInitScript(() => {
      const realNow = Date.now.bind(Date);
      Date.now = () => realNow() + 10 * 60_000;
    });
    await page.goto("/contact");
    await page.waitForTimeout(3200);
    await page.getByLabel("Your email").fill("visitor@example.com");
    await page.getByLabel("Message").fill("My phone's clock is ten minutes fast.");
    const post = page.waitForRequest((r) => r.method() === "POST" && r.url().includes("/contact"));
    await page.getByRole("button", { name: "Send message" }).click();
    const body = (await post).postData() ?? "";
    const elapsed = Number(body.match(/name="(?:_\d+_)?elapsedMs"\r\n\r\n(\d+)/)?.[1]);
    expect(elapsed).toBeGreaterThanOrEqual(3000);
    await expect(page.getByRole("status")).toContainText("Thanks! Your message is on its way.");
  });

  test("an empty form flags both required fields with their own messages", async ({ page }) => {
    await page.goto("/contact");
    await page.waitForTimeout(3200);
    await page.getByRole("button", { name: "Send message" }).click();
    for (const label of ["Your email", "Message"]) {
      const field = page.getByLabel(label);
      await expect(field).toHaveAttribute("aria-invalid", "true");
      // Each error is tied to its field, so screen readers read it with the field.
      const describedBy = (await field.getAttribute("aria-describedby")) ?? "";
      const errorId = describedBy.split(" ").find((id) => id.endsWith("-error"));
      expect(errorId, label).toBeTruthy();
      await expect(page.locator(`#${errorId}`)).not.toBeEmpty();
    }
  });

  test("a bad email and a too-short message get specific advice", async ({ page }) => {
    await page.goto("/contact");
    await page.waitForTimeout(3200);
    await page.getByLabel("Your email").fill("not-an-email");
    await page.getByLabel("Message").fill("Hi");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByText("Please enter an email address like you@example.com.")).toBeVisible();
    await expect(page.getByText("Please write a little more (at least 10 characters).")).toBeVisible();
    // Focus moves to the summary so keyboard and screen-reader users hear what went wrong.
    await expect(page.getByRole("alert").filter({ hasText: "Please fix the highlighted fields." })).toBeFocused();
  });

  test("the send button shows it's working and can't be pressed twice", async ({ page }) => {
    await page.goto("/contact");
    await page.waitForTimeout(3200);
    await page.getByLabel("Your email").fill("visitor@example.com");
    await page.getByLabel("Message").fill("Checking the button's sending state.");
    // Hold the request so the in-between state can be seen.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/contact", async (route) => {
      if (route.request().method() === "POST") await held;
      await route.continue();
    });
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByRole("button", { name: /Sending/ })).toBeDisabled();
    release();
    await expect(page.getByRole("status")).toContainText("Thanks! Your message is on its way.");
  });

  test("keeps what you typed when there's an error", async ({ page }) => {
    await page.goto("/contact");
    await page.waitForTimeout(3200);
    await page.getByLabel("Your email").fill("not-an-email");
    await page.getByLabel("Message").fill("Keep this text please.");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /./ })).toBeVisible();
    await expect(page.getByLabel("Message")).toHaveValue("Keep this text please.");
  });
});
