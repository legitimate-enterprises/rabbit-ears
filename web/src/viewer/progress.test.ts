// A container's place: how it is worded, played and written.
import { describe, expect, it } from "vitest";
import { continues, place, placeIn, startHref, type Progress } from "./progress";

const at = (status: Progress["status"], index = 3, count = 27): Progress => ({
  collectionId: "c",
  status,
  index,
  count,
  startedAt: "2026-01-01T00:00:00Z",
  changedAt: "2026-01-01T00:00:00Z",
});

describe("progress words", () => {
  it("counts the current row from one", () => {
    expect(place(at("next"))).toBe("4 of 27");
    expect(placeIn(at("resuming"), "MCU Chronological")).toBe("4 of 27 in MCU Chronological");
    expect(place(at("next", 0, 1))).toBe("1 of 1");
  });

  it("continues while progress has not run out", () => {
    expect(continues(at("next"))).toBe(true);
    expect(continues(at("resuming"))).toBe(true);
    expect(continues(at("complete"))).toBe(false);
    expect(continues(undefined)).toBe(false);
  });
});

describe("startHref", () => {
  it("plays a playlist row by its index and a collection movie by its collection", () => {
    expect(startHref({ kind: "playlist", id: "p" }, "i", 3)).toBe("#/play/i?playlist=p&n=3");
    expect(startHref({ kind: "playlist", id: "p" }, "i")).toBe("#/play/i?playlist=p&n=0");
    expect(startHref({ kind: "collection", id: "c" }, "i")).toBe("#/play/i?collection=c");
    expect(startHref({ kind: "collection", id: "c" }, "i", 0, "e")).toBe(
      "#/play/i?collection=c&edition=e",
    );
  });
});
