import { describe, expect, it } from "vitest";
import { runNext, startRun } from "./shuffle-run";

const q = (s: string) => new URLSearchParams(s);

describe("shuffle run", () => {
  it("starts at the run's first title from its beginning and names each next until the last", () => {
    // A random of 0 swaps each title with the first, so a, b, c comes out b, c, a.
    expect(
      startRun(
        [
          { id: "a", title: "A" },
          { id: "b", title: "B" },
          { id: "c", title: "C" },
        ],
        () => 0,
      ),
    ).toBe("/play/b?pos=0&shuffle=0");
    expect(runNext("b", q("pos=0&shuffle=0"))).toEqual({
      href: "/play/c?pos=0&shuffle=1",
      title: "C",
    });
    expect(runNext("c", q("shuffle=1"))).toEqual({ href: "/play/a?pos=0&shuffle=2", title: "A" });
    expect(runNext("a", q("shuffle=2"))).toBeUndefined();
    // Another title at that place is not the run's.
    expect(runNext("a", q("shuffle=0"))).toBeUndefined();
  });

  it("ends the run on a play outside it", () => {
    startRun([
      { id: "a", title: "A" },
      { id: "b", title: "B" },
    ]);
    expect(runNext("a", q("pos=0"))).toBeNull();
    expect(runNext("a", q("shuffle=0"))).toBeUndefined();
  });
});
