import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchStart } from "./start-watch";

describe("watchStart", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const video = (readyState = 0) => {
    const v = document.createElement("video");
    Object.defineProperty(v, "readyState", { get: () => readyState });
    return v;
  };

  it("fails a load that never loads a frame within the window", () => {
    const late = vi.fn();
    watchStart(video(), 1000, late);
    vi.advanceTimersByTime(999);
    expect(late).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(late).toHaveBeenCalledOnce();
  });

  it("lets a load that loaded a frame be, paused or not", () => {
    const late = vi.fn();
    const v = video();
    watchStart(v, 1000, late);
    v.dispatchEvent(new Event("loadeddata"));
    vi.advanceTimersByTime(2000);
    expect(late).not.toHaveBeenCalled();
    watchStart(video(2), 1000, late);
    vi.advanceTimersByTime(2000);
    expect(late).not.toHaveBeenCalled();
  });

  it("stops watching when told", () => {
    const late = vi.fn();
    watchStart(video(), 1000, late)();
    vi.advanceTimersByTime(2000);
    expect(late).not.toHaveBeenCalled();
  });
});
