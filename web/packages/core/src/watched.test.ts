import { describe, expect, it } from "vitest";
import { watchStatus } from "./watched";

describe("watchStatus of a single title", () => {
  it("is unwatched with no state, or no position and not watched", () => {
    expect(watchStatus(undefined)).toBe("unwatched");
    expect(watchStatus({ watched: false, positionMs: 0 })).toBe("unwatched");
  });
  it("is partial with a position and not watched", () => {
    expect(watchStatus({ watched: false, positionMs: 5000 })).toBe("partial");
  });
  it("is watched when watched, whatever the position", () => {
    expect(watchStatus({ watched: true, positionMs: 0 })).toBe("watched");
    expect(watchStatus({ watched: true, positionMs: 5000 })).toBe("watched");
  });
});

describe("watchStatus of a container", () => {
  it("is unwatched when no child is watched or in progress", () => {
    expect(watchStatus({ total: 3, watched: 0, started: false })).toBe("unwatched");
  });
  it("is partial with one child in progress and none watched", () => {
    expect(watchStatus({ total: 3, watched: 0, started: true })).toBe("partial");
  });
  it("is partial with some, not all, watched", () => {
    expect(watchStatus({ total: 3, watched: 1, started: false })).toBe("partial");
    expect(watchStatus({ total: 3, watched: 2, started: true })).toBe("partial");
  });
  it("is watched when every child is", () => {
    expect(watchStatus({ total: 3, watched: 3, started: false })).toBe("watched");
    expect(watchStatus({ total: 1, watched: 1, started: true })).toBe("watched");
  });
  it("is unwatched when empty", () => {
    expect(watchStatus({ total: 0, watched: 0, started: false })).toBe("unwatched");
  });
});
