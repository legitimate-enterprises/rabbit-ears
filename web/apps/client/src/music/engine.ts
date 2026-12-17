// The music engine. One per active profile; it outlives page renders so music keeps playing
// while the viewer browses. Each song is its own playback session through the same negotiation
// video uses; the order of songs is the client's queue.
import { useSyncExternalStore } from "react";
import type Hls from "hls.js";
import { ApiError, serverUrl, type Api } from "@rabbit-ears/core";
import { Queue, type Song } from "@rabbit-ears/core/queue";
import { untilMs, type OnAir, type Station } from "@rabbit-ears/core/stations";
import { AUTO, type Stream } from "@rabbit-ears/core/quality";
import { browserEnv, browserTarget, HLS_MIME, watchGroups } from "../player/capabilities";
import { deviceSnapshot, hlsLibrarySupported, keepVolume } from "../player/device";
import { report } from "@rabbit-ears/web-ui";
import { Playback, tuneStation } from "../player/playback";

// Shorter than the video player's: a video played here meanwhile ends the song's session.
const ASK_AFTER_MS = 60_000;

export class Music {
  readonly q = new Queue();
  // Never in the document: page renders replace the chrome around it.
  readonly audio = new Audio();
  pb?: Playback;
  /** Why the current song is not playing; cleared by the next one. */
  error = "";
  /** The station tuned in to and what it is doing; the queue waits beneath it, untouched. */
  station?: { s: Station; onAir: OnAir };
  // Bumped by every song start and by stop; work begun under an older value is dropped.
  private gen = 0;
  private hls?: Hls;
  private subs = new Set<() => void>();
  private timer: ReturnType<typeof setInterval>;
  private unwatch?: () => void;
  // When the station's program ends, or its next starts.
  private wait?: ReturnType<typeof setTimeout>;
  // When the song paused, or its stream was attached; cleared on play.
  private pausedAt?: number;
  // Set while playing on waits for its report.
  private checking = false;

  constructor(
    private api: Api,
    readonly profileId: string,
  ) {
    const a = this.audio;
    keepVolume(a);
    a.addEventListener("ended", () => void (this.station ? this.retune() : this.next()));
    a.addEventListener("error", () => a.getAttribute("src") && void this.fail(a.error?.message));
    a.addEventListener("play", () => {
      this.changed();
      const since = this.pausedAt;
      this.pausedAt = undefined;
      if (since !== undefined && Date.now() - since >= ASK_AFTER_MS) void this.resume();
    });
    a.addEventListener("pause", () => {
      this.changed();
      if (a.ended || this.checking) return;
      this.pausedAt = Date.now();
      void this.pb?.position(this.ms(), true).catch(() => {});
    });
    this.timer = setInterval(
      () => !a.paused && void this.pb?.position(this.ms()).catch(() => {}),
      10000,
    );
    window.addEventListener("pagehide", this.gone);
  }

  /** The page going away ends what plays, as leave does; the queue waits for Play. */
  private gone = () => this.leave();

  ms() {
    return this.audio.currentTime * 1000;
  }
  get playing() {
    return !this.audio.paused;
  }
  /** Calls fn on every change of song, queue or play state; returns the unsubscribe. */
  on(fn: () => void) {
    this.subs.add(fn);
    return () => void this.subs.delete(fn);
  }
  changed() {
    this.subs.forEach((f) => f());
  }

