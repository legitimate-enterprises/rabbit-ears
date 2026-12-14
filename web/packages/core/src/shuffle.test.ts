import { describe, expect, it } from "vitest";
import type { Item } from "./data";
import { shuffled } from "./shuffle";
import { uid } from "./uid";

const item = (id: number, extra = {}): Item =>
  ({ id: uid(id), libraryId: uid(1), kind: "episode", parsedTitle: `T${id}`, ...extra }) as Item;
const ids = (xs: Item[]) => xs.map((x) => x.id);
const e1 = item(21);
const e2 = item(22);
const special = item(23);
const gone = item(24, { unavailable: true });

describe("shuffled", () => {
  it("draws every playable item once, unavailable ones left out", () => {
    const all = [e1, e2, gone, special];
    expect(ids(shuffled(all, () => 0))).toEqual([e2.id, special.id, e1.id]);
    expect(ids(shuffled(all, () => 0.99)).sort()).toEqual(ids([e1, e2, special]).sort());
    expect(shuffled([gone])).toEqual([]);
    expect(shuffled([])).toEqual([]);
    expect(ids(shuffled([e1]))).toEqual([e1.id]);
  });

  it("reaches every order of three exactly once over every draw", () => {
    const seen = new Set<string>();
    for (const a of [0, 1, 2])
      for (const b of [0, 1]) {
        const draws = [a / 3, b / 2];
        seen.add(ids(shuffled([e1, e2, special], () => draws.shift()!)).join());
      }
    expect(seen.size).toBe(6);
  });
});
