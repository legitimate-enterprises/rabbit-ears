// Watch together: any number of devices play a title in sync. The server
// holds the shared state and answers each change at once to a held poll;
// every play, pause and seek takes effect on every member at one instant on
// the server's clock.
import { ApiError, ok, type Api, type Schemas } from "./api";

export type Together = Schemas["WatchTogether"];
export type Member = Together["members"][number];
export type HoldRow = NonNullable<Together["hold"]>["devices"][number];
export type Readiness = Schemas["WatchTogetherReadinessInput"]["status"];

/** Each hold status's details, as every client words them. */
export const HOLD_DETAILS: Record<HoldRow["status"], string> = {
  opening: "opening the player",
  starting: "starting the stream",
  buffering: "buffering",
  ready: "ready",
  not_responding: "not responding",
};

/** A playing client more than this far from the shared position seeks to it. */
const DRIFT_MS = 500;
/** DRIFT_MS on a transcode, where each seek can cost the encoder a restart and the player a stall. */
const TRANSCODE_DRIFT_MS = 3000;
/** A viewer's own seek is one at least this far; nearer is the player catching up. */
const SEEK_MS = 2000;
/** After a correcting seek, the player is left this long to buffer before the next. */
const SETTLE_MS = 3000;
/** Clock samples taken before following. */
const SAMPLES = 3;
/** A held poll answered unchanged after at least this long ran out its hold. */
const HELD_MS = 1000;

/** Whether m is this device: the profile's other device is not. */
export const mine = (m: Member, me: string) => m.accountId === me && m.thisDevice !== false;
const isMember = (wt: Together, me: string) => wt.members.some((m) => mine(m, me));
/** A member as others see it named: You here, the profile's own other device by that device's name. */
export const named = (m: Member, me: string) =>
  mine(m, me) ? "You" : m.accountId === me ? m.deviceName : m.name;
/**
 * Who is in it, earliest first, each person once whichever devices they are on; the profile's own
 * other devices stay apart, as named names them. Every banner, lobby and player line lists these.
 */
export const people = (wt: Together, me: string) => {
  const key = (m: Member) => (m.accountId === me && !mine(m, me) ? m.deviceName : m.accountId);
  return wt.members.filter((m, i, all) => all.findIndex((o) => key(o) === key(m)) === i);
};
/** The other members' names, earliest first. */
export const others = (wt: Together, me: string) =>
  people(wt, me)
    .filter((m) => !mine(m, me))
    .map((m) => named(m, me));
/** "Helga", "Helga and Jason", "Helga, Jason and Wren". */
export const listed = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");

/** The open Watch together on itemId that this device is in. */
export async function findTogether(api: Api, itemId: string, me: string) {
  const p = await ok(api.GET("/watch-together", { params: { query: { itemId } } }));
  return p.items.find((w) => w.status !== "ended" && isMember(w, me));
}

/** Takes this device out (self), or ends it for every member. keepalive lets the request outlive the page. */
export const quit = (
  api: Api,
  watchTogetherId: string,
  scope: "self" | "everyone",
  keepalive = false,
) =>
  ok(
    api.DELETE("/watch-together/{watchTogetherId}", {
      params: { path: { watchTogetherId }, query: { scope } },
      keepalive,
    }),
  );

/**
 * One poll; with after, held by the server until the version passes it. rttMs tells it how soon
 * this client can act on a change. Every request says this device waits for everyone.
 */
const get = (api: Api, watchTogetherId: string, after?: number, rttMs?: number) =>
  ok(
    api.GET("/watch-together/{watchTogetherId}", {
      params: {
        path: { watchTogetherId },
        query: {
          ...(after === undefined ? {} : { afterVersion: after }),
          ...(rttMs === undefined ? {} : { rttMs }),
          waits: true,
        },
      },
    }),
  );

