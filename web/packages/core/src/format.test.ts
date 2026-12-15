import { describe, expect, it, vi } from "vitest";
import type { Schemas } from "./api";
import {
  ago,
  airDate,
  audioDetails,
  episodeSub,
  episodeSubOut,
  formatParts,
  hms,
  join,
  language,
  minutes,
  movieSub,
  seasonSub,
  showSub,
  since,
  soundType,
  spokenLanguage,
  subtitles,
  videoSub,
} from "./format";

describe("minutes", () => {
  it("shows milliseconds as a runtime, rounded to the minute", () => {
    expect(minutes(29_999)).toBe("");
    expect(minutes(30_000)).toBe("1m");
    expect(minutes(59 * 60_000 + 31_000)).toBe("1h");
    expect(minutes((2 * 60 + 5) * 60_000)).toBe("2h 5m");
  });
  it("shows nothing for an unknown or empty duration", () => {
    expect(minutes(undefined)).toBe("");
    expect(minutes(0)).toBe("");
  });
});

describe("ago", () => {
  const now = Date.parse("2026-01-01T12:00:00Z");
  const at = (s: number) => new Date(now - s * 1000).toISOString();
  it("rounds to a moment, minutes or hours", () => {
    expect(ago(at(5), now)).toBe("a moment ago");
    expect(ago(at(60), now)).toBe("1 minute ago");
    expect(ago(at(5 * 60 + 20), now)).toBe("5 minutes ago");
    expect(ago(at(3 * 3600), now)).toBe("3 hours ago");
  });
  it("treats a clock a little ahead of the server as just now", () => {
    expect(ago(at(-30), now)).toBe("a moment ago");
  });
});

describe("since", () => {
  const now = new Date(2026, 10, 14, 20).getTime();
  it("counts the local day, not the UTC one", () => {
    expect(since("2026-11-14", new Date(2026, 10, 14, 23, 59).getTime())).toBe("today");
    expect(since("2026-11-13", new Date(2026, 10, 14, 0, 1).getTime())).toBe("yesterday");
  });
  it("names a publish date in days, weeks and months", () => {
    expect(since("2026-11-14", now)).toBe("today");
    expect(since("2026-11-13", now)).toBe("yesterday");
    expect(since("2026-11-09", now)).toBe("5 days ago");
    expect(since("2026-11-05", now)).toBe("last week");
    expect(since("2026-10-25", now)).toBe("2 weeks ago");
    expect(since("2026-10-05", now)).toBe("last month");
    expect(since("2026-09-01", now)).toBe("2 months ago");
    expect(since("2024-11-01", now)).toBe("2 years ago");
  });
});

describe("subtitles", () => {
  const t = (language?: string, title?: string, forced = false) =>
    ({ kind: "subtitle", language, title, forced }) as Schemas["Track"];
  const line = (...tracks: Schemas["Track"][]) => subtitles(tracks);

  it("names ISO 639-2 codes, bibliographic and terminological alike, through the platform", () => {
    const names = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
    expect(["eng", "fre", "fra", "ger", "deu"].map((c) => names.of(c))).toEqual([
      "English",
      "French",
      "French",
      "German",
      "German",
    ]);
    expect(names.of("xyz")).toBeUndefined();
    expect(names.of("und")).toBeUndefined();
  });

  it("labels each track by language, then a title that adds to it, then forced", () => {
    expect(line(t("eng"))).toBe("English");
    expect(line(t("eng"), t("eng", "SDH"), t("spa"))).toBe("English, English SDH, Spanish");
    expect(line(t("eng", "English SDH"))).toBe("English SDH");
    expect(line(t("eng", undefined, true))).toBe("English (forced)");
    expect(line(t("xyz"), t(), t("und"))).toBe("XYZ, Unknown");
    expect(line(t("ENG"), t("en-US", "SDH"))).toBe("English, English SDH");
  });

  it("past three tracks, lists the English ones and counts the other languages", () => {
    expect(line(t("eng"), t("eng", "SDH"), t("spa"), t("fre"), t("ger"))).toBe(
      "English, English SDH, +3 other languages",
    );
    expect(line(t("eng"), t("spa"), t("spa", "SDH"), t("spa", undefined, true))).toBe(
      "English, +1 other language",
    );
    expect(line(t("eng"), t("eng"), t("eng"), t("eng"))).toBe("English");
    expect(line(t("en"), t("fre"), t("fra"), t(), t("und"))).toBe("English, +2 other languages");
  });

  it("past three tracks and none English, counts the languages unless there is one", () => {
    expect(line(t("spa"), t("fre"), t("ger"), t("ita"))).toBe("4 languages");
    expect(line(t("spa"), t("spa", "SDH"), t("spa"), t("spa"))).toBe("Spanish, Spanish SDH");
  });

  it("leaves out tracks that are not subtitles", () => {
    expect(subtitles([{ ...t("eng"), kind: "audio" }, t("spa")])).toBe("Spanish");
  });
});

