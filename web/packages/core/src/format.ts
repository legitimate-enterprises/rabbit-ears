import { iso6392 } from "iso-639-2";
import type { Schemas } from "./api";

export const runtimeYear = (min?: number, year?: number) =>
  [runtime(min), year ? `(${year})` : ""].filter(Boolean).join(" ");

/** The line under a tile: a movie's runtime and year, else the runtime alone. */
export const itemLine = (i: Schemas["Item"]) =>
  i.kind === "movie"
    ? runtimeYear(i.metadata?.runtimeMinutes, i.parsedYear)
    : runtime(i.metadata?.runtimeMinutes);

export const runtime = (min?: number) =>
  !min
    ? ""
    : min < 60
      ? `${min}m`
      : min % 60
        ? `${Math.floor(min / 60)}h ${min % 60}m`
        : `${min / 60}h`;

/** A duration in milliseconds as hours, minutes and seconds, each left out when zero: "28m 12s". */
export const hms = (ms = 0) => {
  const t = Math.max(0, Math.round(ms / 1000));
  return [
    [Math.floor(t / 3600), "h"],
    [Math.floor((t % 3600) / 60), "m"],
    [t % 60, "s"],
  ]
    .filter(([n]) => n)
    .map(([n, u]) => `${n}${u}`)
    .join(" ");
};

/** runtime() of a duration in milliseconds. */
export const minutes = (ms = 0) => runtime(Math.round(ms / 60000));

export const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
};

export const left = (totalMin: number | undefined, positionMs: number) =>
  totalMin ? runtime(Math.max(1, Math.round(totalMin - positionMs / 60000))) + " left" : "";

export const plural = (n: number, one: string, many = one + "s") =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** "a moment ago", "5 minutes ago", "3 hours ago". */
export const ago = (iso: string, now = Date.now()) => {
  const min = Math.floor((now - Date.parse(iso)) / 60000);
  return min < 1
    ? "a moment ago"
    : min < 60
      ? `${plural(min, "minute")} ago`
      : `${plural(Math.floor(min / 60), "hour")} ago`;
};

/** The subline separator, with a space on each side. */
export const SEP = " · ";

/** The parts of a subline joined by SEP; a missing part goes with its separator. */
export const join = (...parts: (string | number | false | null | undefined)[]) =>
  parts.filter(Boolean).join(SEP);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DATE = /^(\d{4})-(\d\d)-(\d\d)/;

/** "Oct 1, 1999" for a date (YYYY-MM-DD), whatever the time zone; empty when missing. */
export const airDate = (date?: string) => {
  const m = DATE.exec(date ?? "");
  return m ? `${MONTHS[+m[2] - 1]} ${+m[3]}, ${m[1]}` : "";
};

const yearOf = (date?: string) => /^\d{4}/.exec(date ?? "")?.[0] ?? "";

type Item = Schemas["Item"];

/** A movie's subline: "1h 54m · 2026". */
export const movieSub = (i: Item) => join(runtime(i.metadata?.runtimeMinutes), i.parsedYear);

/** A show's subline: "1h · 3 seasons"; seasons is left out when unknown or none. */
export const showSub = (i: Item, seasons?: number) =>
  join(runtime(i.metadata?.runtimeMinutes), seasons && plural(seasons, "season"));

/**
 * A season's subline: "45m · 10 episodes · 2019". The duration is the season's own, else typical,
 * the show's; the year is the season's, else its first episode's.
 */
export const seasonSub = (se: Item, episodes: number, typical?: number, first?: Item) =>
  join(
    runtime(se.metadata?.runtimeMinutes ?? typical),
    episodes && plural(episodes, "episode"),
    yearOf(se.metadata?.releaseDate) || yearOf(first?.metadata?.releaseDate),
  );

/** An episode's subline on its own show's or season's pages: "28m · Oct 31, 1999". */
export const episodeSub = (e: Item) =>
  join(runtime(e.metadata?.runtimeMinutes), airDate(e.metadata?.releaseDate));

/** An episode's subline anywhere else: "28m · Silicon Valley". */
export const episodeSubOut = (e: Item, show?: string) =>
  join(runtime(e.metadata?.runtimeMinutes), show);

