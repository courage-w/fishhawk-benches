import { describe, expect, it } from "vitest";
import { closestPair, groupByPixels, listNames, zoomToSeparate } from "../../src/lib/pin-groups";

type Pin = { id: string; x: number; y: number };
const pin = (id: string, x: number, y: number): Pin => ({ id, x, y });
const ids = (groups: Pin[][]) => groups.map((g) => g.map((p) => p.id));

describe("groupByPixels", () => {
  it("leaves pins that stand clear of each other alone", () => {
    const pins = [pin("a", 0, 0), pin("b", 100, 0), pin("c", 0, 100)];
    expect(ids(groupByPixels(pins, (p) => p, 32))).toEqual([["a"], ["b"], ["c"]]);
  });

  it("groups pins that would overlap", () => {
    const pins = [pin("a", 0, 0), pin("b", 10, 10), pin("c", 200, 200)];
    expect(ids(groupByPixels(pins, (p) => p, 32))).toEqual([["a", "b"], ["c"]]);
  });

  it("follows chains, so no drawn pin still overlaps another", () => {
    // a–b and b–c touch; a–c don't, but c can't be drawn alone without covering b.
    const pins = [pin("a", 0, 0), pin("c", 60, 0), pin("b", 30, 0)];
    expect(ids(groupByPixels(pins, (p) => p, 32))).toEqual([["a", "c", "b"]]);
  });

  it("joins two groups when a later pin bridges them", () => {
    const pins = [pin("a", 0, 0), pin("b", 20, 0), pin("d", 80, 0), pin("e", 100, 0), pin("bridge", 50, 0)];
    expect(ids(groupByPixels(pins, (p) => p, 32))).toEqual([["a", "b", "d", "e", "bridge"]]);
  });

  it("treats exactly the radius as clear", () => {
    expect(ids(groupByPixels([pin("a", 0, 0), pin("b", 32, 0)], (p) => p, 32))).toEqual([["a"], ["b"]]);
  });

  it("handles no pins and one pin", () => {
    expect(groupByPixels([], (p: Pin) => p, 32)).toEqual([]);
    expect(ids(groupByPixels([pin("a", 5, 5)], (p) => p, 32))).toEqual([["a"]]);
  });
});

describe("zoomToSeparate", () => {
  it("finds the zoom where the closest pair stands clear", () => {
    // 8 px apart at zoom 15 needs 32 px: two doublings, so zoom 17.
    expect(zoomToSeparate([{ x: 0, y: 0 }, { x: 8, y: 0 }], 15, 32, 19)).toBe(17);
  });

  it("rounds up to the map's half-zoom step", () => {
    // 10 px → 32 px needs log2(3.2) ≈ 1.68 more levels: 15 + 1.68 → 17.
    expect(zoomToSeparate([{ x: 0, y: 0 }, { x: 10, y: 0 }], 15, 32, 19)).toBe(17);
    // 12 px → 32 px needs ≈ 1.415: 16.415 → 16.5.
    expect(zoomToSeparate([{ x: 0, y: 0 }, { x: 12, y: 0 }], 15, 32, 19)).toBe(16.5);
  });

  it("gives up when even the closest zoom can't separate them", () => {
    expect(zoomToSeparate([{ x: 0, y: 0 }, { x: 1, y: 0 }], 15, 32, 19)).toBeNull();
    expect(zoomToSeparate([{ x: 3, y: 3 }, { x: 3, y: 3 }], 15, 32, 19)).toBeNull();
  });

  it("never zooms out", () => {
    expect(zoomToSeparate([{ x: 0, y: 0 }, { x: 40, y: 0 }], 15, 32, 19)).toBe(15);
    expect(zoomToSeparate([{ x: 0, y: 0 }], 15, 32, 19)).toBe(15);
  });

  it("measures the closest pair", () => {
    expect(closestPair([{ x: 0, y: 0 }, { x: 3, y: 4 }, { x: 100, y: 0 }])).toBe(5);
    expect(closestPair([])).toBe(Infinity);
  });
});

describe("listNames", () => {
  it("reads like a sentence", () => {
    expect(listNames([])).toBe("");
    expect(listNames(["Oak"])).toBe("Oak");
    expect(listNames(["Oak", "Pond"])).toBe("Oak and Pond");
    expect(listNames(["Oak", "Pond", "Lawn"])).toBe("Oak, Pond and Lawn");
  });
});
