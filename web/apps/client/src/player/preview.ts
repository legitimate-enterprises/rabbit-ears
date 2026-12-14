// Seek preview geometry: where the pointer is on the bar, which frame of the
// stream's previews shows there, and where the card sits.
import type { Schemas } from "@rabbit-ears/core";

type Previews = Schemas["PreviewFrames"];

/** x is a viewport coordinate; bar is the slider's rectangle. */
export function scrub(
  p: Previews | undefined,
  x: number,
  bar: { left: number; width: number },
  durationMs: number,
  cardWidth: number,
) {
  const px = bar.width > 0 ? Math.min(bar.width, Math.max(0, x - bar.left)) : 0;
  const ms = bar.width > 0 ? (px / bar.width) * durationMs : 0;
  // Frame n is the keyframe nearest n × intervalMs.
  const index = p && Math.min(p.count - 1, Math.max(0, Math.round(ms / p.intervalMs)));
  const half = cardWidth / 2;
  return {
    ms,
    index,
    url: p?.frameUrl.replace("{n}", String(index)),
    left: Math.max(half, Math.min(bar.width - half, px)),
  };
}

// Chapters come in start order. Every client moves by the same rule.
type Chapter = Schemas["Chapter"];

/** The chapter in play at ms: the last to start at or before it; -1 before the first. */
export const chapterIndex = (chapters: Chapter[], ms: number) =>
  chapters.findLastIndex((c) => c.startMs <= ms);

export const chapterName = (chapters: Chapter[], i: number) =>
  chapters[i].title || `Chapter ${i + 1}`;

export function chapterAt(chapters: Chapter[], ms: number): string | undefined {
  const i = chapterIndex(chapters, ms);
  return i < 0 ? undefined : chapterName(chapters, i);
}

/** Where Next chapter goes from ms; undefined from the last chapter. */
export const nextChapter = (chapters: Chapter[], ms: number) =>
  chapters.find((c) => c.startMs > ms)?.startMs;

/** Where Previous chapter goes from ms: the chapter's own start once more than 3 s into it,
 *  else the start of the one before; undefined before 3 s into the first. */
export function previousChapter(chapters: Chapter[], ms: number): number | undefined {
  const i = chapterIndex(chapters, ms);
  if (i < 0) return undefined;
  if (ms - chapters[i].startMs > 3000) return chapters[i].startMs;
  return chapters[i - 1]?.startMs;
}