  play(songs: Song[], start: number, from: string, fromHref: string, o: Opts = {}) {
    this.q.shuffle = !!o.shuffle;
    this.q.load(songs, start, from, fromHref, o.playlistId);
    return this.start();
  }
  jump(i: number) {
    this.q.jump(i);
    return this.start();
  }
  next() {
    this.q.next();
    return this.start();
  }
  /** Early in a song, the song before; later, the start of this one. */
  prev() {
    if (this.audio.currentTime > 3 || this.q.index === 0) return void (this.audio.currentTime = 0);
    this.q.prev();
    return this.start();
  }
  seek(seconds: number) {
    this.audio.currentTime = seconds;
  }
  toggleMute() {
    this.audio.muted = !this.audio.muted;
  }
  setVolume(v: number) {
    this.audio.volume = v;
    this.audio.muted = false;
  }
  toggleShuffle() {
    this.q.setShuffle(!this.q.shuffle);
    this.changed();
  }
  toggleRepeat() {
    this.q.repeat = !this.q.repeat;
    this.changed();
  }
  /** Removes the song at index i of the queue, after the playing one. */
  remove(i: number) {
    this.q.remove(i);
    this.changed();
  }
  move(from: number, to: number) {
    this.q.move(from, to);
    this.changed();
  }
  /** Empties Up next. */
  clear() {
    this.q.clear();
    this.changed();
  }
  toggle() {
    // After a station stops, the queue's song has no stream until it starts again.
    if (!this.pb && this.q.current) return void this.start();
    if (this.audio.paused) void this.audio.play().catch(() => {});
    else this.audio.pause();
  }
  /** A station cannot pause, so pausing one stops it. */
  pause() {
    if (this.station) this.leave();
    else this.audio.pause();
  }

  /** Tunes in to a music station at its live position; the queue keeps its place. */
  tune(s: Station) {
    this.station = { s, onAir: s.onAir };
    return this.retune();
  }

  /** Stops the station: its session ends and the queue is back, not playing. */
  leave() {
    this.gen++;
    clearTimeout(this.wait);
    void this.pb?.end(this.ms(), true).catch(() => {});
    this.pb = undefined;
    this.detach();
    this.station = undefined;
    this.error = "";
    this.changed();
  }

  /** Stops what plays, a station too, and empties the queue, which hides the mini player. */
  end() {
    this.q.load([], 0, "", "/music");
    this.leave();
  }

  /** Ends the song on and asks the station again: the next song, or when it is back. */
  private async retune() {
    const st = this.station;
    if (!st) return;
    const mine = ++this.gen;
    clearTimeout(this.wait);
    void this.pb?.end(this.ms()).catch(() => {});
    this.pb = undefined;
    this.detach();
    this.error = "";
    let t: Awaited<ReturnType<typeof tuneStation>>;
    try {
      t = await tuneStation(this.api, st.s.id);
    } catch (e) {
      if (mine !== this.gen) return;
      this.error = (e as Error).message;
      return this.changed();
    }
    if (mine !== this.gen) {
      if (t.state === "on_air") void t.session.end().catch(() => {});
      return;
    }
    st.onAir = t.onAir;
    const again = untilMs(t.state === "on_air" ? t.onAir.now?.endsAt : t.resumesAt);
    if (again !== undefined) this.wait = setTimeout(() => void this.retune(), again);
    if (t.state === "on_air") {
      this.pb = t.session;
      if (await this.watch(mine)) await this.attach(t.session.stream);
    }
    this.changed();
  }

  /** Ends the session and silences the engine for good. */
  stop() {
    this.gen++;
    clearTimeout(this.wait);
    clearInterval(this.timer);
    window.removeEventListener("pagehide", this.gone);
    this.unwatch?.();
    void this.pb?.end(this.ms(), true).catch(() => {});
    this.pb = undefined;
    this.detach();
    this.subs.clear();
  }

  private async start() {
    const mine = ++this.gen;
    // Playing from the queue leaves the station.
    clearTimeout(this.wait);
    this.station = undefined;
    // The song that was playing ends where it stopped: a finished one at its end.
    void this.pb?.end(this.ms()).catch(() => {});
    this.pb = undefined;
    this.detach();
    this.error = "";
    const song = this.q.current;
    this.changed();
    if (!song) return;
    const pb = new Playback(this.api, {
      profileId: this.profileId,
      itemId: song.id,
      positionMs: 0,
      playlistId: this.q.playlistId,
      snapshot: () => deviceSnapshot(),
    });
    try {
      await pb.start();
    } catch (e) {
      if (mine !== this.gen) return;
      this.error =
        e instanceof ApiError && e.status === 409
          ? `${song.title} can’t play on this device.`
          : (e as Error).message;
      return this.changed();
    }
    if (mine !== this.gen) return void pb.end().catch(() => {});
    this.pb = pb;
    if (!(await this.watch(mine))) return;
    await this.attach(pb.stream);
    this.changed();
  }

