import { describe, expect, it } from "vitest";
import { cumulative, planWalk, walkFileSchema, walkingTime } from "../../src/lib/walk-plan";
import { distanceMeters } from "../../src/lib/geo";

// A straight east-west street at FishHawk's latitude: 0.0001° of longitude ≈ 9.8 m here.
const LAT = 27.85;
const at = (step: number): [number, number] => [LAT, -82.22 + step * 0.0001];
const line = (from: number, to: number) => {
  const pts: [number, number][] = [];
  const dir = to >= from ? 1 : -1;
  for (let i = from; dir > 0 ? i <= to : i >= to; i += dir) pts.push(at(i));
  return pts;
};
const bench = (slug: string, step: number) => ({ slug, location: { lat: LAT, lng: at(step)[1] } });
const STEP = distanceMeters({ lat: LAT, lng: at(0)[1] }, { lat: LAT, lng: at(1)[1] });

describe("planWalk", () => {
  it("measures the line and puts benches at their distance along it", () => {
    const track = line(0, 100);
    const plan = planWalk(track, [bench("a", 0), bench("b", 40), bench("c", 100)]);
    expect(plan.meters).toBeCloseTo(100 * STEP, 0);
    expect(plan.stops.map((s) => s.n)).toEqual([1, 2, 3]);
    expect(plan.stops[1].along).toBeCloseTo(40 * STEP, 0);
    expect(plan.stops[1].leg).toBeCloseTo(40 * STEP, 0);
    expect(plan.stops[2].leg).toBeCloseTo(60 * STEP, 0);
    expect(plan.home).toBeCloseTo(0, 5);
    expect(plan.loop).toBe(false);
  });

  it("on a loop, the first bench is the start, not the finish where the line comes back to it", () => {
    // Out to 50 and back to 0 along the same street.
    const track = [...line(0, 50), ...line(49, 0)];
    const plan = planWalk(track, [bench("start", 0), bench("far", 50)]);
    expect(plan.loop).toBe(true);
    expect(plan.stops[0].along).toBe(0);
    expect(plan.stops[1].along).toBeCloseTo(50 * STEP, 0);
    expect(plan.home).toBeCloseTo(50 * STEP, 0);
  });

  it("uses the visit that comes after the previous bench on an out-and-back", () => {
    // Bench "mid" is passed on the way out and again on the way back; the walk visits it after "far".
    const track = [...line(0, 50), ...line(49, 0)];
    const plan = planWalk(track, [bench("start", 0), bench("far", 50), bench("mid", 20)]);
    expect(plan.stops[2].along).toBeCloseTo(80 * STEP, 0);
    expect(plan.stops[2].leg).toBeCloseTo(30 * STEP, 0);
  });

  it("refuses a walk whose line never reaches a bench", () => {
    expect(() => planWalk(line(0, 10), [bench("a", 0), { slug: "away", location: { lat: LAT + 0.01, lng: at(5)[1] } }])).toThrow(
      /never comes within .* of away/,
    );
  });

  it("refuses benches listed out of walking order when the line doesn't come back", () => {
    expect(() => planWalk(line(0, 50), [bench("a", 0), bench("late", 50), bench("early", 10)])).toThrow(/early/);
  });
});

describe("walk helpers", () => {
  it("adds up distance along the line", () => {
    const sums = cumulative(line(0, 3));
    expect(sums).toHaveLength(4);
    expect(sums[3]).toBeCloseTo(3 * STEP, 5);
  });

  it("rounds walking time to five minutes", () => {
    expect(walkingTime(100)).toBe("5 min");
    expect(walkingTime(1600)).toBe("20 min");
    expect(walkingTime(4800)).toBe("1 hr");
    expect(walkingTime(7700)).toBe("1 hr 35 min");
  });

  it("validates walk files strictly", () => {
    const ok = { name: "Loop", benches: ["a", "b"], track: [at(0), at(1)] };
    expect(walkFileSchema.safeParse(ok).success).toBe(true);
    expect(walkFileSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(walkFileSchema.safeParse({ ...ok, benches: ["Not A Slug", "b"] }).success).toBe(false);
    expect(walkFileSchema.safeParse({ ...ok, track: [[95, 0], at(1)] }).success).toBe(false);
    expect(walkFileSchema.safeParse({ ...ok, benches: ["a"] }).success).toBe(false);
  });
});

describe("planWalk passing nearby", () => {
  it("doesn't count passing a bench on a parallel street, only arriving at it", () => {
    // Street 1 runs 20 m north of the bench; the walk then comes back along the bench's own path.
    const north = 20 / 111_320;
    const track: [number, number][] = [
      ...line(0, 30).map(([lat, lng]) => [lat + north, lng] as [number, number]),
      ...line(30, 0),
    ];
    const plan = planWalk(track, [{ slug: "corner", location: { lat: LAT + north, lng: at(0)[1] } }, bench("bench", 15)]);
    // Street 1 passes "bench" ~20 m away at step 15; the real visit is on the way back: 30 steps out,
    // the 20 m cross street, then 15 steps back.
    expect(plan.stops[1].along).toBeCloseTo(45 * STEP + 20, 0);
  });
});
