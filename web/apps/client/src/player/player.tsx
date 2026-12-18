// The video player: one playback session on a <video>, its controls, quality and subtitle menus,
// chapters, seek previews, Up next, and Watch together's sync. A station tuned in to plays here
// too, on its live stream. The controls drive an Output, the local video unless a remote output
// (remote-output.ts) has connected.
import type Hls from "hls.js";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { NEXT_UP, WATCH_TOGETHER } from "@rabbit-ears/core/copy";
import { ok, serverUrl, type Schemas } from "@rabbit-ears/core";
import { epCode, epTitle, setAutoplay, title, type Item } from "@rabbit-ears/core/data";
import { named } from "@rabbit-ears/core/editions";
import { clock, language } from "@rabbit-ears/core/format";
import {
  initialPick,
  levelIndex,
  networkQuality,
  pillText,
  qualityMenu,
  rungTelemetry,
  type Level,
  type Pick,
  type Stream,
} from "@rabbit-ears/core/quality";
import {
  caption,
  MIN_WAIT_MS,
  progress,
  programOverMs,
  untilMs,
  type Station,
} from "@rabbit-ears/core/stations";
import { join, listed, others, Sync, type Together } from "@rabbit-ears/core/together";
import { Dialog, Icon, report, toast } from "@rabbit-ears/web-ui";
import { useHoldCard } from "../components/together-hold";
import { useLiveEvents } from "../live";
import { useSession } from "../session";
import {
  browserEnv,
  browserTarget,
  CONTAINERS,
  display,
  HLS_MIME,
  network,
  watchGroups,
  type Snapshot,
} from "./capabilities";
import { deviceSnapshot, hlsLibrarySupported, keepVolume } from "./device";
import { movedTo } from "./handoff";
import { useLifetime } from "./lifetime";
import { barAt } from "./bar";
import { LONG_PAUSE_MS, Playback, srtToVtt } from "./playback";
import { START_WINDOW_MS, watchStart } from "./start-watch";
import {
  chapterAt,
  chapterIndex,
  chapterName,
  nextChapter,
  previousChapter,
  scrub,
} from "./preview";
import {
  localOutput,
  remoteOutputs,
  type Handover,
  type Output,
  type RemoteOutput,
} from "./remote-output";

type Update = Schemas["PlaybackUpdate"];
type Chapter = Schemas["Chapter"];

/** A station tuned in to: its session has started, on its live stream. retune tunes in again. */
export interface Live {
  station: Station;
  pb: Playback;
  retune(): void;
}

/** Everything the player plays from, read before it opens. */
export interface Prepared {
  pb: Playback;
  live?: Live;
  itemId: string;
  item?: Item;
  /** A YouTube video, which is not a catalog item. */
  clip?: Schemas["YouTubeVideo"];
  /** An episode's show. */
  show?: Item;
  /** The playlist row played. */
  row?: Schemas["PlaylistPlayOrderItem"];
  files: Schemas["MediaFile"][];
  tg?: Together;
  next?: { href: string; title: string; line?: string };
  /** The audio track chosen at the start. */
  audioTrackId?: string;
  /** Absent plays the default edition. */
  editionId?: string;
  /** The playlist and its row, or the collection, it plays in. */
  playlistId?: string;
  index?: number;
  collectionId?: string;
  /** Set once the player owns the session's end. */
  claimed?: boolean;
}

/** The player for a station's session; the tune page started it. */
export const stationPlay = (live: Live): Prepared => ({ pb: live.pb, live, itemId: "", files: [] });

/** The display group as the remote outputs set it, as AirPlay's route does. */
const outputDisplay = (d: Snapshot["display"], video: HTMLVideoElement | null) =>
  remoteOutputs.reduce((d, o) => (o.display && video ? o.display(d, video) : d), d);

/** The capability snapshot a session of this player starts with, its display as the outputs set it. */
export const playerSnapshot = (pb: Playback, video: RefObject<HTMLVideoElement | null>) =>
  deviceSnapshot(pb.choice).then((s): Snapshot => ({
    ...s,
    display: outputDisplay(s.display, video.current),
  }));

/** The player's screen when its session could not start: why, and a way Home. */
export function CannotPlay({ message }: { message: string }) {
  return (
    <div className="player">
      <div className="fail">
        <p className="err" role="alert">
          {message}
        </p>
        <Link className="btn s" to="/">
          Home
        </Link>
      </div>
    </div>
  );
}

/** Why a session could not start, as the player says it; reports it. */
export function cannotPlayMessage(e: unknown) {
  report("player", e);
  return (e as { status?: number }).status === 409
    ? "No way to play this on this device."
    : (e as Error).message;
}

interface Opt {
  key: string;
  lead?: string;
  name: string;
  detail?: string;
  verdict?: string;
  green?: boolean;
  checked: boolean;
  blocked?: boolean;
  rule?: boolean;
  on: () => void;
}

const PREVIEW_WIDTH = 260;
// IDLE_MS + FADE_MS match .player.idle's transitions; without motion the class comes when the fade would have ended.
const IDLE_MS = 2000;
const FADE_MS = 1000;

/** An icon-only player button, named by label. */
function Ib({
  label,
  icon,
  size = 24,
  onClick,
  disabled,
  menu,
  expanded,
  btn,
}: {
  label: string;
  icon: string;
  size?: number;
  onClick: () => void;
  disabled?: boolean;
  menu?: boolean;
  expanded?: boolean;
  btn?: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <button
      type="button"
      className="pb"
      aria-label={label}
      title={label}
      aria-disabled={disabled}
      aria-haspopup={menu ? "menu" : undefined}
      aria-expanded={menu ? !!expanded : undefined}
      ref={btn}
      onClick={onClick}
    >
      <Icon name={icon} size={size} />
    </button>
  );
}

function OptMenu({
  label,
  cls,
  caption,
  opts,
  open,
  menu,
  pick,
}: {
  label: string;
  cls: string;
  caption?: string;
  opts: Opt[];
  open: boolean;
  menu: (el: HTMLDivElement | null) => void;
  pick: (o: Opt) => void;
}) {
  return (
    <div ref={menu} className={`menu ${cls}`} role="menu" aria-label={label} hidden={!open}>
      {caption ? <div className="cap">{caption}</div> : null}
      {opts.map((o) => [
        <button
          key={o.key}
          type="button"
          className="opt"
          role="menuitemradio"
          aria-checked={String(o.checked) as "true" | "false"}
          aria-disabled={o.blocked ? "true" : undefined}
          onClick={() => !o.blocked && pick(o)}
        >
          <span className="chk">{o.checked ? <Icon name="check" size={14} /> : null}</span>
          {o.lead ? <span className="n">{o.lead}</span> : null}
          <span className="grow">
            <b>{o.name}</b>
            {o.detail ? <span className="sub">{o.detail}</span> : null}
          </span>
          {o.verdict ? <span className={`verdict${o.green ? " ok" : ""}`}>{o.verdict}</span> : null}
        </button>,
        o.rule ? <div key={`${o.key}-rule`} className="rule" role="separator" /> : null,
      ])}
    </div>
  );
}