describe("audioDetails", () => {
  const audio = (
    source: Partial<Schemas["AudioSource"]>,
    delivered: Partial<Schemas["AudioDelivered"]> = {},
  ): Schemas["AudioDetails"] => ({
    source: { lossless: false, ...source },
    delivered: { verdict: "direct_play", codec: "flac", lossless: false, ...delivered },
  });

  it("groups a lossless direct play, formatted for reading", () => {
    expect(
      audioDetails(
        audio(
          {
            codec: "flac",
            lossless: true,
            bitrate: 2_115_600,
            sampleRateHz: 96_000,
            bitDepth: 24,
            channels: 2,
            sizeBytes: 67_400_000,
          },
          { bitrate: 2_115_600, lossless: true },
        ),
      ),
    ).toEqual([
      {
        title: "Source",
        rows: [
          { label: "Format", value: "FLAC", lossless: true },
          { label: "Bitrate", value: "2,116 kb/s" },
          { label: "Sample rate", value: "96 kHz" },
          { label: "Bit depth", value: "24-bit" },
          { label: "Channels", value: "Stereo" },
          { label: "Size", value: "67.4 MB" },
        ],
      },
      {
        title: "Delivered",
        rows: [
          { label: "Playback", value: "Direct play", tone: "ok" },
          { label: "Codec", value: "FLAC" },
          { label: "Bitrate", value: "2,116 kb/s" },
        ],
      },
    ]);
  });

  it("leaves out rows that have no value, and marks a transcode as a caution", () => {
    expect(
      audioDetails(
        audio(
          { codec: "opus", sampleRateHz: 44_100, channels: 6 },
          { verdict: "audio_transcode", codec: "aac", bitrate: 256_000 },
        ),
      ),
    ).toEqual([
      {
        title: "Source",
        rows: [
          { label: "Format", value: "OPUS" },
          { label: "Sample rate", value: "44.1 kHz" },
          { label: "Channels", value: "6 channels" },
        ],
      },
      {
        title: "Delivered",
        rows: [
          { label: "Playback", value: "Audio transcode", tone: "warn" },
          { label: "Codec", value: "AAC" },
          { label: "Bitrate", value: "256 kb/s" },
        ],
      },
    ]);
  });

  it("names one channel Mono, and a remux is a success", () => {
    const [src, out] = audioDetails(audio({ channels: 1 }, { verdict: "remux" }));
    expect(src.rows).toEqual([{ label: "Channels", value: "Mono" }]);
    expect(out.rows[0]).toEqual({ label: "Playback", value: "Remux", tone: "ok" });
  });
});

const item = (o: Partial<Schemas["Item"]> & { runtime?: number; date?: string }) =>
  ({
    id: "x",
    kind: "movie",
    parsedTitle: "T",
    ...o,
    metadata: { runtimeMinutes: o.runtime, releaseDate: o.date },
  }) as Schemas["Item"];

describe("join", () => {
  it("separates with a spaced middle dot and drops missing parts", () => {
    expect(join("a", "b")).toBe("a \u00b7 b");
    expect(join("", "b", undefined, false, 0)).toBe("b");
    expect(join(undefined, "")).toBe("");
  });
});

