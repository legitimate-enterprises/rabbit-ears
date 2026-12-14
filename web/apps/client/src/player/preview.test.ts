import { describe, expect, it } from "vitest";
import { chapterAt, chapterIndex, nextChapter, previousChapter, scrub } from "./preview";
import { uid } from "@rabbit-ears/core/uid";

const frames = {
  intervalMs: 10_000,
  count: 12,
  width: 320,
  height: 180,
  frameUrl: "/api/v2/streams/k/0/previews/{n}.jpg",
  bifUrl: "/api/v2/streams/k/0/previews.bif",
};
const bar = { left: 100, width: 1000 };
const DURATION = 115_000;

describe("scrub", () => {
  it("picks the frame nearest the pointer's time", () => {
    const s = scrub(frames, 100 + 500, bar, DURATION, 260);
    expect(s.ms).toBe(57_500);
    expect(s.index).toBe(6);
    expect(s.url).toBe("/api/v2/streams/k/0/previews/6.jpg");
  });
  it("clamps to the first and last frame", () => {
    expect(scrub(frames, 0, bar, DURATION, 260).index).toBe(0);
    expect(scrub(frames, 5000, bar, DURATION, 260)).toMatchObject({ index: 11, ms: DURATION });
  });
  it("keeps the card inside the bar", () => {
    expect(scrub(frames, 100, bar, DURATION, 260).left).toBe(130);
    expect(scrub(frames, 1100, bar, DURATION, 260).left).toBe(870);
    expect(scrub(frames, 600, bar, DURATION, 260).left).toBe(500);
  });
  it("survives a bar with no width", () => {
    expect(scrub(frames, 50, { left: 0, width: 0 }, DURATION, 260)).toMatchObject({
      index: 0,
      ms: 0,
    });
  });
});

describe("chapterAt", () => {
  const chapters = [
    { id: uid(1), position: 0, startMs: 0, endMs: 60_000, title: "Cold open" },
    { id: uid(2), position: 1, startMs: 60_000, endMs: 120_000 },
  ];
  it("names the chapter that holds the time, numbering untitled ones", () => {
    expect(chapterAt(chapters, 30_000)).toBe("Cold open");
    expect(chapterAt(chapters, 60_000)).toBe("Chapter 2");
    expect(chapterAt([], 1)).toBeUndefined();
  });
});

describe("moving by chapter", () => {
  // The first chapter starts 5 s in; chapter 2 is untitled.
  const chapters = [
    { id: uid(1), position: 0, startMs: 5_000, endMs: 60_000, title: "Cold open" },
    { id: uid(2), position: 1, startMs: 60_000, endMs: 120_000 },
    { id: uid(3), position: 2, startMs: 120_000, endMs: 200_000, title: "Credits" },
  ];
  it("is in the last chapter to start at or before the position, and none before the first", () => {
    expect(
      [0, 4_999, 5_000, 59_999, 60_000, 199_000, 250_000].map((ms) => chapterIndex(chapters, ms)),
    ).toEqual([-1, -1, 0, 0, 1, 2, 2]);
    expect(chapterAt(chapters, 1_000)).toBeUndefined();
    // A position past one chapter's end and short of the next's start is still in the first.
    expect(chapterAt([{ ...chapters[0], endMs: 50_000 }, chapters[1]], 55_000)).toBe("Cold open");
  });
  it("goes next to the first chapter that starts after the position, and nowhere from the last", () => {
    expect(nextChapter(chapters, 0)).toBe(5_000);
    expect(nextChapter(chapters, 5_000)).toBe(60_000);
    expect(nextChapter(chapters, 60_000)).toBe(120_000);
    expect(nextChapter(chapters, 120_000)).toBeUndefined();
    expect(nextChapter(chapters, 199_000)).toBeUndefined();
  });
  it("goes back to the chapter's start after 3 s in it, else to the start of the one before", () => {
    expect(previousChapter(chapters, 63_001)).toBe(60_000);
    expect(previousChapter(chapters, 63_000)).toBe(5_000);
    expect(previousChapter(chapters, 60_000)).toBe(5_000);
    expect(previousChapter(chapters, 120_500)).toBe(60_000);
  });
  it("has no previous chapter within 3 s of the first one's start, or before it", () => {
    expect(previousChapter(chapters, 8_001)).toBe(5_000);
    expect(previousChapter(chapters, 8_000)).toBeUndefined();
    expect(previousChapter(chapters, 5_000)).toBeUndefined();
    expect(previousChapter(chapters, 1_000)).toBeUndefined();
  });
});