/** Whether two language codes name one language, as eng and en do. */
const sameLanguage = (a: string, b: string) => {
  const base = (c: string) => {
    try {
      return new Intl.Locale(c).language;
    } catch {
      return c.toLowerCase();
    }
  };
  return base(a) === base(b);
};

/**
 * Enables the first audio track of the file in play in lang, where the browser lists them
 * (HTMLMediaElement.audioTracks); elsewhere the file's default plays.
 */
function playAudioIn(video: HTMLVideoElement, lang: string | undefined) {
  const list = (video as { audioTracks?: ArrayLike<{ language: string; enabled: boolean }> })
    .audioTracks;
  if (!lang || !list) return;
  const tracks = Array.from(list);
  const want = tracks.find((t) => sameLanguage(t.language, lang));
  if (want) for (const t of tracks) t.enabled = t === want;
}

interface Ask {
  names: string[];
  title: string;
  done: (v?: "self" | "everyone") => void;
}

/** The player's controller: what the controls call; set once the player has started. */
interface Ctl {
  toggleplay(): void;
  skip(s: number): void;
  toggle(name?: string): void;
  close(): void;
  leave(): void;
  fullscreen(): void;
  pip(): void;
  mute(): void;
  volume(v: number): void;
  chapterBack(): void;
  chapterAhead(): void;
  toChapter(ms: number): void;
  pickQuality(p: Pick): void;
  pickSub(id: string | undefined, off: boolean): void;
  playNow(): void;
  cancelNext(): void;
  autoplay(on: boolean): void;
  remote(o: RemoteOutput): void;
}

/**
 * Plays p. video is the element the player draws; the session's snapshot reads it for the
 * remote outputs' display.
 */
