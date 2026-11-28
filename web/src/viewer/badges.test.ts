import { describe, expect, it } from "vitest";
import { statusBadges } from "./ui";

describe("statusBadges", () => {
  it.each([
    [{}, []],
    [{ shared: false, smart: false }, []],
    [{ shared: true }, ["Shared"]],
    [{ smart: true }, ["Smart"]],
    [{ smart: true, shared: true }, ["Shared", "Smart"]],
  ])("%j carries %j, Shared first", (entry, labels) => {
    expect(statusBadges(entry)).toEqual(labels);
  });
});