describe("hms", () => {
  it("drops every zero unit", () => {
    expect(hms(114 * 60_000)).toBe("1h 54m");
    expect(hms(2 * 3600_000)).toBe("2h");
    expect(hms((28 * 60 + 12) * 1000)).toBe("28m 12s");
    expect(hms(45_000)).toBe("45s");
    expect(hms(3600_000 + 5000)).toBe("1h 5s");
  });
  it("is empty when unknown or zero", () => {
    expect(hms()).toBe("");
    expect(hms(0)).toBe("");
  });
});

describe("airDate", () => {
  it("is MMM D, YYYY with no zero padding, whatever the zone", () => {
    expect(airDate("1999-10-01")).toBe("Oct 1, 1999");
    expect(airDate("1999-10-31")).toBe("Oct 31, 1999");
    expect(airDate("2026-01-09T00:00:00Z")).toBe("Jan 9, 2026");
  });
  it("is empty when missing", () => {
    expect(airDate(undefined)).toBe("");
  });
});

describe("movieSub", () => {
  it("is the runtime and year", () => {
    expect(movieSub(item({ runtime: 114, parsedYear: 2026 }))).toBe("1h 54m \u00b7 2026");
    expect(movieSub(item({ runtime: 120, parsedYear: 2026 }))).toBe("2h \u00b7 2026");
  });
  it("drops the part it lacks with its separator", () => {
    expect(movieSub(item({ runtime: 114 }))).toBe("1h 54m");
    expect(movieSub(item({ parsedYear: 2026 }))).toBe("2026");
    expect(movieSub(item({}))).toBe("");
  });
});

describe("showSub", () => {
  it("is the typical episode length and the season count", () => {
    expect(showSub(item({ kind: "show", runtime: 45 }), 3)).toBe("45m \u00b7 3 seasons");
    expect(showSub(item({ kind: "show", runtime: 45 }), 1)).toBe("45m \u00b7 1 season");
  });
  it("never says 0 seasons", () => {
    expect(showSub(item({ kind: "show", runtime: 45 }), 0)).toBe("45m");
    expect(showSub(item({ kind: "show", runtime: 45 }))).toBe("45m");
    expect(showSub(item({ kind: "show" }), 2)).toBe("2 seasons");
  });
});

describe("seasonSub", () => {
  const se = (o = {}) => item({ kind: "season", ...o });
  it("is the length, the episode count and the year", () => {
    expect(seasonSub(se({ runtime: 45, date: "2019-03-01" }), 10)).toBe(
      "45m \u00b7 10 episodes \u00b7 2019",
    );
    expect(seasonSub(se({ date: "2019-03-01" }), 1)).toBe("1 episode \u00b7 2019");
  });
  it("takes the typical length, and the first episode's year, when the season has none", () => {
    expect(seasonSub(se(), 8, 30, item({ kind: "episode", date: "2020-05-05" }))).toBe(
      "30m \u00b7 8 episodes \u00b7 2020",
    );
  });
  it("drops what is missing", () => {
    expect(seasonSub(se(), 0)).toBe("");
    expect(seasonSub(se({ runtime: 45 }), 4)).toBe("45m \u00b7 4 episodes");
  });
});

describe("episode sublines", () => {
  const ep = item({ kind: "episode", runtime: 28, date: "1999-10-31" });
  it("in context is the runtime and air date", () => {
    expect(episodeSub(ep)).toBe("28m \u00b7 Oct 31, 1999");
    expect(episodeSub(item({ kind: "episode", date: "1999-10-01" }))).toBe("Oct 1, 1999");
    expect(episodeSub(item({ kind: "episode", runtime: 28 }))).toBe("28m");
  });
  it("out of context is the runtime and show, with no air date", () => {
    expect(episodeSubOut(ep, "Silicon Valley")).toBe("28m \u00b7 Silicon Valley");
    expect(episodeSubOut(ep)).toBe("28m");
    expect(episodeSubOut(item({ kind: "episode" }), "Silicon Valley")).toBe("Silicon Valley");
  });
});