export function Player({
  p,
  video: videoRef,
}: {
  p: Prepared;
  video: RefObject<HTMLVideoElement | null>;
}) {
  const session = useSession();
  const { api, profile } = session;
  const navigate = useNavigate();
  const location = useLocation();
  const { pb, live, item, clip, show, row, files, next } = p;
  const me = profile.id;

  const root = useRef<HTMLDivElement>(null);
  const seekRef = useRef<HTMLDivElement>(null);
  const pvImg = useRef<HTMLImageElement>(null);
  const menuEls = useRef<Record<string, HTMLDivElement | null>>({});
  const triggers = {
    quality: useRef<HTMLButtonElement>(null),
    subs: useRef<HTMLButtonElement>(null),
    chapters: useRef<HTMLButtonElement>(null),
  };
  const ctl = useRef<Ctl | undefined>(undefined);
  const onLive =
    useRef<
      (
        events: { kind: string; change?: string; sessionId?: string; watchTogetherId?: string }[],
      ) => void
    >(undefined);

  const [stream, setStream] = useState<Stream>(pb.stream);
  const [level, setLevel] = useState<Level>();
  const [picked, setPicked] = useState<Pick>(() => initialPick(pb.stream));
  // The server may start a full track, as the profile's subtitle language picks one.
  const [sub, setSub] = useState(() => ({
    id: pb.stream.sidecars.find((s) => !s.forced)?.trackId,
    off: false,
  }));
  const [open, setOpen] = useState<string>();
  const [playing, setPlaying] = useState(false);
  const [vol, setVol] = useState({ volume: 1, muted: false });
  // A Watch together's member waits for Sync, so only a solo video starts the bar where it resumes.
  const [pos, setPos] = useState(() =>
    live || p.tg
      ? { c: 0, d: 0, ms: pb.stream.positionMs }
      : barAt({
          elementMs: 0,
          pendingMs: pb.stream.positionMs,
          durationS: (files.find((f) => f.id === pb.stream.mediaFileId)?.durationMs ?? 0) / 1000,
        }),
  );
  const [msg, setMsg] = useState<string>();
  const [adjusting, setAdjusting] = useState(false);
  const [idle, setIdle] = useState(false);
  const [chip, setChip] = useState<string>();
  const [pnote, setPnote] = useState<ReactNode>();
  const [upnext, setUpnext] = useState<{ n: number; auto: boolean }>();
  const [pv, setPv] = useState<{
    left: number;
    time: string;
    chapter: string;
    ratio?: string;
  }>();
  const [seg, setSeg] = useState<{ left: string; width: string }>();
  const hold = useHoldCard();
  const [ask, setAsk] = useState<Ask>();
  const [onAir, setOnAir] = useState(live?.pb.onAir);
  const [available, setAvailable] = useState<Record<string, boolean>>({});

  /** The file in play, which need not be the item's first: subtitles, chapters and length are its own. */
  const file = files.find((f) => f.id === stream.mediaFileId);
  // A title with fewer than two chapters shows nothing of them.
  const chs: Chapter[] = file?.chapters ?? [];
  const chaptered = chs.length >= 2;

  useLiveEvents((events) => onLive.current?.(events));

  useLifetime(() => {
    p.claimed = true;
    const video = videoRef.current!;
    const goBack = () => (history.length > 1 ? history.back() : void navigate("/"));
    // Starts this route over, which reads everything again.
    const refresh = () =>
      live
        ? live.retune()
        : void navigate(
            { pathname: location.pathname, search: location.search },
            { replace: true },
          );

    let hls: Hls | undefined;
    let stalls = 0;
    let adjusting = false;
    let level: Level | undefined;
    let subId = pb.stream.sidecars.find((s) => !s.forced)?.trackId;
    let subOff = false;
    let ended = false;
    let done = false;
    let open: string | undefined;
    let sync: Sync | undefined;
    let onAir = live?.pb.onAir;
    let leftTimer: ReturnType<typeof setTimeout> | undefined;
    let upTimer: ReturnType<typeof setInterval> | undefined;
    let auto = profile.autoplay !== false;
    // Bumped by every attach and by teardown; work begun under an older value is dropped.
    let gen = 0;
    // Where the stream was attached to start, until the element has moved there.
    let startMs: number | undefined;
    // When the viewer paused, or the stream was attached; cleared on play.
    let pausedAt: number | undefined;
    // Set while a remote output plays: the local session has ended.
    let remote = false;
    // Stops watching the current load for its first frame.
    let stopStart: (() => void) | undefined;
    const off = new AbortController();
    const listen = { signal: off.signal };
    const fileOf = () => files.find((f) => f.id === pb.stream.mediaFileId);
    const chs = fileOf()?.chapters ?? [];
    const chaptered = chs.length >= 2;
    /** The language of the audio track chosen at the start, else the profile's. */
    const audioLanguage = () =>
      (p.audioTrackId
        ? fileOf()?.tracks?.find((t) => t.id === p.audioTrackId)?.language
        : profile.audioLanguage) ?? undefined;

    const show = (s: Stream) => setStream({ ...s });
    const dropTracks = () =>
      video.querySelectorAll("track").forEach((x) => {
        if (x.src.startsWith("blob:")) URL.revokeObjectURL(x.src);
        x.remove();
      });
    const clearSource = () => {
      hls?.destroy();
      hls = undefined;
      video.removeAttribute("src");
      dropTracks();
    };

    async function attach(s: Stream, atMs: number) {
      const mine = ++gen;
      stopStart?.();
      clearSource();
      level = undefined;
      setLevel(undefined);
      // A live stream starts at its live edge, which the player finds.
      const start = s.live ? -1 : atMs / 1000;
      startMs = atMs > 0 && !s.live ? atMs : undefined;
      pausedAt = Date.now();
      const wantHls = s.streamKind === "hls";
      const url = serverUrl(window.location.origin, s.streamUrl);
      if (!url) {
        report("player.stream", new Error("The stream is not on this server."));
        return setMsg("No way to play this on this device.");
      }
      stopStart = watchStart(video, START_WINDOW_MS, () => {
        if (mine === gen) void fail(`Playback did not start within ${START_WINDOW_MS / 1000} s`);
      });
      // hls.js wherever MSE exists: Chrome's own HLS desyncs multi-track fMP4
      // after seeks. Safari keeps its player, which AirPlay needs.
      const native =
        video.canPlayType(HLS_MIME) !== "" &&
        ("WebKitPlaybackTargetAvailabilityEvent" in window || !(await hlsLibrarySupported()));
      if (mine !== gen) return;
      if (wantHls && !native) {
        const { default: Hls } = await import("hls.js");
        if (mine !== gen) return;
        // The server runs one encoder per session and a request for another
        // rung takes it over. So no bandwidth probe on the lowest rung before
        // the real start, and loading waits until the start level is chosen.
        // The forward buffer is the server's goal by length alone: hls.js's
        // size cap would stop a high bitrate short of it and run a low one
        // past it. The browser's own quota still bounds what is held.
        const goal = s.bufferGoalSeconds;
        const x = new Hls({
          startPosition: start,
          autoStartLoad: false,
          testBandwidth: false,
          ...(goal ? { maxBufferLength: goal, maxBufferSize: 0 } : {}),
        });
        hls = x;
        x.on(Hls.Events.ERROR, (_e, d) => d.fatal && void fail(`hls: ${d.type} ${d.details}`));
        // Both modes start on the negotiated rung; a fixed pick also stays there.
        x.on(Hls.Events.MANIFEST_PARSED, (_e, d) => {
          const i = levelIndex(d.levels, s);
          x.startLevel = i;
          if (!s.auto && i >= 0) x.loadLevel = i;
          x.startLoad(start);
        });
        x.on(Hls.Events.LEVEL_SWITCHED, (_e, d) => {
          level = x.levels[d.level];
          setLevel(level);
        });
        x.loadSource(url);
        x.attachMedia(video);
      } else {
        video.src = url;
        if (!s.live)
          video.addEventListener("loadedmetadata", () => (video.currentTime = start), {
            once: true,
          });
        // The file itself plays its default audio unless the browser lets the player choose.
        video.addEventListener("loadedmetadata", () => playAudioIn(video, audioLanguage()), {
          once: true,
        });
      }
      show(s);
      await sidecars(s);
      if (mine !== gen) return;
      // A member waits for Sync, which starts it on the server's clock.
      if (sync && !sync.stopped) sync.follow();
      else void video.play().catch(() => {});
    }

    /** Replaces the subtitle tracks; a sidecar that fails to load is left out. */
    async function sidecars(s: Stream) {
      const mine = gen;
      const tracks: HTMLTrackElement[] = [];
      for (const sc of s.sidecars) {
        let src: string | undefined = serverUrl(window.location.origin, sc.url);
        if (!src) continue;
        if (sc.format === "srt") {
          const text = await fetch(src)
            .then((r) => (r.ok ? r.text() : undefined))
            .catch(() => undefined);
          if (text === undefined) continue;
          src = URL.createObjectURL(new Blob([srtToVtt(text)], { type: "text/vtt" }));
        }
        const tr = document.createElement("track");
        tr.kind = "subtitles";
        tr.src = src;
        tr.srclang = sc.language ?? "";
        tr.label = sc.title || (sc.language ? language(sc.language) : "Subtitles");
        tr.dataset.id = sc.trackId;
        tr.dataset.forced = String(sc.forced);
        tracks.push(tr);
      }
      if (mine !== gen || done) {
        tracks.forEach((tr) => tr.src.startsWith("blob:") && URL.revokeObjectURL(tr.src));
        return;
      }
      dropTracks();
      video.append(...tracks);
      local.textTrack(subId, subOff);
    }

    // Applies a server answer: restart switches stream at its position, continue leaves playback alone.
    async function apply(u: Update) {
      if (u.action === "restart") await attach(u.stream, u.stream.positionMs);
      else {
        show(u.stream);
        await sidecars(u.stream);
      }
    }
    const local = localOutput(video, apply);
    let out: Output = local;

    const setAdj = (v: boolean) => ((adjusting = v), setAdjusting(v));
    const failWith = async <T,>(f: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await f();
      } catch (e) {
        setMsg((e as Error).message);
      }
    };
    const adjust = async (fn: () => Promise<Update | undefined>) => {
      setAdj(true);
      const wasPlaying = !out.state().paused;
      out.pause();
      await failWith(async () => {
        const u = await fn();
        if (u) await out.apply(u);
      });
      setAdj(false);
      if (wasPlaying) out.play();
    };
    // The element reads 0 until the stream has loaded and moved to its start, and a
    // report of that 0 would erase the resume point.
    const here = () => (remote ? out.state().positionMs : (startMs ?? video.currentTime * 1000));
    for (const e of ["timeupdate", "seeked"])
      video.addEventListener(e, () => video.currentTime > 0 && (startMs = undefined));

    async function fail(reason: string) {
      if (adjusting || done || remote) return;
      setAdj(true);
      const u = await pb.failed(here(), reason).catch((e: Error) => e);
      if (u && !(u instanceof Error)) await apply(u);
      // A station with nothing left to fall back to is asked again, which says why not.
      else if (live) refresh();
      else setMsg(u?.message ?? "No way to play this on this device.");
      setAdj(false);
    }

    // After a long pause it plays on once a report finds the session open, or a new one has
    // started in its place.
    async function resume() {
      setAdj(true);
      out.pause();
      const u = await pb.resume(here()).catch((e: Error) => e);
      if (done) return;
      if (u instanceof Error) {
        if (live) refresh();
        else setMsg(u.message);
      } else if (u) await apply(u);
      setAdj(false);
      if (!(u instanceof Error)) out.play();
    }

    // Menus
    const toggle = (name?: string) => {
      const was = open;
      open = open === name ? undefined : name;
      setOpen(open);
      // Focus moves once the menu has drawn.
      queueMicrotask(() =>
        setTimeout(() => {
          if (open)
            menuEls.current[open]?.querySelector<HTMLElement>("[aria-checked=true]")?.focus();
          else if (was) triggers[was as keyof typeof triggers].current?.focus();
        }),
      );
    };
    const closeMenus = () => {
      open = undefined;
      setOpen(undefined);
    };
    const step = (by: number) => {
      const opts = [...(menuEls.current[open!]?.querySelectorAll<HTMLElement>(".opt") ?? [])];
      const i = opts.indexOf(document.activeElement as HTMLElement);
      opts[(i + by + opts.length) % opts.length]?.focus();
    };
    const pickQuality = (pk: Pick) => {
      setPicked(pk);
      const s = pb.stream;
      void adjust(async () =>
        pb.quality((await deviceSnapshot(networkQuality(pk, s.rungs))).network, here()),
      ).then(closeMenus);
    };
    const subOpts = () => {
      const ids: { id: string | undefined; off: boolean }[] = [
        { id: undefined, off: true },
        { id: undefined, off: false },
        ...(fileOf()?.tracks ?? [])
          .filter((t) => t.kind === "subtitle" && !t.forced)
          .map((t) => ({ id: t.id, off: false })),
      ];
      return ids;
    };
    const pickSub = (id: string | undefined, isOff: boolean) => {
      subId = id;
      subOff = isOff;
      setSub({ id, off: isOff });
      if (isOff) out.textTrack(undefined, true);
      // The server replaces the whole selection, so the audio track goes with every pick.
      // A remote output's tracks come with its stream, so it shows the pick once the answer plays.
      void adjust(() => pb.tracks({ audioTrackId: p.audioTrackId, subtitleTrackId: id }, here()))
        .then(() => remote && out.textTrack(subId, subOff))
        .then(closeMenus);
    };
    const nextSub = () => {
      const all = subOpts();
      const at = all.findIndex((o) => (subOff ? o.off : !o.off && o.id === subId));
      const o = all[(at + 1) % all.length];
      if (o) pickSub(o.id, o.off);
    };

    // Controls
    const toChapter = (ms: number | undefined) => ms !== undefined && out.seek(ms);
    const chapterBack = () => toChapter(previousChapter(chs, out.state().positionMs));
    const chapterAhead = () => toChapter(nextChapter(chs, out.state().positionMs));
    const dur = () => {
      const d = out.state().durationMs / 1000;
      return Number.isFinite(d) ? d : (fileOf()?.durationMs ?? 0) / 1000;
    };
    // A station never pauses, but a click or Space starts one the browser would not autoplay.
    const toggleplay = () => (out.state().paused ? out.play() : live || out.pause());
    const skip = (s: number) =>
      out.seek(Math.min(dur(), Math.max(0, out.state().positionMs / 1000 + s)) * 1000);
    const ahead = profile.skipForwardSeconds ?? 10;
    const behind = profile.skipBackSeconds ?? 10;
    const fullscreen = () =>
      document.fullscreenElement
        ? void document.exitFullscreen()
        : void root.current?.requestFullscreen?.();
    const go = (href: string) => void navigate(href);

    // Watch together
    let names = p.tg ? others(p.tg, me) : [];
    let chipFor: string | undefined;
    let noted = -1;
    const paintTogether = (w: Together) => {
      hold.paint(w);
      if (w.status === "ended") {
        setChip(undefined);
        goBack();
        if (w.endedByName && w.endedById !== me) toast(`${w.endedByName} ended ${WATCH_TOGETHER}`);
        return;
      }
      const now = others(w, me);
      const gone = names.filter((n) => !now.includes(n));
      names = now;
      chipFor = now.length ? `In sync with ${listed(now)}` : WATCH_TOGETHER;
      setChip(chipFor);
      // The notes answer changes; an answer that repeats the version leaves them be.
      if (w.version === noted) return;
      noted = w.version;
      const by = w.pausedById !== me ? w.pausedByName : undefined;
      clearTimeout(leftTimer);
      if (gone.length) {
        setPnote(`${listed(gone)} left`);
        leftTimer = setTimeout(() => setPnote(undefined), 4000);
      } else
        setPnote(
          !w.playing && by ? (
            <>
              <Icon name="pause" size={14} />
              {`${by} paused`}
            </>
          ) : undefined,
        );
    };
    /** The chip's Leave: this device leaves and plays on alone. */
    const leave = () => {
      chipFor = undefined;
      setChip(undefined);
      void sync?.leave("self").catch(() => {});
    };
    const askLeave = (names: string[], title: string) =>
      new Promise<"self" | "everyone" | undefined>((done) =>
        setAsk({ names, title, done: (v) => (setAsk(undefined), done(v)) }),
      );
    /** Back and Escape: a member asks first while others watch, and leaves as the player closes. */
    const close = async () => {
      const watching = sync && !sync.stopped ? others(sync.wt, me) : [];
      const pick = watching.length ? await askLeave(watching, sync!.wt.title) : "self";
      if (!pick || done) return;
      if (pick === "everyone") void sync!.leave("everyone").catch(() => {});
      goBack();
    };

    // Video events
    const paint = () => {
      // A station's bar is the program on, by the schedule: its stream has no length.
      const d = live ? (onAir?.now?.durationMs ?? 0) / 1000 : dur();
      if (live) {
        const c = progress(onAir?.now) * d;
        return setPos({ c, d, ms: c * 1000 });
      }
      setPos(
        barAt({
          elementMs: out.state().positionMs,
          pendingMs: remote || p.tg ? undefined : startMs,
          durationS: d,
        }),
      );
    };
    const syncVolume = () => {
      const s = out.state();
      setVol({ volume: s.volume, muted: s.muted });
    };
    const syncPlaying = () => setPlaying(!out.state().paused);
    video.addEventListener("timeupdate", paint);
    video.addEventListener("loadedmetadata", paint);
    video.addEventListener("play", syncPlaying);
    video.addEventListener("pause", () => {
      syncPlaying();
      if (adjusting || done || video.ended || remote) return;
      pausedAt = Date.now();
      void pb.position(here(), true).catch(() => {});
    });
    // Ahead of Watch together's listener, which the check's adjusting silences until it plays on.
    video.addEventListener("play", () => {
      const since = pausedAt;
      pausedAt = undefined;
      if (since === undefined || Date.now() - since < LONG_PAUSE_MS) return;
      if (!adjusting && !done && !remote) void resume();
    });
    keepVolume(video);
    syncVolume();
    video.addEventListener("volumechange", syncVolume);
    video.addEventListener("waiting", () => {
      if (video.paused || video.readyState >= 3) return;
      stalls++;
      telemetry();
    });
    video.addEventListener("error", () => void fail(video.error?.message || "media error"));
    video.addEventListener("click", () => toggleplay());
    // Only the viewer's own play, pause or seek is the other side's business.
    for (const e of ["play", "pause", "seeked"])
      video.addEventListener(e, () => !adjusting && !done && !video.ended && sync?.local());
    // While everyone waits, each change in what the player holds is this device's status.
    for (const e of ["loadeddata", "canplay", "waiting", "seeking", "seeked", "pause", "emptied"])
      video.addEventListener(e, () => !done && sync?.ready());
    const count = () => {
      clearInterval(upTimer);
      let n = 10;
      setUpnext({ n, auto });
      if (auto)
        upTimer = setInterval(() => {
          if (--n <= 0) {
            clearInterval(upTimer);
            go(next!.href);
          } else setUpnext({ n, auto });
        }, 1000);
    };
    video.addEventListener("ended", () => {
      ended = true;
      // The program is over: leaving the route ends the session, and tuning in again starts the next.
      // A live stream's player runs a little ahead of the schedule, so it asks once the program is
      // over by the schedule: sooner, the answer is that program's last seconds again.
      if (live) {
        const wait = pb.stream.live ? programOverMs(onAir) : MIN_WAIT_MS;
        return void setTimeout(() => !done && refresh(), wait);
      }
      if (!next) {
        // Every member's player reaches the end by itself.
        if (sync && !sync.stopped) void sync.leave("self").catch(() => {});
        return goBack();
      }
      // Autoplay counts down to the next item; without it the card waits for Play now.
      count();
    });
    // A rewind or replay after the end cancels the countdown, and the position is the viewer's own.
    for (const e of ["seeking", "play"])
      video.addEventListener(e, () => {
        // A nudge that leaves the element at its end is not a rewind.
        if (video.ended) return;
        ended = false;
        clearInterval(upTimer);
        setUpnext(undefined);
      });

    // Seek bar: a stream without previews shows none. One frame loads at a time and the
    // latest wanted follows, so a sweep across the bar costs a handful of requests.
    const seek = seekRef.current!;
    const seekTo = (ev: PointerEvent) => {
      const r = seek.getBoundingClientRect();
      out.seek(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * dur() * 1000);
    };
    let dragging = false;
    let frameWanted = "";
    let frameShown = "";
    let frameLoading = false;
    const img = pvImg.current!;
    const loadFrame = () => {
      if (frameLoading || frameWanted === frameShown) return;
      frameLoading = true;
      frameShown = frameWanted;
      img.src = frameWanted;
    };
    const frameDone = () => ((frameLoading = false), loadFrame());
    img.addEventListener("load", frameDone);
    img.addEventListener("error", frameDone);
    // A title with chapters and no frames gets a card with no picture.
    const preview = (x: number) => {
      const pf = pb.stream.previews;
      if (!pf && !chaptered) return;
      const d = dur() * 1000;
      const v = scrub(pf, x, seek.getBoundingClientRect(), d, PREVIEW_WIDTH);
      const frame = serverUrl(window.location.origin, v.url);
      if (frame) {
        frameWanted = frame;
        loadFrame();
      }
      if (chaptered && d) {
        const i = chapterIndex(chs, v.ms);
        const from = i < 0 ? 0 : chs[i].startMs;
        const to = chs[i + 1]?.startMs ?? d;
        setSeg({ left: `${(from / d) * 100}%`, width: `${((to - from) / d) * 100}%` });
      }
      setPv({
        left: v.left,
        time: clock(v.ms / 1000),
        chapter: chapterAt(chs, v.ms) ?? "",
        ratio: pf ? `${pf.width} / ${pf.height}` : undefined,
      });
    };
    const hidePreview = () => (setSeg(undefined), setPv(undefined));
    if (!live) {
      seek.addEventListener("pointermove", (ev) => preview(ev.clientX), listen);
      seek.addEventListener("pointerleave", () => dragging || hidePreview(), listen);
      seek.addEventListener(
        "pointerdown",
        (ev) => {
          seekTo(ev);
          dragging = true;
          const move = (e: PointerEvent) => (seekTo(e), preview(e.clientX));
          window.addEventListener("pointermove", move, listen);
          window.addEventListener(
            "pointerup",
            () => {
              dragging = false;
              window.removeEventListener("pointermove", move);
              if (!seek.matches(":hover")) hidePreview();
            },
            { once: true, ...listen },
          );
        },
        listen,
      );
      seek.addEventListener(
        "keydown",
        (e) => {
          const byChapter = e.shiftKey && chaptered;
          if (e.key === "ArrowRight") void (byChapter ? chapterAhead() : skip(ahead));
          else if (e.key === "ArrowLeft") void (byChapter ? chapterBack() : skip(-behind));
        },
        listen,
      );
    }

    // Auto-hide, keyboard.
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const wake = () => {
      setIdle(false);
      clearTimeout(idleTimer);
      const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
      idleTimer = setTimeout(
        () => !open && !out.state().paused && setIdle(true),
        IDLE_MS + (still ? FADE_MS : 0),
      );
    };
    root.current!.addEventListener("pointermove", wake, listen);
    // A pause that comes from elsewhere, as from the other viewer, shows its note; its play fades it again.
    for (const e of ["pause", "play"]) video.addEventListener(e, wake);
    const keys = (e: KeyboardEvent) => {
      wake();
      // A dialog over the player, as Leaving the player, has the keys; its Escape may already have closed it.
      if (document.querySelector(".scrim") || (e.target as HTMLElement).closest?.(".scrim")) return;
      if ((e.target as HTMLElement).closest?.("[role=slider], input, select")) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (live && (k === "ArrowLeft" || k === "ArrowRight")) return;
      if (open && (k === "ArrowDown" || k === "ArrowUp")) step(k === "ArrowDown" ? 1 : -1);
      else if (k === " " && !(e.target as HTMLElement).closest?.("button")) toggleplay();
      else if (k === "ArrowLeft" && e.shiftKey && chaptered) chapterBack();
      else if (k === "ArrowRight" && e.shiftKey && chaptered) chapterAhead();
      else if (k === "ArrowLeft") skip(e.shiftKey ? -30 : -behind);
      else if (k === "ArrowRight") skip(e.shiftKey ? 30 : ahead);
      else if (k === "ArrowUp") out.setVolume(Math.min(1, out.state().volume + 0.1));
      else if (k === "ArrowDown") out.setVolume(Math.max(0, out.state().volume - 0.1));
      else if (k === "m") out.setMuted(!out.state().muted);
      else if (k === "f") fullscreen();
      else if (k === "c" && !live) nextSub();
      else if (k === "Escape") {
        if (open) toggle();
        else void close();
      } else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", keys, listen);

    // Reporting. Telemetry carries the position because a restart answer
    // resumes at the session's position; while paused it would rewrite the
    // profile's watch state over progress made on another device.
    function telemetry() {
      if (adjusting || done || remote || video.paused) return;
      void pb
        .throughput({
          positionMs: Math.round(here()),
          measuredBitrate: Math.max(0, Math.round(hls?.bandwidthEstimate ?? 0)),
          bufferMs: Math.round(
            Math.max(
              0,
              (video.buffered.length ? video.buffered.end(video.buffered.length - 1) : 0) -
                video.currentTime,
            ) * 1000,
          ),
          stallCount: stalls,
          ...rungTelemetry(pb.stream, hls?.levels, hls?.currentLevel ?? -1),
        })
        .then((u) => (u.action === "restart" && !done ? adjust(async () => u) : undefined))
        .catch(() => {});
    }
    if (p.tg) {
      const transcoding = () =>
        ["video_transcode", "audio_transcode"].includes(pb.stream.entry.verdict);
      sync = new Sync(
        api,
        p.tg,
        {
          paused: () => out.state().paused,
          ms: () => (remote ? out.state().positionMs : here()),
          // A start the other side asked for has no gesture here; muted, the browser lets it play.
          // A pause that cuts the start short, as the resume check's, is no refusal.
          play: () =>
            remote
              ? out.play()
              : void video
                  .play()
                  .catch((e: Error) =>
                    e.name === "NotAllowedError" ? ((video.muted = true), video.play()) : undefined,
                  )
                  .catch(() => {}),
          pause: () => out.pause(),
          seek: (ms) => out.syncSeek(ms),
          transcoding,
          jumped: (ms, driftMs) => void pb.syncJumped(ms, driftMs).catch(() => {}),
          // HAVE_FUTURE_DATA, settled, can start at once; a transcode with no frame yet, or a restart, is still being prepared.
          loaded: () =>
            remote || (video.readyState >= 3 && !video.seeking)
              ? "ready"
              : adjusting || (video.readyState < 2 && transcoding())
                ? "starting"
                : "buffering",
        },
        paintTogether,
      );
      paintTogether(p.tg);
      void sync.start();
    }
    onLive.current = (events) => {
      for (const e of events) {
        if (done || live || remote || e.sessionId !== pb.stream.sessionId) continue;
        // Another device took this session with Move here: the player closes and says where it went.
        if (e.kind === "playback" && e.change === "moved") {
          void movedTo(api, e.sessionId).then((to) => to && toast(`Moved to ${to}`));
          goBack();
        }
        // Another device asked this one to watch together: it joins, plays for both and starts over in sync.
        if (e.kind === "watch_together" && e.change === "opened" && e.watchTogetherId) {
          const watchTogetherId = e.watchTogetherId;
          void join(api, watchTogetherId)
            .then(() =>
              ok(
                api.PUT("/watch-together/{watchTogetherId}/state", {
                  params: { path: { watchTogetherId }, query: { waits: true } },
                  body: { playing: true, positionMs: Math.round(here()) },
                }),
              ),
            )
            .then(refresh, () => {});
        }
      }
    };
    const timers = [
      setInterval(
        () => !video.paused && !adjusting && !remote && void pb.position(here()).catch(() => {}),
        5000,
      ),
      setInterval(telemetry, 10000),
    ];
    let unwatch = () => {};
    void hlsLibrarySupported().then((lib) => {
      if (done) return;
      unwatch = watchGroups(
        browserEnv(lib),
        () => pb.choice,
        (c) =>
          !remote &&
          void adjust(() =>
            pb.groups(c.display ? { ...c, display: outputDisplay(c.display, video) } : c, here()),
          ),
        browserTarget(),
      );
    });

    // Remote outputs: each shows its button while available, and takes over once connected.
    const handover = (): Handover => {
      const s = pb.stream;
      return {
        api,
        start: live
          ? {
              kind: "station",
              stationId: live.station.id,
              live: s.live,
              audioTrackId: p.audioTrackId,
              subtitleTrackId: subId,
            }
          : {
              kind: "item",
              profileId: me,
              itemId: p.itemId,
              editionId: p.editionId,
              positionMs: Math.round(out.state().positionMs),
              audioTrackId: p.audioTrackId,
              subtitleTrackId: subId,
              playlistId: p.playlistId,
              index: p.index,
              collectionId: p.collectionId,
            },
        title: titleText,
        subtitle: sublineText(onAir),
        fileType: CONTAINERS[fileOf()?.container ?? ""],
        sessionId: remote ? undefined : s.sessionId,
        display: display(browserEnv(false)),
        network: network(browserEnv(false), pb.choice),
        endLocal: async () => {
          remote = true;
          const at = here();
          video.pause();
          clearSource();
          await pb.end(at).catch(() => {});
        },
      };
    };
    const attached = remoteOutputs.map((o) =>
      o.attach(video, handover, {
        available: (yes) => setAvailable((a) => ({ ...a, [o.label]: yes })),
        connected: (o2) => {
          out = o2;
          paint();
          syncVolume();
          syncPlaying();
        },
        changed: () => (paint(), syncVolume(), syncPlaying()),
        // The session calls a pick makes go to the session in play, the cast one while casting.
        stream: (s) => ((pb.stream = s), show(s)),
        ended: (at) => {
          out = local;
          remote = false;
          if (at === undefined) return goBack();
          if (live) return live.retune();
          void navigate(`/play/${p.itemId}?pos=${Math.round(at)}`, { replace: true });
        },
        reload: (s, at) => ((pb.stream = s), void attach(s, at)),
      }),
    );

    // A station's stream plays on from program to ident to program: when what is on ends, by the
    // schedule, the station says what is on then.
    let followTimer: ReturnType<typeof setTimeout> | undefined;
    const follow = () => {
      if (!live || done) return;
      followTimer = setTimeout(
        async () => {
          const s = await ok(
            api.GET("/stations/{stationId}", {
              params: { path: { stationId: live.station.id } },
            }),
          ).catch(() => undefined);
          if (done) return;
          if (s) {
            onAir = s.onAir;
            setOnAir(s.onAir);
            paint();
          }
          follow();
        },
        untilMs(onAir?.now?.endsAt ?? onAir?.next?.startsAt) ?? 60_000,
      );
    };
    if (live) paint();
    follow();

    ctl.current = {
      toggleplay,
      skip,
      toggle,
      close: () => void close(),
      leave,
      fullscreen,
      pip: () =>
        void (document.pictureInPictureElement
          ? document.exitPictureInPicture()
          : video.requestPictureInPicture?.()),
      mute: () => out.setMuted(!out.state().muted),
      volume: (v) => (out.setVolume(v), out.setMuted(false)),
      chapterBack,
      chapterAhead,
      toChapter: (ms) => toChapter(ms),
      pickQuality: (pk) => {
        toggle();
        pickQuality(pk);
      },
      pickSub: (id, isOff) => {
        toggle();
        pickSub(id, isOff);
      },
      playNow: () => (clearInterval(upTimer), go(next!.href)),
      cancelNext: () => (clearInterval(upTimer), goBack()),
      autoplay: (on) => {
        auto = on;
        count();
        void setAutoplay(session, on).catch(() => {});
      },
      remote: (o) => attached[remoteOutputs.indexOf(o)]?.pick(),
    };

    const teardown = () => {
      if (done) return;
      done = true;
      gen++;
      off.abort();
      stopStart?.();
      onLive.current = undefined;
      ctl.current = undefined;
      clearTimeout(followTimer);
      timers.forEach(clearInterval);
      clearInterval(upTimer);
      clearTimeout(idleTimer);
      clearTimeout(leftTimer);
      attached.forEach((a) => a.dispose());
      // A close the player did not handle, as the browser's Back, leaves on this device.
      if (sync && !sync.stopped) void sync.leave("self").catch(() => {});
      unwatch();
      if (document.fullscreenElement) void document.exitFullscreen();
      const at = ended ? dur() * 1000 : here();
      if (remote) return;
      video.pause();
      clearSource();
      // keepalive lets the request outlive the page.
      void pb.end(at, true).catch(() => {});
    };
    window.addEventListener("pagehide", teardown, listen);
    document.addEventListener(
      "visibilitychange",
      () =>
        document.visibilityState === "hidden" &&
        !adjusting &&
        !remote &&
        !video.paused &&
        void pb.position(here(), false, true).catch(() => {}),
      listen,
    );

    void attach(pb.stream, pb.stream.positionMs).then(wake);
    return teardown;
  });

  const titleText = live
    ? live.station.name
    : clip
      ? clip.title
      : show
        ? title(show)
        : named(title(item!), row?.editionName);
  function sublineText(a: typeof onAir) {
    return live
      ? caption({ kind: live.station.kind, onAir: a! })[0]
      : clip
        ? clip.channelTitle
        : item?.kind === "episode"
          ? named([epCode(item), epTitle(item)].filter(Boolean).join(" - "), row?.editionName)
          : "";
  }

  const pill = pillText(stream, level);
  const qm = qualityMenu(stream, picked, level);
  const subs: Opt[] = [
    { key: "off", name: "Off", checked: sub.off, on: () => ctl.current?.pickSub(undefined, true) },
    {
      key: "forced",
      name: "Forced only",
      detail: "Shows the forced track when another language is spoken",
      checked: !sub.off && sub.id === undefined,
      on: () => ctl.current?.pickSub(undefined, false),
    },
    ...(file?.tracks ?? [])
      .filter((t) => t.kind === "subtitle" && !t.forced)
      .map((tr) => ({
        key: tr.id,
        name: [
          tr.title || (tr.language ? language(tr.language) : "Subtitles"),
          tr.subtitleIsText === false ? "(image)" : "",
        ]
          .filter(Boolean)
          .join(" "),
        checked: !sub.off && sub.id === tr.id,
        on: () => ctl.current?.pickSub(tr.id, false),
      })),
  ];
  const rungs: Opt[] = qm.entries.map((e, i) => ({
    ...e,
    key: String(i),
    on: () => ctl.current?.pickQuality(e.pick),
  }));
  const ci = chapterIndex(chs, pos.ms);
  const chapterOpts: Opt[] = chs.map((ch, i) => ({
    key: String(i),
    lead: String(i + 1),
    name: chapterName(chs, i),
    verdict: clock(ch.startMs / 1000),
    checked: i === ci,
    on: () => ctl.current?.toChapter(ch.startMs),
  }));
  const pick = (o: Opt) => o.on();
  const menuRef = (name: string) => (el: HTMLDivElement | null) => {
    menuEls.current[name] = el;
  };
  const { c: at, d } = pos;
  const pct = d ? `${(at / d) * 100}%` : "0";
  const behind = profile.skipBackSeconds ?? 10;
  const ahead = profile.skipForwardSeconds ?? 10;
  const pvCard = (
    <div className="pv" hidden={!pv} style={pv ? { left: `${pv.left}px` } : undefined}>
      <img
        ref={pvImg}
        alt=""
        hidden={!pv?.ratio}
        style={pv?.ratio ? { aspectRatio: pv.ratio } : undefined}
      />
      <div className="pvcap">
        <span>{pv?.time}</span>
        <span className="sub">{pv?.chapter}</span>
      </div>
    </div>
  );
  const seekBar = live ? (
    <div
      ref={seekRef}
      className="seek live"
      role="progressbar"
      aria-label="Program progress"
      aria-valuemin={0}
      aria-valuemax={Math.round(d)}
      aria-valuenow={Math.round(at)}
      aria-valuetext={`${clock(at)} of ${clock(d)}`}
    >
      <div className="fill" style={{ width: pct }} />
      {pvCard}
    </div>
  ) : (
    <div
      ref={seekRef}
      className="seek"
      role="slider"
      tabIndex={0}
      aria-label="Seek"
      aria-valuemin={0}
      aria-valuemax={Math.round(d)}
      aria-valuenow={Math.round(at)}
      aria-valuetext={`${clock(at)} of ${clock(d)}`}
    >
      <div className="seg" hidden={!seg} style={seg} />
      <div className="fill" style={{ width: pct }} />
      {chaptered
        ? chs
            .filter((ch) => ch.startMs > 0)
            .map((ch) => (
              <div
                key={ch.startMs}
                className="gap"
                style={{ left: d ? `${ch.startMs / 10 / d}%` : "0" }}
              />
            ))
        : null}
      <div className="thumb" style={{ left: pct }} />
      {pvCard}
    </div>
  );
  return (
    <div ref={root} className={`player${idle ? " idle" : ""}`}>
      <video ref={videoRef} playsInline preload="auto" />
      <div className="overlay">
        <div className="ph">
          <Ib label="Back" icon="back" onClick={() => ctl.current?.close()} />
          <span>
            <b className="t">{titleText}</b>
            <span className="sub">{sublineText(onAir)}</span>
          </span>
          <span className="grow" />
          <span className="pill sync small" hidden={!chip}>
            {chip ? (
              <>
                <Icon name="users" size={16} />
                {chip}
                <button type="button" className="leave" onClick={() => ctl.current?.leave()}>
                  Leave
                </button>
              </>
            ) : null}
          </span>
          <Ib label="Picture in picture" icon="pip" size={20} onClick={() => ctl.current?.pip()} />
        </div>
        {live ? (
          <div className="center" />
        ) : (
          <div className="center">
            <Ib
              label={`Back ${behind} seconds`}
              icon="back10"
              size={40}
              onClick={() => ctl.current?.skip(-behind)}
            />
            <button
              type="button"
              className="pb big"
              aria-label={playing ? "Pause" : "Play"}
              onClick={() => ctl.current?.toggleplay()}
            >
              <Icon name={playing ? "pause" : "play"} size={32} />
            </button>
            <Ib
              label={`Forward ${ahead} seconds`}
              icon="fwd10"
              size={40}
              onClick={() => ctl.current?.skip(ahead)}
            />
          </div>
        )}
        <div className="pnote" role="status" hidden={!pnote}>
          {pnote}
        </div>
        <div className="pf">
          {chaptered ? (
            <div className="chs">
              <Ib
                label="Previous chapter"
                icon="back"
                size={16}
                disabled={previousChapter(chs, pos.ms) === undefined}
                onClick={() => ctl.current?.chapterBack()}
              />
              <button
                type="button"
                className="chn"
                ref={triggers.chapters}
                aria-haspopup="menu"
                aria-expanded={open === "chapters"}
                aria-label={ci < 0 ? "Chapters" : `Chapters: ${ci + 1} ${chapterName(chs, ci)}`}
                onClick={() => ctl.current?.toggle("chapters")}
              >
                {ci < 0 ? (
                  "Chapters"
                ) : (
                  <>
                    <span className="n">{ci + 1}</span>
                    {chapterName(chs, ci)}
                  </>
                )}
                <Icon name="chev" size={14} />
              </button>
              <Ib
                label="Next chapter"
                icon="ahead"
                size={16}
                disabled={nextChapter(chs, pos.ms) === undefined}
                onClick={() => ctl.current?.chapterAhead()}
              />
              <OptMenu
                label="Chapters"
                cls="chapters"
                opts={chapterOpts}
                open={open === "chapters"}
                menu={menuRef("chapters")}
                pick={(o) => (ctl.current?.toggle(), pick(o))}
              />
            </div>
          ) : null}
          <div className="r1">
            <span className="tm">{clock(at)}</span>
            {seekBar}
            <span className="tm">{`-${clock(d - at)}`}</span>
          </div>
          <div className="r2">
            <Ib
              label={vol.muted ? "Unmute" : "Mute"}
              icon="vol"
              size={20}
              onClick={() => ctl.current?.mute()}
            />
            <input
              className="volume"
              type="range"
              min="0"
              max="1"
              step="0.05"
              aria-label="Volume"
              value={vol.muted ? 0 : vol.volume}
              onChange={(e) => ctl.current?.volume(Number(e.target.value))}
            />
            <button
              type="button"
              className="qb pill"
              ref={triggers.quality}
              aria-haspopup="menu"
              aria-expanded={open === "quality"}
              aria-label={pill.aria}
              onClick={() => ctl.current?.toggle("quality")}
            >
              <span className="tag">{pill.res}</span>
              {pill.hdr ? <span className="tag">{pill.hdr}</span> : null}
              <b className={pill.ok ? "ok" : "warn"}>{pill.label}</b>
              <span className="sub">{pill.bitrate}</span>
              <Icon name="chev" size={14} />
            </button>
            <span className="grow" />
            <span className="adjusting" role="status" hidden={!adjusting}>
              Adjusting…
            </span>
            {remoteOutputs.map((o) =>
              available[o.label] ? (
                <Ib
                  key={o.label}
                  label={o.label}
                  icon={o.icon}
                  size={20}
                  onClick={() => ctl.current?.remote(o)}
                />
              ) : null,
            )}
            {live ? null : (
              <Ib
                label="Subtitles"
                icon="cc"
                size={20}
                menu
                expanded={open === "subs"}
                btn={triggers.subs}
                onClick={() => ctl.current?.toggle("subs")}
              />
            )}
            {next ? (
              <Ib label="Next" icon="next" size={20} onClick={() => void navigate(next.href)} />
            ) : null}
            <Ib
              label="Full screen"
              icon="full"
              size={20}
              onClick={() => ctl.current?.fullscreen()}
            />
            <OptMenu
              label="Playback quality"
              cls="quality"
              caption={qm.caption}
              opts={rungs}
              open={open === "quality"}
              menu={menuRef("quality")}
              pick={pick}
            />
            <OptMenu
              label="Subtitles"
              cls="subs"
              opts={subs}
              open={open === "subs"}
              menu={menuRef("subs")}
              pick={pick}
            />
          </div>
          <p className="err pmsg" role="alert" hidden={!msg}>
            {msg}
          </p>
        </div>
      </div>
      <div className="upnext" hidden={!upnext}>
        {upnext && next ? (
          <>
            <span>{`${NEXT_UP}: ${next.title}` + (upnext.auto ? ` in ${upnext.n}s` : "")}</span>
            {next.line ? <span className="sub">{next.line}</span> : null}
            <button type="button" className="btn p" onClick={() => ctl.current?.playNow()}>
              Play now
            </button>
            <button type="button" className="btn s" onClick={() => ctl.current?.cancelNext()}>
              Cancel
            </button>
            <label className="auto">
              <input
                type="checkbox"
                checked={upnext.auto}
                onChange={(e) => ctl.current?.autoplay(e.target.checked)}
              />
              Autoplay
            </label>
          </>
        ) : null}
      </div>
      {hold.el}
      {ask ? (
        <Dialog title="Leaving the player" onClose={() => ask.done(undefined)}>
          <p>{`${listed(ask.names)} ${ask.names.length > 1 ? "are" : "is"} still watching ${ask.title}.`}</p>
          <div className="choices">
            <button type="button" className="btn wide p" onClick={() => ask.done(undefined)}>
              Keep watching
            </button>
            <button type="button" className="btn wide s" onClick={() => ask.done("self")}>
              {`Leave ${WATCH_TOGETHER}`}
            </button>
            <button
              type="button"
              className="btn wide s danger"
              onClick={() => ask.done("everyone")}
            >
              End for all
            </button>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}
