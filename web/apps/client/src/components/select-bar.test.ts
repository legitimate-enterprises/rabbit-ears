import { describe, expect, it } from "vitest";
import { clickPick } from "./select-bar";

describe("clickPick", () => {
  const order = ["a", "b", "c", "d", "e"];
  /** Applies clicks, [id, shift], in turn from a starting selection and anchor. */
  const run = (clicks: [string, boolean][], start: string[] = [], anchor?: string) => {
    const s = clicks.reduce((s, [id, shift]) => clickPick(order, s.picked, s.anchor, id, shift), {
      picked: new Set(start) as ReadonlySet<string>,
      anchor,
    });
    return { picked: [...s.picked].sort(), anchor: s.anchor };
  };

  it("toggles the clicked item and anchors there", () => {
    expect(run([["b", false]])).toEqual({ picked: ["b"], anchor: "b" });
    expect(
      run([
        ["b", false],
        ["b", false],
      ]),
    ).toEqual({ picked: [], anchor: "b" });
  });

  it("adds the run from the anchor forward and keeps the anchor", () => {
    expect(
      run([
        ["b", false],
        ["d", true],
      ]),
    ).toEqual({ picked: ["b", "c", "d"], anchor: "b" });
  });

  it("adds the run from the anchor backward and keeps the anchor", () => {
    expect(
      run([
        ["d", false],
        ["b", true],
      ]),
    ).toEqual({ picked: ["b", "c", "d"], anchor: "d" });
  });

  it("ranges from where a later toggle moved the anchor", () => {
    expect(
      run([
        ["b", false],
        ["d", false],
        ["e", true],
      ]),
    ).toEqual({
      picked: ["b", "d", "e"],
      anchor: "d",
    });
  });

  it("takes a Shift-click with no anchor as a plain click", () => {
    expect(run([["c", true]])).toEqual({ picked: ["c"], anchor: "c" });
    expect(run([["c", true]], ["c"])).toEqual({ picked: [], anchor: "c" });
  });

  it("adds a range to a disjoint selection without dropping or toggling what it already holds", () => {
    expect(run([["e", true]], ["a", "d"], "c")).toEqual({
      picked: ["a", "c", "d", "e"],
      anchor: "c",
    });
  });

  it("takes a Shift-click as a plain click once the anchor is no longer listed", () => {
    expect(run([["c", true]], ["a"], "z")).toEqual({ picked: ["a", "c"], anchor: "c" });
  });
});
