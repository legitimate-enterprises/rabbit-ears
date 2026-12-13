// The detail page standard's shared pieces: the play target, the format line, the crew merge and
// the header helpers.
import { describe, expect, it } from "vitest";
import type { Schemas } from "../api/client";
import { playTarget, type Item, type WatchState } from "./data";
import { formatParts, mergeCrew, resolution } from "./format";
import { crewRow, eyebrow, formatLine, headline } from "./ui";

const ep = (n: number) => ({ id: `e${n}`, seasonNumber: 1, episodeNumber: n }) as Item;
const eps = [ep(1), ep(2), ep(3)];
const w = (itemId: string, o: Partial<WatchState> = {}) =>
  [itemId, { itemId, positionMs: 0, watched: false, ...o } as WatchState] as const;
const target = (...ws: (readonly [string, WatchState])[]) => {
  const t = playTarget(eps, new Map(ws));
  return t && [t.episode.id, t.resume];
};

describe("playTarget", () => {
  it("resumes the episode in progress", () => {
    expect(
      target(
        w("e1", { watched: true, lastPlayedAt: "2026-01-01" }),
        w("e2", { positionMs: 5000, lastPlayedAt: "2026-01-02" }),
      ),
    ).toEqual(["e2", true]);
  });
  it("plays the next unwatched after the last watched", () => {
    expect(target(w("e1", { watched: true, lastPlayedAt: "2026-01-01" }))).toEqual(["e2", false]);
  });
  it("plays the first episode when none is watched", () => {
    expect(target()).toEqual(["e1", false]);
  });
  it("starts over from the first when every episode is watched", () => {
    expect(
      target(
        w("e1", { watched: true, lastPlayedAt: "1" }),
        w("e2", { watched: true, lastPlayedAt: "2" }),
        w("e3", { watched: true, lastPlayedAt: "3" }),
      ),
    ).toEqual(["e1", false]);
  });
  it("has no target without episodes", () => {
    expect(playTarget([], new Map())).toBeUndefined();
  });
});

describe("formatParts", () => {
  const tracks = [
    { kind: "video", height: 2160, hdrFormat: "dolby_vision" },
    { kind: "audio", language: "fre", channelLayout: "stereo" },
    { kind: "audio", language: "eng", channelLayout: "5.1", isDefault: true },
    { kind: "subtitle", language: "eng" },
    { kind: "subtitle", language: "spa" },
    { kind: "subtitle", language: "eng", isForced: true },
  ] as unknown as Schemas["Track"][];

  it("names resolution, HDR, the default audio track and the subtitle languages", () => {
    expect(formatParts(tracks)).toEqual([
      { icon: "tv", text: "4K" },
      { icon: "sun", text: "Dolby Vision" },
      { icon: "vol", text: "English · 5.1" },
      { icon: "cc", text: "English, Spanish" },
    ]);
  });
  it("leaves out what the file lacks", () => {
    expect(formatParts([{ kind: "video", width: 1280, height: 720 }])).toEqual([
      { icon: "tv", text: "720p" },
    ]);
    expect(formatParts([])).toEqual([]);
  });
  it("takes the first audio track when none is default", () => {
    expect(formatParts([{ kind: "audio", language: "deu" }])).toEqual([
      { icon: "vol", text: "German" },
    ]);
  });
  // The server's bands (edition.Copy.Quality): width or height reaches a band.
  it.each([
    [3200, 100, "4K"],
    [100, 2000, "4K"],
    [1920, 804, "1080p"],
    [1599, 1000, "1080p"],
    [1600, 100, "1080p"],
    [1599, 999, "720p"],
    [1200, 100, "720p"],
    [100, 700, "720p"],
    [1199, 699, "SD"],
  ])("labels %i x %i as %s", (w, h, label) => expect(resolution(w, h)).toBe(label));
  it("labels the format line by width as well as height", () => {
    expect(formatParts([{ kind: "video", width: 1920, height: 804 }])).toEqual([
      { icon: "tv", text: "1080p" },
    ]);
  });
  it("names each HDR format", () => {
    const hdr = (f: string) =>
      formatParts([{ kind: "video", height: 1080, hdrFormat: f }] as Schemas["Track"][])[1].text;
    expect([hdr("hdr10"), hdr("hdr10plus"), hdr("hlg")]).toEqual(["HDR10", "HDR10+", "HLG"]);
  });
});

describe("mergeCrew", () => {
  const c = (personId: string, job: string) =>
    ({ personId, name: personId.toUpperCase(), job }) as Schemas["Credit"];
  it("keeps server order, a person once at their first credit with the jobs joined", () => {
    const m = mergeCrew([c("a", "Director"), c("b", "Editor"), c("a", "Writer"), c("a", "Writer")]);
    expect(m.map((x) => [x.personId, x.job])).toEqual([
      ["a", "Director, Writer"],
      ["b", "Editor"],
    ]);
  });
});

describe("header helpers", () => {
  it("titles with the year and a rating badge", () => {
    const h1 = headline("Heat", 1995, "R");
    expect(h1.textContent).toBe("Heat (1995) R");
    expect(h1.querySelectorAll(".rated").length).toBe(1);
  });
  it("drops the year and the badge when unknown", () => {
    const h1 = headline("3. Pilot");
    expect(h1.textContent).toBe("3. Pilot");
    expect(h1.querySelector(".rated")).toBeNull();
  });
  it("links each part of the eyebrow", () => {
    const e = eyebrow(["Show", "#/show/1"], ["Season 2", "#/season/2"]);
    expect(e.textContent).toBe("Show · Season 2");
    expect([...e.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([
      "#/show/1",
      "#/season/2",
    ]);
  });
  it("hides an empty format line", () => {
    expect(formatLine([]).hidden).toBe(true);
    const l = formatLine([{ kind: "video", height: 1080 }]);
    expect(l.hidden).toBe(false);
    expect(l.querySelector("svg")).not.toBeNull();
  });
  it("shows no crew row when empty, else photo-less name and jobs", () => {
    expect(crewRow([])).toBeNull();
    const row = crewRow([{ personId: "a", name: "Ann", job: "Director" }]);
    expect(row!.querySelector("a")!.textContent).toBe("AnnDirector");
  });
});
