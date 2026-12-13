// Watch together: any number of devices play a title in sync. The server
// holds the shared state and answers each change at once to a held poll;
// every play, pause and seek takes effect on every member at one instant on
// the server's clock.
import "./together.css";
import { ApiError, ok } from "../shared/api";
import { dialog, h } from "../shared/dom";
import type { Api, Schemas } from "../api/client";
import type { Ctx } from "./data";
import { toast } from "./handoff";
import { avatar, icon } from "./ui";

export type Together = Schemas["WatchTogether"];
type Member = Together["members"][number];
export type HoldRow = NonNullable<Together["hold"]>["devices"][number];
type Readiness = Schemas["WatchTogetherReadinessInput"]["status"];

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
const mine = (m: Member, me: string) => m.accountId === me && m.thisDevice !== false;
const isMember = (wt: Together, me: string) => wt.members.some((m) => mine(m, me));
/** A member as others see it named: You here, the profile's own other device by that device's name. */
const named = (m: Member, me: string) =>
  mine(m, me) ? "You" : m.accountId === me ? m.deviceName : m.name;
// make screenshots runs this client against a released server, which before 0.50.0 sends no member
// color or avatarUrl; the household's own profiles fill them in there.
const memberAvatar = (ctx: Ctx, m: Member, size: number) => {
  const p = ctx.me.profiles.find((p) => p.id === m.accountId);
  return avatar(
    {
      id: m.accountId,
      name: m.name,
      color: m.color ?? p?.color,
      avatarUrl: m.avatarUrl ?? p?.avatarUrl,
    },
    size,
  );
};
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
const quit = (api: Api, watchTogetherId: string, scope: "self" | "everyone", keepalive = false) =>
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
          ...(after === undefined ? {} : { after }),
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

/** Each hold status's details, as every client words them. */
const DETAILS: Record<HoldRow["status"], string> = {
  opening: "opening the player",
  starting: "starting the stream",
  buffering: "buffering",
  ready: "ready",
  not_responding: "not responding",
};
const RING = `<circle cx="16" cy="16" r="15" fill="none" stroke="rgba(255,255,255,.12)" stroke-width="3"/>`;
const SPIN = `${RING}<path class="spin" d="M31 16A15 15 0 0 1 1 16" fill="none" stroke="var(--amber)" stroke-width="3" stroke-linecap="round"/>`;
const TICK = `<circle cx="16" cy="16" r="16" fill="var(--amber)"/><path d="M9.5 16.5l4.5 4.5 8.5-10" fill="none" stroke="#1C1C1E" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>`;
/** The launch splash's marks: a thin ring, a spinning half ring, a ticked amber circle. */
const MARKS: Record<HoldRow["status"], string> = {
  opening: RING,
  starting: SPIN,
  buffering: SPIN,
  ready: TICK,
  not_responding: RING,
};
const mark = (status: HoldRow["status"]) => {
  const t = document.createElement("template");
  t.innerHTML = `<svg class="mark" viewBox="0 0 32 32" aria-hidden="true">${MARKS[status]}</svg>`;
  return t.content.firstChild as SVGElement;
};
/** How long a hold lasts before the card shows, and how long the card stays ticked as all start. */
const HOLD_SHOW_MS = 1000;
const HOLD_DONE_MS = 500;

/**
 * The card over a paused player while everyone is waited for: shown only once a hold has lasted
 * HOLD_SHOW_MS, ticked for everyone as all start, then faded; gone at once when the start is
 * cancelled. paint takes every shared state.
 */