/** Joins on this device, which waits for everyone. */
export const join = (api: Api, watchTogetherId: string) =>
  ok(
    api.POST("/watch-together/{watchTogetherId}/join", {
      params: { path: { watchTogetherId }, query: { waits: true } },
    }),
  );

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The player as Sync sees it; positions in milliseconds. */
export interface Port {
  paused(): boolean;
  ms(): number;
  play(): void;
  pause(): void;
  seek(ms: number): void;
  /** Whether the stream in play is a transcode; absent, it is not. */
  transcoding?(): boolean;
  /** Told of each seek to the shared position, with how far off the player was, positive ahead. */
  jumped?(ms: number, driftMs: number): void;
  /** What the player holds at its position: starting while the stream is still being prepared, ready once it can play at once; absent, ready. */
  loaded?(): "starting" | "buffering" | "ready";
}

/** Keeps a player and the shared state of one Watch together in step. */
export class Sync {
  /** The server's clock less this one's, from the quickest round trip. */
  offset = 0;
  private rtt = Infinity;
  /** The latest round trip of a request that was not held, reported so the server leads no further ahead than needed. */
  private trip?: number;
  private busy = false;
  /** Set once it ended or this device left; nothing more is sent or followed. */
  stopped = false;
  private due?: ReturnType<typeof setTimeout>;
  private timer?: ReturnType<typeof setInterval>;
  private settled = 0;
  /** The hold and status last told to the server. */
  private told = "";
  /** Set while this player waits to play from the shared position once it can. */
  private catching = false;

  constructor(
    private api: Api,
    public wt: Together,
    private port: Port,
    private changed: (wt: Together) => void,
  ) {}

  serverNow(now = Date.now()) {
    return now + this.offset;
  }
  /** The shared position at a server instant: as of the last change, run on while playing. */
  expected(at = this.serverNow()) {
    const w = this.wt;
    return w.effectivePositionMs + (w.playing ? Math.max(0, at - w.effectiveAtMs) : 0);
  }

