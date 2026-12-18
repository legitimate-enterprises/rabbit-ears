import { describe, expect, it } from "vitest";
import { barAt } from "./bar";

describe("barAt", () => {
  it("shows the pending start while the element still reads 0", () => {
    expect(barAt({ elementMs: 0, pendingMs: 90_000, durationS: 600 })).toEqual({
      c: 90,
      d: 600,
      ms: 90_000,
    });
  });

  it("shows the element once it has moved, whatever start is still pending", () => {
    expect(barAt({ elementMs: 95_500, pendingMs: 90_000, durationS: 600 })).toEqual({
      c: 95.5,
      d: 600,
      ms: 95_500,
    });
  });

  it("shows the element's position when no start is pending", () => {
    expect(barAt({ elementMs: 0, durationS: 600 })).toEqual({ c: 0, d: 600, ms: 0 });
  });
});