/** A video's subline: "18m 5s · yesterday · ThePrimeagen"; the channel is left out on its own pages. */
export const videoSub = (
  v: Pick<Schemas["YouTubeVideo"], "durationMs" | "publishedOn" | "channelTitle">,
  withChannel: boolean,
  now = Date.now(),
) =>
  join(
    hms(v.durationMs),
    v.publishedOn && since(v.publishedOn, now),
    withChannel && v.channelTitle,
  );

/** "today", "yesterday", "5 days ago", "last week", "last month" for a publish date (YYYY-MM-DD) by the local day. */
export const since = (date: string, now = Date.now()) => {
  const n = new Date(now);
  const [y, m, day] = date.slice(0, 10).split("-").map(Number);
  const d = Math.round(
    (Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()) - Date.UTC(y, m - 1, day)) / 864e5,
  );
  if (d <= 0) return "today";
  if (d === 1) return "yesterday";
  if (d < 7) return `${d} days ago`;
  if (d < 14) return "last week";
  if (d < 30) return `${Math.floor(d / 7)} weeks ago`;
  if (d < 60) return "last month";
  if (d < 365) return `${Math.floor(d / 30)} months ago`;
  const y2 = Math.floor(d / 365);
  return y2 === 1 ? "last year" : `${y2} years ago`;
};

// Made on first use: Hermes (React Native) has no Intl.DisplayNames, and there the ISO table stands in.
let names: Intl.DisplayNames | null | undefined;
const namer = () =>
  names === undefined
    ? (names = Intl.DisplayNames
        ? new Intl.DisplayNames(["en"], { type: "language", fallback: "none" })
        : null)
    : names;
let table: Map<string, string> | undefined;
/** The ISO 639-2 English name of a 639-1 or 639-2 (B or T) code; the first of its alternatives. */
const isoName = (code: string) =>
  (table ??= new Map(
    iso6392.flatMap((l) =>
      [l.iso6391, l.iso6392B, l.iso6392T].flatMap((c) =>
        c ? [[c, l.name.split(";")[0]] as const] : [],
      ),
    ),
  )).get(code);
/**
 * English name of a probed language code, any region dropped: the platform's, else the ISO
 * table's, else the code; "Unknown" when missing or und.
 */
export const language = (code?: string) => {
  const base = code?.split(/[-_]/)[0].toLowerCase();
  if (!base || base === "und") return "Unknown";
  let name: string | undefined;
  try {
    name = namer()?.of(base);
  } catch {
    // A code the platform rejects as malformed is named as one it does not know.
  }
  return name ?? isoName(base) ?? base.toUpperCase();
};
/** The language a track names, as language names it; undefined for none (missing or und), never "Unknown". */
export const spokenLanguage = (code?: string) =>
  /^(und)?([-_]|$)/i.test(code ?? "") ? undefined : language(code);
const SOUND: Record<number, string> = { 1: "Mono", 2: "Stereo", 6: "5.1", 8: "7.1" };
/** An audio track's sound as the other clients name it ("Stereo", "5.1"), else as probed. */
export const soundType = (t: Pick<Schemas["Track"], "channels" | "channelLayout">) =>
  (t.channels && SOUND[t.channels]) || t.channelLayout;
const english = (t: Schemas["Track"]) => /^(eng|en)([-_]|$)/i.test(t.language ?? "");
const label = (t: Schemas["Track"]) => {
  const n = language(t.language);
  const named = !t.title
    ? n
    : t.title.toLowerCase().includes(n.toLowerCase())
      ? t.title
      : `${n} ${t.title}`;
  return t.forced ? `${named} (forced)` : named;
};
const labels = (ts: Schemas["Track"][]) => [...new Set(ts.map(label))].join(", ");

/**
 * The details Subtitles line, the same on every client: each track labeled, or past three
 * tracks the English ones and a count of the other languages.
 */
export const subtitles = (tracks: Schemas["Track"][]) => {
  const subs = tracks.filter((t) => t.kind === "subtitle");
  if (subs.length <= 3) return labels(subs);
  const en = subs.filter(english);
  const others = new Set(subs.filter((t) => !english(t)).map((t) => language(t.language))).size;
  if (!en.length) return others === 1 ? labels(subs) : plural(others, "language");
  return others ? `${labels(en)}, +${plural(others, "other language")}` : labels(en);
};

/** "4K", "1080p", "720p" or "SD" by the server's bands (edition.Copy.Quality): width or height. */
export const resolution = (width: number, height: number) =>
  width >= 3200 || height >= 2000
    ? "4K"
    : width >= 1600 || height >= 1000
      ? "1080p"
      : width >= 1200 || height >= 700
        ? "720p"
        : "SD";