  async start() {
    for (let i = 0; i < SAMPLES && !this.stopped; i++) await this.sample();
    if (this.stopped) return;
    this.timer = setInterval(() => this.correct(), 1000);
    while (!this.stopped) {
      const v = this.wt.version;
      const t0 = Date.now();
      const answered = await this.poll();
      // A hold that ran out is asked again at once: a change in the gap would be heard late. A failure, or an answer that came back unchanged and quick, waits.
      if (!this.stopped && this.wt.version === v && !(answered && Date.now() - t0 >= HELD_MS))
        await sleep(1000);
    }
  }
  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    clearTimeout(this.due);
  }

  /** One quick answer, its serverTimeMs taken as of the round trip's midpoint. */
  async sample() {
    await this.request(() => get(this.api, this.wt.id, undefined, this.trip));
  }

  /** One held poll for the next change; whether the server answered. */
  async poll() {
    return this.request(() => get(this.api, this.wt.id, this.wt.version, this.trip), false);
  }

  private async request(f: () => Promise<Together>, timed = true) {
    if (this.stopped) return false;
    const t0 = Date.now();
    let wt: Together;
    try {
      wt = await f();
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) this.take({ ...this.wt, status: "ended" });
      return false;
    }
    if (timed) this.clock(wt, t0, Date.now());
    if (!this.busy) this.take(wt);
    return true;
  }

  private clock(wt: Together, t0: number, t1: number) {
    this.trip = t1 - t0;
    if (t1 - t0 >= this.rtt) return;
    this.rtt = t1 - t0;
    this.offset = wt.serverTimeMs - (t0 + t1) / 2;
  }

  private take(wt: Together) {
    if (this.stopped || wt.version < this.wt.version) return;
    this.wt = wt;
    if (wt.status === "ended") this.stop();
    else this.follow();
    this.changed(wt);
  }

  /** Applies the shared state at its instant, or now if that has passed. */
  follow() {
    clearTimeout(this.due);
    this.due = undefined;
    const wait = this.wt.effectiveAtMs - this.serverNow();
    if (wait > 0) this.due = setTimeout(() => ((this.due = undefined), this.apply()), wait);
    else this.apply();
  }

  private apply() {
    if (this.wt.playing && this.port.paused()) {
      // Catching up on one that plays with no hold: only this player waits, at the shared position, until it can play at once.
      // It seeks there once, not after the moving position, so it can finish loading; the seek on play is within what it loaded.
      if (!this.wt.hold && (this.port.loaded?.() ?? "ready") !== "ready") {
        if (!this.catching) this.correct(true);
        this.catching = true;
        return;
      }
      this.port.play();
    } else if (!this.wt.playing && !this.port.paused()) this.port.pause();
    this.catching = false;
    this.correct(true);
    this.ready();
  }

  /** How far a player may be from the shared position before it seeks to it; a hold wants its frame. */
  private allowance() {
    return this.port.transcoding?.() && !this.wt.hold ? TRANSCODE_DRIFT_MS : DRIFT_MS;
  }

  /** Call when the player's loading changes: tells the server this device's status in the hold in progress, once per change. */
  ready() {
    const hold = this.wt.hold;
    if (this.stopped || this.due) return;
    if (this.catching && !hold) {
      if ((this.port.loaded?.() ?? "ready") === "ready") this.apply();
      return;
    }
    if (!hold) return;
    const loaded = this.port.loaded?.() ?? "ready";
    const there = this.port.paused() && Math.abs(this.port.ms() - hold.positionMs) <= DRIFT_MS;
    const status: Readiness = loaded === "starting" || there ? loaded : "buffering";
    const told = `${hold.id}:${status}`;
    if (told === this.told) return;
    this.told = told;
    void ok(
      this.api.PUT("/watch-together/{watchTogetherId}/readiness", {
        params: { path: { watchTogetherId: this.wt.id } },
        body: { holdId: hold.id, status },
      }),
    ).then(
      (wt) => !this.busy && this.take(wt),
      // Told again on the next change.
      () => this.told === told && (this.told = ""),
    );
  }

  private correct(now = false) {
    if (this.stopped || this.due || this.busy) return;
    if (!now && (this.catching || !this.wt.playing || Date.now() < this.settled)) return;
    const to = this.expected();
    const off = this.port.ms() - to;
    if (Math.abs(off) <= this.allowance()) return;
    this.port.seek(to);
    this.port.jumped?.(to, off);
    this.settled = Date.now() + SETTLE_MS;
  }

  /** Call when the viewer played, paused or seeked; a change that only follows the shared state sends nothing. */
  local() {
    // Paused while catching up is this player's own wait, not the viewer's pause.
    if (this.stopped || this.busy || this.due || (this.catching && this.port.paused())) return;
    const hold = this.wt.hold;
    if (hold) {
      const ms = this.port.ms();
      const seek = Math.abs(ms - hold.positionMs) > SEEK_MS;
      if (this.port.paused() && !seek) return;
      // While everyone waits, play and pause cancel the start, leaving all paused; a seek waits again there.
      this.port.pause();
      void this.send(seek, ms);
      return;
    }
    const playing = !this.port.paused();
    // A lag the drift allowance lets stand is no seek of the viewer's.
    const seek = Math.max(SEEK_MS, this.allowance());
    if (playing === this.wt.playing && Math.abs(this.port.ms() - this.expected()) <= seek) return;
    const ms = this.port.ms();
    // A play waits for the instant every member starts at.
    if (playing && !this.wt.playing) this.port.pause();
    void this.send(playing, ms);
  }

  private async send(playing: boolean, positionMs: number) {
    this.busy = true;
    try {
      const t0 = Date.now();
      const wt = await ok(
        this.api.PUT("/watch-together/{watchTogetherId}/state", {
          params: {
            path: { watchTogetherId: this.wt.id },
            query: { ...(this.trip === undefined ? {} : { rttMs: this.trip }), waits: true },
          },
          body: { playing, positionMs: Math.round(positionMs) },
        }),
      );
      this.clock(wt, t0, Date.now());
      this.busy = false;
      this.take(wt);
    } catch {
      // The next poll reads whatever the server holds; sending again at once would never stop.
      return;
    } finally {
      this.busy = false;
    }
    // Another action may have come in while this one was in flight.
    this.local();
  }

  /** Stops at once, so the ended state this causes is never taken for another's. */
  leave(scope: "self" | "everyone") {
    this.stop();
    return quit(this.api, this.wt.id, scope, true);
  }
}