export function holdCard() {
  const rows = h("div.rows");
  const el = h(
    "div.wthold",
    { role: "status", hidden: true },
    h(
      "div.card",
      h("div.title", "Waiting for everyone"),
      h("div.sub", "Playback starts when everyone is ready."),
      rows,
    ),
  );
  let holdId: string | undefined;
  let shown: HoldRow[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const draw = (devices: HoldRow[]) => {
    shown = devices;
    rows.replaceChildren(
      ...devices.map((d) =>
        h(
          `div.row${d.status === "not_responding" ? ".gone" : ""}`,
          mark(d.status),
          h("span.who", d.name, d.deviceName ? h("span.dev", ` · ${d.deviceName}`) : null),
          h("span.what", `(${DETAILS[d.status]})`),
        ),
      ),
    );
  };
  const paint = (wt: Together) => {
    const hold = wt.status === "ended" ? undefined : wt.hold;
    if (hold) {
      if (hold.id !== holdId && (el.hidden || el.classList.contains("done"))) {
        clearTimeout(timer);
        el.hidden = true;
        el.classList.remove("done");
        timer = setTimeout(() => (el.hidden = false), HOLD_SHOW_MS);
      }
      holdId = hold.id;
      draw(hold.devices);
      return;
    }
    holdId = undefined;
    clearTimeout(timer);
    if (el.hidden || el.classList.contains("done")) return;
    if (!wt.playing) return void (el.hidden = true);
    draw(shown.map((d) => ({ ...d, status: "ready" })));
    el.classList.add("done");
    timer = setTimeout(() => ((el.hidden = true), el.classList.remove("done")), HOLD_DONE_MS + 300);
  };
  return { el, paint, stop: () => clearTimeout(timer) };
}

/** Asks a member backing out of the player while others watch; undefined is Keep watching. */
export const askLeave = (names: string[], title: string) =>
  new Promise<"self" | "everyone" | undefined>((done) => {
    const pick = (v?: "self" | "everyone") => (d.close(), done(v));
    const choice = (cls: string, label: string, v?: "self" | "everyone") =>
      h(`button.btn.wide.${cls}`, { type: "button", onclick: () => pick(v) }, label);
    const d = dialog(
      "Leaving the player",
      h("p", `${listed(names)} ${names.length > 1 ? "are" : "is"} still watching ${title}.`),
      h(
        "div.choices",
        choice("p", "Keep watching"),
        choice("s", "Leave Watch Together", "self"),
        choice("s.danger", "End for all", "everyone"),
      ),
    );
    d.box.parentElement!.addEventListener("dismiss", () => done(undefined));
  });

/**
 * Watch together on a details page: Watch together opens a lobby, Join
 * joins the open one, and a member sees the lobby with Play together and
 * Leave. A member's page follows the shared state and opens the player
 * once it plays; going to any other page leaves on this device, as Leave
 * does. For a kid, the server lists only those on titles the kid
 * may see.
 */
export async function watchTogether(
  ctx: Ctx,
  item: { id: string },
  play: HTMLElement,
  /** Told on every redraw whether this device is in one. */
  inside?: (yes: boolean) => void,
) {
  const me = ctx.profile.id;
  const api = ctx.api;
  const slot = h("span.tg");
  const note = h("div.tgnote");
  const label = play.lastChild as Text;
  let playLabel = label.data;

  let wt: Together | undefined;
  let key = "";
  // Bumped by every action; an answer that began before it is dropped.
  let gen = 0;

  const act = async (f: () => Promise<Together | undefined>) => {
    gen++;
    try {
      set(await f());
    } catch (e) {
      note.replaceChildren(h("p", { role: "alert" }, (e as Error).message));
    }
  };
  /** The open one on the title, which this device may be out of. */
  const onTitle = async () =>
    (await ok(api.GET("/watch-together", { params: { query: { itemId: item.id } } }))).items.find(
      (w) => w.status !== "ended",
    );
  const button = (cls: string, text: string, onclick: () => void, withIcon = true) =>
    h(
      `button.btn.${cls}`,
      { type: "button", role: "menuitem", onclick },
      withIcon && icon("users", 16),
      text,
    );

  const draw = () => {
    note.replaceChildren();
    const member = !!wt && isMember(wt, me);
    inside?.(member);
    // The page may have relabelled Play since the last redraw.
    if (label.data !== "Play together") playLabel = label.data;
    label.data = playLabel;
    play.onclick = null;
    if (!wt)
      slot.replaceChildren(
        button("s", "Watch together", () => {
          void act(() => ok(api.POST("/watch-together", { body: { itemId: item.id } })));
        }),
      );
    else if (!member) {
      const id = wt.id;
      slot.replaceChildren(
        button("join", `Join ${wt.members[0]?.name ?? ""}`, () => {
          void act(() => join(api, id));
        }),
      );
    } else {
      const w = wt;
      label.data = "Play together";
      play.onclick = (ev) => {
        ev.preventDefault();
        // A play for every member at the shared position; its answer opens the player.
        void act(() =>
          ok(
            api.PUT("/watch-together/{watchTogetherId}/state", {
              params: { path: { watchTogetherId: w.id }, query: { waits: true } },
              body: { playing: true, positionMs: w.positionMs },
            }),
          ),
        );
      };
      slot.replaceChildren(
        button(
          "s",
          "Leave",
          () => void act(async () => (await quit(api, w.id, "self"), onTitle())),
          false,
        ),
      );
      note.replaceChildren(
        h(
          "div.lobby",
          h("h3", icon("users", 16), `Watch Together · ${people(w, me).length} here`),
          h(
            "div.ppl",
            ...people(w, me).map((m) => h("span", memberAvatar(ctx, m, 22), named(m, me))),
          ),
          !w.started && h("p.hint", "The lobby will stay open until someone presses play."),
        ),
      );
    }
  };

  function set(next: Together | undefined) {
    if (next?.status === "ended") next = undefined;
    wt = next;
    const member = !!next && isMember(next, me);
    // Another member's play, or joining one that plays, takes this member into the player, as
    // does waiting for everyone, which needs this device's player open.
    if (member && (next!.playing || next!.hold) && !gone) {
      toPlayer = true;
      return ctx.go(`#/play/${item.id}`);
    }
    const k = next
      ? `${next.id}:${next.started}:${next.members.map((m) => `${m.accountId}${m.deviceName}${m.thisDevice}`).join()}`
      : "";
    if (k !== key) {
      key = k;
      draw();
    }
    if (member) void follow();
  }

  // Set once the page is left; an answer that lands after it must not open the player.
  let gone = false;
  // Set as this page opens the player, which keeps this device in it.
  let toPlayer = false;
  /** Lists the title's, or reads the one this device is in; a held read waits for its next change. */
  const poll = async (held = false) => {
    const mine = ++gen;
    try {
      const next =
        wt && isMember(wt, me)
          ? await get(api, wt.id, held ? wt.version : undefined).catch((e: unknown) => {
              if (e instanceof ApiError && e.status === 404) return undefined;
              throw e;
            })
          : await onTitle();
      if (mine === gen && !gone) set(next);
    } catch {
      // Keep what is shown; the page's next redraw asks again.
    }
  };
  let following = false;
  async function follow() {
    if (following) return;
    following = true;
    while (!gone && wt && isMember(wt, me)) {
      const v = wt.version;
      await poll(true);
      if (wt?.version === v) await sleep(1000);
    }
    following = false;
  }
  // Listening before the first answer, so leaving while it is in flight still stops the polling.
  // Going anywhere but the player leaves on this device, as Leave does; a redraw keeps the hash.
  const here = location.hash;
  window.addEventListener(
    "hashchange",
    () => {
      gone = true;
      if (!toPlayer && location.hash !== here && wt && isMember(wt, me))
        void quit(api, wt.id, "self", true).catch(() => {});
    },
    { once: true },
  );
  await poll();
  draw();
  return { actions: slot, note };
}

/** The row Watch together's own buttons live in, kept whole so they redraw in place. */
export const togetherRow = (tg: { actions: HTMLElement }) =>
  h("div", { role: "presentation" }, tg.actions);

/** Hidden on this device until the page loads again. */
const dismissed = new Set<string>();

/**
 * The banner over every page with the top bar that offers the newest open
 * Watch together this device is not in. refresh asks the server again.
 */
export function joinBanner(ctx: Ctx) {
  const el = h("div.wtban", { role: "status", hidden: true });
  let asked = 0;
  const refresh = async () => {
    const mine = ++asked;
    const p = await ok(ctx.api.GET("/watch-together")).catch(() => undefined);
    if (mine !== asked) return;
    const wt = p?.items.find(
      (w) => w.status !== "ended" && !w.members.some((m) => m.thisDevice) && !dismissed.has(w.id),
    );
    el.hidden = !wt;
    if (!wt) return void el.replaceChildren();
    const who = people(wt, ctx.profile.id);
    el.replaceChildren(
      h("span.avs", ...who.slice(0, 3).map((m) => memberAvatar(ctx, m, 28))),
      h(
        "p",
        listed(who.map((m) => m.name)),
        who.length > 1 ? " are" : " is",
        " in a Watch Together for ",
        h("b", wt.title),
        ".",
      ),
      h("button.btn.p", { type: "button", onclick: () => void accept(wt) }, "Join"),
      h(
        "button.btn.s",
        { type: "button", onclick: () => (dismissed.add(wt.id), void refresh()) },
        "Dismiss",
      ),
    );
  };
  const accept = async (wt: Together) => {
    el.hidden = true;
    try {
      await join(ctx.api, wt.id);
      // Its details take the new member into the player when it already plays.
      ctx.go(`#/${wt.kind}/${wt.itemId}`);
    } catch (e) {
      toast((e as Error).message);
    }
    void refresh();
  };
  return { el, refresh };
}