describe("videoSub", () => {
  const now = new Date(2026, 10, 14, 12).getTime();
  const v = { durationMs: 18 * 60_000, publishedOn: "2026-11-13", channelTitle: "ThePrimeagen" };
  it("is the duration, relative date and channel", () => {
    expect(videoSub(v, true, now)).toBe("18m \u00b7 yesterday \u00b7 ThePrimeagen");
  });
  it("drops the channel on its own page, and shows seconds when known", () => {
    expect(videoSub({ ...v, durationMs: 1092_000 }, false, now)).toBe("18m 12s \u00b7 yesterday");
  });
  it("drops what is missing", () => {
    expect(videoSub({ channelTitle: "C" }, true, now)).toBe("C");
    expect(videoSub({ durationMs: 0, channelTitle: "C" }, false, now)).toBe("");
  });
});

describe("language", () => {
  it("names ISO 639-1 and 639-2 codes, region dropped, through the platform", () => {
    expect(["en", "eng", "fre", "fra", "ger", "deu", "es-419", "pt_BR"].map(language)).toEqual([
      "English",
      "English",
      "French",
      "French",
      "German",
      "German",
      "Spanish",
      "Portuguese",
    ]);
    expect([undefined, "", "und", "UND"].map(language)).toEqual(Array(4).fill("Unknown"));
  });
  it("names a code the platform does not know from the ISO table, else by the code", () => {
    // Berber languages, a 639-2 collective code, has no CLDR name.
    expect(new Intl.DisplayNames(["en"], { type: "language", fallback: "none" }).of("ber")).toBe(
      undefined,
    );
    expect(language("ber")).toBe("Berber languages");
    expect(language("xyz")).toBe("XYZ");
  });
});

describe("the audio label", () => {
  const audio = (language?: string) =>
    formatParts([{ kind: "audio", codec: "aac", language, channelLayout: "5.1" }]).find(
      (p) => p.icon === "vol",
    )?.text;

  it("names the language and the sound type, or only the sound type without a language", () => {
    expect(audio("eng")).toBe("English · 5.1");
    expect(audio("xyz")).toBe("XYZ · 5.1");
    expect([undefined, "", "und", "UND", "und-US"].map(audio)).toEqual(Array(5).fill("5.1"));
    expect([undefined, "", "und", "und_US"].map(spokenLanguage)).toEqual(Array(4).fill(undefined));
    expect(spokenLanguage("en-US")).toBe("English");
  });

  it("names the sound by its channels as the other clients do, else as probed", () => {
    expect(soundType({ channels: 6, channelLayout: "5.1(side)" })).toBe("5.1");
    expect(soundType({ channels: 2, channelLayout: "stereo" })).toBe("Stereo");
    expect(soundType({ channels: 3, channelLayout: "2.1" })).toBe("2.1");
    expect(soundType({})).toBeUndefined();
  });
});

describe("without Intl.DisplayNames, as on Hermes", () => {
  it("names ISO 639-1, 639-2/B and 639-2/T codes from the ISO table, else by the code", async () => {
    const real = Object.getOwnPropertyDescriptor(Intl, "DisplayNames")!;
    Reflect.deleteProperty(Intl, "DisplayNames");
    try {
      vi.resetModules();
      const { language } = await import("./format");
      expect(
        ["eng", "en", "fr-CA", "fre", "fra", "GER", "deu", "chi", "zho", "zh"].map(language),
      ).toEqual([
        "English",
        "English",
        "French",
        "French",
        "French",
        "German",
        "German",
        "Chinese",
        "Chinese",
        "Chinese",
      ]);
      // The first of a name's alternatives, as the platform would give.
      expect(["spa", "es", "dut", "nld", "gsw"].map(language)).toEqual([
        "Spanish",
        "Spanish",
        "Dutch",
        "Dutch",
        "Swiss German",
      ]);
      expect(language("xyz")).toBe("XYZ");
      expect(language("und")).toBe("Unknown");
    } finally {
      Object.defineProperty(Intl, "DisplayNames", real);
    }
  });
});