  /** Follows display, audio route and network changes once; false when stale. */
  private async watch(mine: number) {
    if (this.unwatch) return true;
    const env = browserEnv(await hlsLibrarySupported());
    // A stop during the wait would never remove listeners added after it.
    if (mine !== this.gen) return false;
    this.unwatch = watchGroups(
      env,
      () => AUTO,
      (c) => void this.regroup(c),
      browserTarget(),
    );
    return true;
  }

  private async attach(s: Stream) {
    const mine = this.gen;
    this.detach();
    this.pausedAt = Date.now();
    const a = this.audio;
    const at = s.positionMs / 1000;
    const url = serverUrl(location.origin, s.streamUrl);
    if (!url) {
      report("music.stream", new Error("The stream is not on this server."));
      this.error = "No way to play this on this device.";
      return this.changed();
    }
    // Safari keeps its own HLS, as the video player does.
    const native =
      a.canPlayType(HLS_MIME) !== "" &&
      ("WebKitPlaybackTargetAvailabilityEvent" in window || !(await hlsLibrarySupported()));
    if (mine !== this.gen) return;
    if (s.streamKind === "hls" && !native) {
      const { default: Hls } = await import("hls.js");
      if (mine !== this.gen) return;
      const x = new Hls({ startPosition: at });
      this.hls = x;
      x.on(Hls.Events.ERROR, (_e, d) => d.fatal && void this.fail(`hls: ${d.type} ${d.details}`));
      x.loadSource(url);
      x.attachMedia(a);
    } else {
      a.src = url;
      if (at) a.addEventListener("loadedmetadata", () => (a.currentTime = at), { once: true });
    }
    void a.play().catch(() => {});
  }

  private detach() {
    this.hls?.destroy();
    this.hls = undefined;
    if (!this.audio.paused) this.audio.pause();
    this.audio.removeAttribute("src");
  }

  /** A client failure moves to the plan's next entry; none left stops on this song with a message. */
  private async fail(reason = "media error") {
    const pb = this.pb;
    const mine = this.gen;
    if (!pb) return;
    const u = await pb.failed(this.ms(), reason).catch((e: Error) => e);
    if (mine !== this.gen) return;
    if (u && !(u instanceof Error)) return this.attach(u.stream);
    const what = this.station?.s.name ?? this.q.current?.title;
    this.error =
      u?.message ??
      (what ? `${what} can’t play on this device.` : "No way to play this on this device.");
    this.changed();
  }

  /**
   * After a long pause, plays on once a report finds the session open, or a new one has started
   * in its place.
   */
  private async resume() {
    const pb = this.pb;
    const mine = this.gen;
    if (!pb) return;
    this.checking = true;
    this.audio.pause();
    const u = await pb.resume(this.ms()).catch((e: Error) => e);
    this.checking = false;
    if (mine !== this.gen) return;
    if (u instanceof Error) {
      this.error = u.message;
      return this.changed();
    }
    if (u) return this.attach(u.stream);
    void this.audio.play().catch(() => {});
  }

  private async regroup(c: Parameters<Playback["groups"]>[0]) {
    const mine = this.gen;
    const u = await this.pb?.groups(c, this.ms()).catch(() => undefined);
    if (mine === this.gen && u?.action === "restart") await this.attach(u.stream);
    this.changed();
  }
}
interface Opts {
  shuffle?: boolean;
  playlistId?: string;
}

let engine: Music | undefined;
let version = 0;
const watchers = new Set<() => void>();
const bump = () => {
  version++;
  watchers.forEach((f) => f());
};

/** The engine of the profile, made on first use; another profile's is stopped and replaced. */
export function musicFor(api: Api, profileId: string): Music {
  if (engine && engine.profileId === profileId) return engine;
  engine?.stop();
  engine = new Music(api, profileId);
  engine.on(bump);
  bump();
  return engine;
}

/** The running engine, if any. */
export const music = () => engine;

/** Stops the engine and empties the queue, as choosing a profile does. */
export function resetMusic() {
  if (!engine) return;
  engine.stop();
  engine = undefined;
  bump();
}

const subscribe = (f: () => void) => (watchers.add(f), () => void watchers.delete(f));
const readVersion = () => version;

/** The running engine, read again on every change of song, queue or play state. */
export function useMusic(): Music | undefined {
  useSyncExternalStore(subscribe, readVersion);
  return engine;
}