const HDR = { dolby_vision: "Dolby Vision", hdr10: "HDR10", hdr10plus: "HDR10+", hlg: "HLG" };

type Probed = Pick<Schemas["Track"], "kind"> & Partial<Schemas["Track"]>;

/**
 * The format line's parts for the file Play will use, each an icon name and its text; a part
 * the file lacks is left out. Audio is the default track, else the first.
 */
export function formatParts(tracks: Probed[]): { icon: string; text: string }[] {
  const video = tracks.find((t) => t.kind === "video");
  const audios = tracks.filter((t) => t.kind === "audio");
  const audio = audios.find((t) => t.isDefault) ?? audios[0];
  const subs = [
    ...new Set(tracks.filter((t) => t.kind === "subtitle").map((t) => language(t.language))),
  ];
  return [
    {
      icon: "tv",
      text: video?.width || video?.height ? resolution(video.width ?? 0, video.height ?? 0) : "",
    },
    { icon: "sun", text: video?.hdrFormat ? HDR[video.hdrFormat] : "" },
    { icon: "vol", text: audio ? join(spokenLanguage(audio.language), soundType(audio)) : "" },
    { icon: "cc", text: subs.join(", ") },
  ].filter((p) => p.text);
}

/** One entry per person, their jobs joined, at the place of their first credit. */
export function mergeCrew(crew: Schemas["Credit"][]) {
  const by = new Map<string, { credit: Schemas["Credit"]; jobs: string[] }>();
  for (const c of crew) {
    const e = by.get(c.personId) ?? { credit: c, jobs: [] };
    if (c.job && !e.jobs.includes(c.job)) e.jobs.push(c.job);
    by.set(c.personId, e);
  }
  return [...by.values()].map(({ credit, jobs }) => ({ ...credit, job: jobs.join(", ") }));
}

export const VERDICT: Record<Schemas["Verdict"], string> = {
  direct_play: "Direct play",
  remux: "Remux",
  audio_transcode: "Audio transcode",
  video_transcode: "Video transcode",
};

export interface DetailRow {
  label: string;
  value: string;
  lossless?: boolean;
  tone?: "ok" | "warn";
}

const kbps = (bps: number) => `${Math.round(bps / 1000).toLocaleString("en-US")} kb/s`;
const channels = (n: number) => (n === 1 ? "Mono" : n === 2 ? "Stereo" : `${n} channels`);

/** The song details panel: the source file and what is delivered, a row left out when absent. */
export function audioDetails({ source: s, delivered: d }: Schemas["AudioDetails"]) {
  const row = <T>(
    label: string,
    v: T | undefined,
    show: (v: T) => string,
    more = {},
  ): DetailRow[] => (v === undefined ? [] : [{ label, value: show(v), ...more }]);
  const groups: { title: string; rows: DetailRow[] }[] = [
    {
      title: "Source",
      rows: [
        ...row("Format", s.codec, (c) => c.toUpperCase(), s.lossless ? { lossless: true } : {}),
        ...row("Bitrate", s.bitrate, kbps),
        ...row("Sample rate", s.sampleRateHz, (hz) => `${hz / 1000} kHz`),
        ...row("Bit depth", s.bitDepth, (b) => `${b}-bit`),
        ...row("Channels", s.channels, channels),
        ...row("Size", s.sizeBytes, (b) => `${(b / 1e6).toFixed(1)} MB`),
      ],
    },
    {
      title: "Delivered",
      rows: [
        ...row("Playback", d.verdict, (v) => VERDICT[v], {
          tone: d.verdict === "direct_play" || d.verdict === "remux" ? "ok" : "warn",
        }),
        ...row("Codec", d.codec, (c) => c.toUpperCase()),
        ...row("Bitrate", d.bitrate, kbps),
      ],
    },
  ];
  return groups.filter((g) => g.rows.length);
}

export const KIND: Record<Schemas["PlaylistKind"], string> = {
  movies: "Movies",
  tv: "TV",
  music: "Music",
  youtube: "YouTube",
};
export const TIMING: Record<Schemas["StationTiming"], string> = {
  continuous: "Back to back",
  half_hour: "On the hour or half hour",
  hour: "On the hour",
};
export const VIS: Record<Schemas["StationVisibility"], string> = {
  private: "Private",
  household: "Household",
  server: "Server",
};
