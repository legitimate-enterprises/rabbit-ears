import { describe, expect, it } from "vitest";
import { runNext, startRun } from "./shuffle-run";

const q = (s: string) => new URLSearchParams(s);

describe("a shuffle run", () => {
  it("starts at the first of its order from the title's beginning, and follows it to the end", () => {
    const picks = [
      { id: "a", title: "A" },
      { id: "b", title: "B" },
      { id: "c", title: "C" },
    ];
    const first = startRun(picks)!;
    const id0 = /^\/play\/(.)\?pos=0&shuffle=0$/.exec(first)![1];
    expect(picks.map((p) => p.id)).toContain(id0);
    const seen = [id0];
    for (let n = 0; n < 2; n++) {
      const next = runNext(seen[n], q(`shuffle=${n}`))!;
      const m = /^\/play\/(.)\?pos=0&shuffle=(\d)$/.exec(next.href)!;
      expect(Number(m[2])).toBe(n + 1);
      expect(next.title).toBe(picks.find((p) => p.id === m[1])!.title);
      seen.push(m[1]);
    }
    expect([...seen].sort()).toEqual(["a", "b", "c"]);
    expect(runNext(seen[2], q("shuffle=2"))).toBeUndefined();
  });

  it("is gone after a play outside it, and for an item that is not at its place", () => {
    startRun([
      { id: "a", title: "A" },
      { id: "b", title: "B" },
    ]);
    expect(runNext("zzz", q("shuffle=0"))).toBeUndefined();
    expect(runNext("a", q(""))).toBeNull();
    expect(runNext("a", q("shuffle=0"))).toBeUndefined();
  });

  it("starts none for no titles", () => {
    expect(startRun([])).toBeUndefined();
  });
});
