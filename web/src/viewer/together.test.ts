// Watch together: the sync rule against a fake player, the details controls
// and the player chip, against a mocked API.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApi, setToken } from "../shared/api";
import { boot } from "../app";
import { findTogether, holdCard, listed, others, Sync, type Port, type Together } from "./together";
import { type Handler, at, calls, json, mockFetch, none, root } from "../shared/testSupport";
import { uid } from "../api/uid";
import { color } from "./data";
import { avatar } from "./ui";

vi.mock("hls.js", () => ({
  default: class {
    static isSupported = () => true;
    static Events = { ERROR: "e", MANIFEST_PARSED: "m", LEVEL_SWITCHED: "l" };
  },
}));

const until = (f: () => unknown, timeout = 4000) =>
  vi.waitFor(() => expect(f()).toBeTruthy(), { timeout });
const ts = "2026-01-01T00:00:00Z";
const acct = (id: number, name: string, kind = "adult") => ({
  id: uid(id),
  kind,
  name,
  isAdmin: false,
  hasPin: false,
  pinLocked: false,
  pending: false,
  filterMode: "ratings",
  createdAt: ts,
  modifiedAt: ts,
});
// The active adult is Bea (1); Helga (5) is the other adult and Jason (2) a kid.
const me = (active: number) => ({
  device: { id: uid(1) },
  account: acct(1, "Bea"),
  activeProfileId: uid(active),
  household: { id: uid(1), name: "Bea", adultId: uid(1), createdAt: ts },
  profiles: [acct(1, "Bea"), acct(5, "Helga"), acct(2, "Jason", "kid")],
});
const page = (items: unknown[]) => ({ items });
const button = (r: HTMLElement, label: string) =>
  [...r.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === label)!;
const member = (accountId: number, name: string) => ({
  accountId: uid(accountId),
  name,
  color: color(uid(accountId)),
  role: "guest" as const,
  deviceName: "Apple TV",
  platform: "tvos" as const,
  present: true,
  joinedAt: ts,
});
const HELGA = member(5, "Helga");
const BEA = { ...member(1, "Bea"), thisDevice: true };
const JASON = member(2, "Jason");
const wt = (extra: Partial<Together> = {}): Together => ({
  id: uid(3),
  itemId: uid(10),
  kind: "movie",
  title: "Dune",
  status: "joined",
  started: false,
  members: [HELGA, BEA],
  joinBy: ts,
  joinMsLeft: 252_000,
  playing: false,
  positionMs: 0,
  version: 1,
  serverTime: ts,
  openedAt: ts,
  // On this clock, in effect now at positionMs unless the test says otherwise.
  serverTimeMs: Date.now(),
  effectiveAtMs: Date.now(),
  effectivePositionMs: extra.positionMs ?? 0,
  ...extra,
});
const waiting = (extra: Partial<Together> = {}) =>
  wt({ status: "waiting", members: [HELGA], ...extra });

class FakePort implements Port {
  isPaused = true;
  pos = 0;
  seeks: number[] = [];
  paused = () => this.isPaused;
  ms = () => this.pos;
  play = () => (this.isPaused = false);
  pause = () => (this.isPaused = true);
  seek = (ms: number) => (this.pos = ms) && this.seeks.push(ms);
  isTranscoding = false;
  jumps: [number, number][] = [];
  transcoding = () => this.isTranscoding;
  jumped = (ms: number, driftMs: number) => this.jumps.push([ms, driftMs]);
  loaded?: () => "starting" | "buffering" | "ready";
}
const sync = (
  state: Together,
  routes: Record<string, Handler | unknown>,
  port = new FakePort(),
) => {
  const seen: Together[] = [];
  const api = createApi({ token: "t", fetch: mockFetch(routes) });
  return { s: new Sync(api, state, port, (w) => seen.push(w)), port, seen };
};

beforeEach(async () => {
  window.onhashchange = null;
  document.body.replaceChildren();
  localStorage.clear();
  history.replaceState(null, "", "/");
  location.hash = "";
  await new Promise((r) => setTimeout(r, 0));
  // After the hashchange, which ends the last test's player and its requests.
  calls.length = 0;
  setToken("tok");
});

describe("Sync", () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("plays and pauses to match the shared state and seeks only when more than 0.5 s off", async () => {
    let shared = wt({ playing: true, positionMs: 1000, version: 2 });
    const { s, port } = sync(wt(), { [`GET /watch-together/${uid(3)}`]: () => shared });
    port.pos = 1200;
    await s.poll();
    expect(port.isPaused).toBe(false);
    expect(port.seeks).toEqual([]);

    port.pos = 1800;
    await s.poll();
    expect(port.seeks.length).toBe(1);
    expect(Math.abs(port.seeks[0] - 1000)).toBeLessThan(200);

    port.pos = 61_500;
    shared = wt({ playing: false, positionMs: 61_500, version: 3 });
    await s.poll();
    expect(port.isPaused).toBe(true);
    expect(port.seeks.length).toBe(1);
  });

  it("allows a transcode 3 s of drift either way, and tells of each jump with how far off it was", async () => {
    const shared = wt({ playing: true, positionMs: 10_000, version: 2 });
    const { s, port } = sync(wt(), { [`GET /watch-together/${uid(3)}`]: () => shared });
    port.isTranscoding = true;
    for (const pos of [7_100, 12_900]) {
      port.pos = pos;
      await s.poll();
    }
    expect(port.seeks).toEqual([]);
    port.pos = 6_000;
    await s.poll();
    expect(port.seeks.length).toBe(1);
    expect(port.jumps.length).toBe(1);
    expect(Math.abs(port.jumps[0][0] - 10_000)).toBeLessThan(200);
    expect(Math.abs(port.jumps[0][1] + 4_000)).toBeLessThan(200);
  });

  it("takes a transcode that lags under 3 s for one catching up, not the viewer's seek", async () => {
    const { s, port } = sync(wt({ playing: true, positionMs: 10_000 }), {});
    port.isPaused = false;
    port.isTranscoding = true;
    port.pos = 7_500;
    s.local();
    await wait(30);
    expect(calls).toEqual([]);
  });

  const HOLD = uid(40);
  const held = (extra: Partial<Together> = {}) =>
    wt({
      positionMs: 60_000,
      version: 2,
      hold: {
        id: HOLD,
        positionMs: 60_000,
        devices: [{ accountId: uid(1), name: "Bea", status: "opening", thisDevice: true }],
      },
      ...extra,
    });

  it("sits paused on a hold's position and tells each change of its status once", async () => {
    const port = new FakePort();
    let loaded: "starting" | "buffering" | "ready" = "starting";
    port.loaded = () => loaded;
    port.isPaused = false;
    port.pos = 50_000;
    const { s } = sync(
      wt({ playing: true, positionMs: 50_000 }),
      {
        [`GET /watch-together/${uid(3)}`]: () => held(),
        [`PUT /watch-together/${uid(3)}/readiness`]: () => held(),
      },
      port,
    );
    await s.poll();
    expect(port.isPaused).toBe(true);
    expect(port.seeks).toEqual([60_000]);
    const told = () =>
      calls.filter((c) => c.key.endsWith("/readiness")).map((c) => c.body as { status: string });
    await until(() => told().length === 1);
    expect(told()[0]).toEqual({ holdId: HOLD, status: "starting" });
    s.ready();
    loaded = "buffering";
    s.ready();
    s.ready();
    loaded = "ready";
    s.ready();
    await until(() => told().length === 3);
    expect(told().map((b) => b.status)).toEqual(["starting", "buffering", "ready"]);
    port.pos = 64_000;
    s.ready();
    // Off its frame it is buffering again, and the hold seeks it back.
    await until(() => told().length >= 4);
    expect(told()[3].status).toBe("buffering");
    expect(port.pos).toBe(60_000);
  });

  it("catches up on one that plays: waits paused at the shared position until it can play at once, then plays there", async () => {
    const port = new FakePort();
    let loaded: "starting" | "buffering" | "ready" = "buffering";
    port.loaded = () => loaded;
    port.pos = 50_000;
    const { s } = sync(wt({ playing: true, positionMs: 60_000, version: 2 }), {}, port);
    s.follow();
    expect(port.isPaused).toBe(true);
    expect(port.seeks.length).toBe(1);
    expect(Math.abs(port.seeks[0] - 60_000)).toBeLessThan(200);
    s.ready();
    s.follow();
    s.local();
    expect(port.isPaused).toBe(true);
    expect(port.seeks.length).toBe(1);
    await wait(600);
    loaded = "ready";
    s.ready();
    expect(port.isPaused).toBe(false);
    expect(Math.abs(port.pos - 60_600)).toBeLessThan(200);
    expect(calls).toEqual([]);
  });

  it("cancels a hold with a pause for the viewer's play, and holds again for the viewer's seek", async () => {
    const { s, port } = sync(held(), {
      [`PUT /watch-together/${uid(3)}/state`]: () => held({ version: 3 }),
    });
    const sent = () => calls.filter((c) => c.key.endsWith("/state")).map((c) => c.body);
    port.pos = 60_000;
    s.local();
    expect(sent()).toEqual([]);
    port.isPaused = false;
    s.local();
    expect(port.isPaused).toBe(true);
    await until(() => s.wt.version === 3);
    expect(sent()).toEqual([{ playing: false, positionMs: 60_000 }]);
    port.pos = 90_000;
    s.local();
    await until(() => sent().length === 2);
    expect(sent()[1]).toEqual({ playing: true, positionMs: 90_000 });
  });

  it("holds a transcode to the hold's own frame, not its 3 s allowance", async () => {
    const { s, port } = sync(wt(), { [`GET /watch-together/${uid(3)}`]: () => held() });
    port.isTranscoding = true;
    port.pos = 61_500;
    await s.poll();
    expect(port.seeks).toEqual([60_000]);
  });

  it("holds each poll with the version it has", async () => {
    const { s } = sync(wt({ version: 4 }), {
      [`GET /watch-together/${uid(3)}`]: () => wt({ version: 4 }),
    });
    await s.poll();
    expect(calls[0].query).toBe("?after=4&waits=true");
  });

  it("reports its latest quick round trip on held polls and actions, and nothing before it has one", async () => {
    const { s, port } = sync(wt({ playing: true, positionMs: 5000 }), {
      [`GET /watch-together/${uid(3)}`]: () => wt({ playing: true, positionMs: 5000 }),
      [`PUT /watch-together/${uid(3)}/state`]: () =>
        wt({ playing: false, positionMs: 7000, version: 2 }),
    });
    await s.poll();
    expect(calls[0].query).toBe("?after=1&waits=true");
    await s.sample();
    expect(calls[1].query).toBe("?waits=true");
    await s.poll();
    expect(calls[2].query).toMatch(/^\?after=1&rttMs=\d+&waits=true$/);
    await wait(30); // a change still ahead by a few ms is met, not sent over
    port.isPaused = true;
    port.pos = 7000;
    s.local();
    await until(() => s.wt.version === 2);
    expect(calls[3].query).toMatch(/^\?rttMs=\d+&waits=true$/);
  });

  it("asks again at once when a hold ran out", async () => {
    let held = 0;
    const { s } = sync(wt(), {
      [`GET /watch-together/${uid(3)}`]: async (_b: unknown, url: URL) => {
        if (!url.search.includes("after")) return wt();
        held++;
        if (held === 1) await wait(1100);
        return wt();
      },
    });
    const run = s.start();
    // Three samples, a hold of 1.1 s, then the next hold with no gap.
    await until(() => calls.filter((c) => c.query.includes("after")).length >= 2, 1800);
    s.stop();
    await run;
    expect(held).toBeGreaterThanOrEqual(2);
  });

  it("applies a change at its instant on the server's clock", async () => {
    const { s, port } = sync(wt(), {
      [`GET /watch-together/${uid(3)}`]: () =>
        wt({
          playing: true,
          positionMs: 30_000,
          effectiveAtMs: Date.now() + 10_000 + 150,
          version: 2,
        }),
    });
    s.offset = 10_000;
    await s.poll();
    expect(port.isPaused).toBe(true);
    await until(() => !port.isPaused);
    expect(port.seeks.length).toBe(1);
    expect(Math.abs(port.seeks[0] - 30_000)).toBeLessThan(100);
  });

  it("estimates the server's clock from the quickest round trip", async () => {
    const { s } = sync(wt(), {
      [`GET /watch-together/${uid(3)}`]: () => wt({ serverTimeMs: Date.now() + 60_000 }),
    });
    await s.sample();
    expect(Math.abs(s.offset - 60_000)).toBeLessThan(100);
  });

  it("sends the viewer's pause with its position, and nothing for a change that follows the shared state", async () => {
    const { s, port } = sync(wt({ playing: true, positionMs: 5000 }), {
      [`PUT /watch-together/${uid(3)}/state`]: () =>
        wt({ playing: false, positionMs: 7000, version: 2 }),
    });
    port.isPaused = false;
    port.pos = 5000;
    s.local();
    expect(calls.length).toBe(0);

    port.isPaused = true;
    port.pos = 7000;
    s.local();
    await until(() => s.wt.version === 2);
    expect(calls.map((c) => c.key)).toEqual([`PUT /watch-together/${uid(3)}/state`]);
    expect(calls[0].body).toEqual({ playing: false, positionMs: 7000 });
  });

  it("holds the viewer's own play for the instant both start at", async () => {
    const { s, port } = sync(wt({ positionMs: 5000 }), {
      [`PUT /watch-together/${uid(3)}/state`]: () =>
        wt({ playing: true, positionMs: 5000, effectiveAtMs: Date.now() + 200, version: 2 }),
    });
    port.isPaused = false;
    port.pos = 5000;
    s.local();
    expect(port.isPaused).toBe(true);
    await until(() => s.wt.version === 2);
    expect(calls[0].body).toEqual({ playing: true, positionMs: 5000 });
    expect(port.isPaused).toBe(true);
    await until(() => !port.isPaused);
  });

  it("sends a seek of more than 2 s while playing", async () => {
    const { s, port } = sync(wt({ playing: true, positionMs: 5000 }), {
      [`PUT /watch-together/${uid(3)}/state`]: () =>
        wt({ playing: true, positionMs: 90_000, version: 2 }),
    });
    port.isPaused = false;
    port.pos = 90_000;
    s.local();
    await until(() => s.wt.version === 2);
    expect(calls[0].body).toEqual({ playing: true, positionMs: 90_000 });
  });

  it("leaves a failed send to the next poll, which sees that it ended", async () => {
    const { s, port, seen } = sync(wt({ playing: true }), {});
    port.isPaused = true;
    s.local();
    await wait(50);
    expect(calls.map((c) => c.key)).toEqual([`PUT /watch-together/${uid(3)}/state`]);
    await s.poll();
    expect(seen.at(-1)!.status).toBe("ended");
  });

  it("ignores an answer older than one it has", async () => {
    const { s, port } = sync(wt({ version: 5, playing: false }), {
      [`GET /watch-together/${uid(3)}`]: () => wt({ version: 4, playing: true }),
    });
    await s.poll();
    expect(port.isPaused).toBe(true);
    expect(s.wt.version).toBe(5);
  });

  it("follows the shared state and sends the viewer's own play while alone in it", async () => {
    const alone = waiting({ members: [BEA], positionMs: 4000 });
    const { s, port } = sync(alone, {
      [`GET /watch-together/${uid(3)}`]: () => ({ ...alone, version: 2 }),
      [`PUT /watch-together/${uid(3)}/state`]: () =>
        waiting({ members: [BEA], version: 3, playing: true, started: true, positionMs: 4000 }),
    });
    port.isPaused = false;
    port.pos = 4000;
    await s.poll();
    expect(port.isPaused).toBe(true);

    port.isPaused = false;
    s.local();
    await until(() => s.wt.version === 3);
    expect(calls.find((c) => c.key.startsWith("PUT"))!.body).toEqual({
      playing: true,
      positionMs: 4000,
    });
    await until(() => !port.isPaused);
  });

  it("ends and stops polling when the server no longer knows it", async () => {
    const { s, seen } = sync(wt(), {});
    await s.poll();
    expect(seen.at(-1)!.status).toBe("ended");
    await s.poll();
    expect(calls.length).toBe(1);
  });

  it("extrapolates the position while playing", () => {
    const { s } = sync(wt({ playing: true, positionMs: 1000 }), {});
    expect(s.expected(Date.now() + 3000)).toBeGreaterThanOrEqual(3990);
  });
});

describe("others", () => {
  it("names the other members, the profile's own other device by its device name", () => {
    expect(others(wt(), uid(1))).toEqual(["Helga"]);
    const here = { ...BEA, deviceName: "Laptop", thisDevice: true };
    const there = { ...BEA, deviceName: "Living Room", thisDevice: false };
    expect(others(wt({ members: [HELGA, here, JASON, there] }), uid(1))).toEqual([
      "Helga",
      "Jason",
      "Living Room",
    ]);
    expect(others(wt({ status: "waiting", members: [here] }), uid(1))).toEqual([]);
  });

  it("lists names as a sentence does", () => {
    expect(listed([])).toBe("");
    expect(listed(["Helga"])).toBe("Helga");
    expect(listed(["Helga", "Jason"])).toBe("Helga and Jason");
    expect(listed(["Helga", "Jason", "Wren"])).toBe("Helga, Jason and Wren");
  });

  it("is not in one that only the profile's other device is in", async () => {
    const there = { ...BEA, deviceName: "Living Room", thisDevice: false };
    const waits = wt({ status: "waiting", members: [there] });
    const api = createApi({ fetch: mockFetch({ "GET /watch-together": page([waits]) }) });
    expect(await findTogether(api, uid(10), uid(1))).toBeUndefined();
  });
});

describe("details", () => {
  const movie = {
    id: uid(10),
    libraryId: uid(1),
    kind: "movie",
    parsedTitle: "Dune",
    addedAt: ts,
    modifiedAt: ts,
  };
  const routes = (extra: Record<string, Handler | unknown> = {}) => ({
    "GET /health": { status: "ok", version: "1.0.0", setupRequired: false },
    "GET /me": me(1),
    [`GET /profiles/${uid(1)}/watch-state`]: page([]),
    [`GET /items/${uid(10)}`]: movie,
    "GET /media-files": page([]),
    [`GET /items/${uid(10)}/credits`]: { cast: [], crew: [] },
    ...extra,
  });
  const text = (r: HTMLElement) => r.querySelector(".actions")!.textContent;

  const lobby = (r: HTMLElement) => r.querySelector(".lobby");

  it("opens a lobby with the opener alone in it, and leaves it on this device", async () => {
    await at(`#/movie/${uid(10)}`);
    const r = root();
    const mine = waiting({ members: [BEA] });
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /watch-together": page([]),
          "POST /watch-together": () => mine,
          [`GET /watch-together/${uid(3)}`]: () => mine,
          [`DELETE /watch-together/${uid(3)}`]: none,
        }),
      ),
    });
    await until(() => text(r)?.includes("Watch together"));
    button(r, "Watch together").click();
    await until(() => lobby(r));
    expect(calls.find((c) => c.key === "POST /watch-together")!.body).toEqual({ itemId: uid(10) });
    expect(lobby(r)!.querySelector("h3")!.textContent).toBe("Watch Together · 1 here");
    expect([...lobby(r)!.querySelectorAll(".ppl > span")].map((c) => c.textContent)).toEqual([
      "BYou",
    ]);
    expect(lobby(r)!.querySelector(".hint")!.textContent).toBe(
      "The lobby will stay open until someone presses play.",
    );
    expect(r.querySelector(".actions .btn.p")!.textContent).toBe("Play together");
    expect(text(r) + lobby(r)!.textContent).not.toMatch(/\d:\d\d/);
    button(r, "Leave").click();
    await until(() => calls.some((c) => c.key === `DELETE /watch-together/${uid(3)}`));
    expect(calls.find((c) => c.key === `DELETE /watch-together/${uid(3)}`)!.query).toBe(
      "?scope=self",
    );
    await until(() => !lobby(r));
    expect(r.querySelector(".actions .btn.p")!.textContent).toBe("Play");
    expect(text(r)).toContain("Watch together");
  });

  it("offers Join with the first member's name, then shows every member in the lobby", async () => {
    await at(`#/movie/${uid(10)}`);
    const r = root();
    const joined = wt({ members: [HELGA, JASON, BEA], version: 3 });
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /watch-together": page([wt({ members: [HELGA, JASON], version: 2 })]),
          [`POST /watch-together/${uid(3)}/join`]: () => joined,
          [`GET /watch-together/${uid(3)}`]: () => joined,
        }),
      ),
    });
    await until(() => r.querySelector(".btn.join"));
    expect(r.querySelector(".btn.join")!.textContent).toBe("Join Helga");
    expect(lobby(r)).toBeNull();
    r.querySelector<HTMLElement>(".btn.join")!.click();
    await until(() => lobby(r));
    expect(lobby(r)!.querySelector("h3")!.textContent).toBe("Watch Together · 3 here");
    expect([...lobby(r)!.querySelectorAll(".ppl > span")].map((c) => c.textContent)).toEqual([
      "HHelga",
      "JJason",
      "BYou",
    ]);
    expect(r.querySelector(".actions .btn.p")!.textContent).toBe("Play together");
  });

  it("paints each member in the color and picture the server sends for them", async () => {
    await at(`#/movie/${uid(10)}`);
    const r = root();
    // Wren, a friend, is no household profile: only the member carries her color and Gravatar.
    const [teal, plum, wine] = ["#2E6B5B", "#6B2E5A", "#7A2E2E"];
    const wren = { ...member(9, "Wren"), color: wine, avatarUrl: "/api/v2/profiles/9/avatar" };
    const joined = wt({
      members: [{ ...HELGA, color: teal }, wren, { ...BEA, color: plum }],
      version: 3,
    });
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /me": me(1),
          "GET /watch-together": page([joined]),
          [`GET /watch-together/${uid(3)}`]: () => joined,
        }),
      ),
    });
    await until(() => lobby(r));
    const avs = [...lobby(r)!.querySelectorAll<HTMLElement>(".ppl .avatar")];
    const paint = (c: string) => avatar({ id: "", name: "", color: c }, 22).style.background;
    expect(avs.map((a) => a.style.background)).toEqual([paint(teal), paint(wine), paint(plum)]);
    expect(avs.map((a) => a.getAttribute("data-art"))).toEqual([
      null,
      "/api/v2/profiles/9/avatar",
      null,
    ]);
  });

  it("paints a member from its household profile when an older server sends no color", async () => {
    await at(`#/movie/${uid(10)}`);
    const r = root();
    const old = { ...BEA, color: undefined } as unknown as typeof BEA;
    const joined = wt({ members: [old], version: 3 });
    const mine = me(1);
    mine.profiles[0] = { ...mine.profiles[0], color: "#6B2E5A" } as (typeof mine.profiles)[number];
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /me": mine,
          "GET /watch-together": page([joined]),
          [`GET /watch-together/${uid(3)}`]: () => joined,
        }),
      ),
    });
    await until(() => lobby(r));
    expect(lobby(r)!.querySelector<HTMLElement>(".ppl .avatar")!.style.background).toBe(
      avatar({ id: "", name: "", color: "#6B2E5A" }, 22).style.background,
    );
  });

  it("shows each other person once in the lobby, whichever devices they are on", async () => {
    await at(`#/movie/${uid(10)}`);
    const r = root();
    const joined = wt({ members: [HELGA, { ...HELGA, deviceName: "iPhone" }, BEA], version: 3 });
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /watch-together": page([joined]),
          [`GET /watch-together/${uid(3)}`]: () => joined,
        }),
      ),
    });
    await until(() => lobby(r));
    expect(lobby(r)!.querySelector("h3")!.textContent).toBe("Watch Together · 2 here");
    expect([...lobby(r)!.querySelectorAll(".ppl > span")].map((c) => c.textContent)).toEqual([
      "HHelga",
      "BYou",
    ]);
  });

  it("opens the player when another member plays", async () => {
    await at(`#/movie/${uid(10)}`);
    const r = root();
    let shared = wt();
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /watch-together": () => page([shared]),
          [`GET /watch-together/${uid(3)}`]: () => shared,
        }),
      ),
    });
    await until(() => lobby(r));
    expect(location.hash).toBe(`#/movie/${uid(10)}`);
    shared = wt({ playing: true, started: true, positionMs: 5000, version: 2 });
    await until(() => location.hash === `#/play/${uid(10)}`);
  });

  it("opens the player when everyone is waited for, and joins as one that waits", async () => {
    await at(`#/movie/${uid(10)}`);
    const r = root();
    let shared = wt();
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /watch-together": () => page([shared]),
          [`GET /watch-together/${uid(3)}`]: () => shared,
        }),
      ),
    });
    await until(() => lobby(r));
    expect(
      calls.some(
        (c) => c.key === `GET /watch-together/${uid(3)}` && c.query.includes("waits=true"),
      ),
    ).toBe(true);
    shared = wt({
      version: 2,
      hold: { id: uid(40), positionMs: 0, devices: [] },
    });
    await until(() => location.hash === `#/play/${uid(10)}`);
  });

  it("Play together plays for every member at the shared position and opens the player", async () => {
    await at(`#/movie/${uid(10)}`);
    const r = root();
    let shared = wt({ positionMs: 42_000, version: 2 });
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /watch-together": () => page([shared]),
          [`GET /watch-together/${uid(3)}`]: () => shared,
          [`PUT /watch-together/${uid(3)}/state`]: () =>
            (shared = wt({ playing: true, started: true, positionMs: 42_000, version: 3 })),
        }),
      ),
    });
    await until(() => r.querySelector(".actions .btn.p")?.textContent === "Play together");
    r.querySelector<HTMLElement>(".actions .btn.p")!.click();
    await until(() => location.hash === `#/play/${uid(10)}`);
    expect(calls.find((c) => c.key === `PUT /watch-together/${uid(3)}/state`)!.body).toEqual({
      playing: true,
      positionMs: 42_000,
    });
  });

  it("takes a member into the player at once when it already plays, as after Join", async () => {
    await at(`#/movie/${uid(10)}`);
    const r = root();
    const shared = wt({ playing: true, started: true, version: 4 });
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /watch-together": page([shared]),
          [`GET /watch-together/${uid(3)}`]: shared,
        }),
      ),
    });
    await until(() => location.hash === `#/play/${uid(10)}`);
  });

  it("drops the hint once it has started", async () => {
    await at(`#/movie/${uid(10)}`);
    const r = root();
    const shared = wt({ started: true, version: 4 });
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /watch-together": page([shared]),
          [`GET /watch-together/${uid(3)}`]: shared,
        }),
      ),
    });
    await until(() => lobby(r));
    expect(lobby(r)!.querySelector(".hint")).toBeNull();
  });

  it("leaves it on this device when the viewer goes elsewhere from the lobby, and not on a redraw", async () => {
    await at(`#/movie/${uid(10)}`);
    const r = root();
    const shared = wt({ version: 2 });
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /watch-together": page([shared]),
          [`GET /watch-together/${uid(3)}`]: shared,
          [`DELETE /watch-together/${uid(3)}`]: none,
        }),
      ),
    });
    await until(() => lobby(r));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await until(() => lobby(r));
    expect(calls.some((c) => c.key === `DELETE /watch-together/${uid(3)}`)).toBe(false);
    await at("#/now-playing");
    await until(() => calls.some((c) => c.key === `DELETE /watch-together/${uid(3)}`));
    expect(calls.find((c) => c.key === `DELETE /watch-together/${uid(3)}`)).toMatchObject({
      query: "?scope=self",
      keepalive: true,
    });
  });

  it("stays in it as it opens the player", async () => {
    await at(`#/movie/${uid(10)}`);
    const r = root();
    let shared = wt();
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /watch-together": () => page([shared]),
          [`GET /watch-together/${uid(3)}`]: () => shared,
          [`DELETE /watch-together/${uid(3)}`]: none,
        }),
      ),
    });
    await until(() => lobby(r));
    shared = wt({ playing: true, started: true, version: 2 });
    await until(() => location.hash === `#/play/${uid(10)}`);
    await new Promise((res) => setTimeout(res, 100));
    expect(calls.some((c) => c.key === `DELETE /watch-together/${uid(3)}`)).toBe(false);
  });

  it("stops polling when the viewer leaves before the first answer", async () => {
    await at(`#/movie/${uid(10)}`);
    const r = root();
    let release = () => {};
    const gate = new Promise<void>((res) => (release = res));
    const mine = waiting({ members: [BEA] });
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /watch-together": async () => (await gate, page([mine])),
          [`GET /watch-together/${uid(3)}`]: mine,
        }),
      ),
    });
    await until(() => calls.some((c) => c.key === "GET /watch-together"));
    await at("#/now-playing");
    release();
    await new Promise((res) => setTimeout(res, 1500));
    expect(calls.some((c) => c.key === `GET /watch-together/${uid(3)}`)).toBe(false);
  });

  it("still shows the page when the server cannot do it", async () => {
    await at(`#/movie/${uid(10)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /watch-together": () =>
            json({ code: "not_implemented", message: "not available in this server version" }, 501),
        }),
      ),
    });
    await until(() => text(r)?.includes("Watch together"));
    expect(r.querySelector("h1")!.textContent).toBe("Dune");
  });

  it("is on Episode details too, and offers a kid the same", async () => {
    const episode = {
      id: uid(22),
      libraryId: uid(1),
      kind: "episode",
      parentId: uid(11),
      seasonNumber: 1,
      episodeNumber: 2,
      parsedTitle: "Half Loop",
      addedAt: ts,
      modifiedAt: ts,
    };
    const show = { ...movie, id: uid(9), kind: "show" };
    const season = { ...movie, id: uid(11), kind: "season", parentId: uid(9), seasonNumber: 1 };
    const tv = (active: number, open: Together[] = []) =>
      routes({
        "GET /me": me(active),
        [`GET /profiles/${uid(2)}/watch-state`]: page([]),
        [`GET /items/${uid(9)}`]: show,
        [`GET /items/${uid(11)}`]: season,
        [`GET /items/${uid(22)}`]: episode,
        "GET /items": (_: unknown, u: URL) =>
          page(
            u.searchParams.get("kind") === "season"
              ? [season]
              : u.searchParams.get("kind") === "episode"
                ? [episode]
                : [],
          ),
        "GET /watch-together": page(open),
      });
    await at(`#/episode/${uid(22)}`);
    const adult = root();
    await boot(adult, { fetch: mockFetch(tv(1)) });
    await until(() => text(adult)?.includes("Watch together"));
    expect(text(adult)).not.toContain("Start over");

    document.body.replaceChildren();
    window.onhashchange = null;
    calls.length = 0;
    const kid = root();
    await boot(kid, { fetch: mockFetch(tv(2)) });
    await until(() => text(kid)?.includes("Watch together"));

    document.body.replaceChildren();
    window.onhashchange = null;
    const invited = root();
    await boot(invited, { fetch: mockFetch(tv(2, [waiting({ itemId: uid(22) })])) });
    await until(() => invited.querySelector(".btn.join"));
    expect(invited.querySelector(".btn.join")!.textContent).toBe("Join Helga");
  });
});

describe("player", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    HTMLMediaElement.prototype.play = async () => {};
    HTMLMediaElement.prototype.pause = () => {};
    Object.defineProperty(navigator, "mediaCapabilities", {
      configurable: true,
      value: { decodingInfo: async () => ({ supported: false }) },
    });
  });
  const stream = {
    sessionId: uid(7),
    entry: {
      position: 0,
      verdict: "direct_play",
      videoAction: "copy",
      audioAction: "copy",
      subtitleAction: "none",
      bad: false,
    },
    streamUrl: "/api/v2/streams/k/0/file",
    streamKind: "file",
    positionMs: 0,
    negotiated: { verdict: "direct_play" },
    rungs: [],
    sidecars: [],
  };
  const routes = (extra: Record<string, Handler | unknown> = {}) => ({
    "GET /health": { status: "ok", version: "1.0.0", setupRequired: false },
    "GET /me": me(1),
    [`GET /items/${uid(10)}`]: {
      id: uid(10),
      libraryId: uid(1),
      kind: "movie",
      parsedTitle: "Dune",
      addedAt: ts,
      modifiedAt: ts,
    },
    "GET /media-files": page([]),
    "POST /playback/sessions": () => json(stream, 201),
    [`PUT /playback/sessions/${uid(7)}/position`]: none,
    [`DELETE /playback/sessions/${uid(7)}`]: none,
    ...extra,
  });

  const chip = (r: HTMLElement) => r.querySelector<HTMLElement>(".pill.sync")!;
  const note = (r: HTMLElement) => r.querySelector<HTMLElement>(".pnote")!;
  const deletes = () => calls.filter((c) => c.key === `DELETE /watch-together/${uid(3)}`);
  const key = (k: string) =>
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: k, bubbles: true }),
    );
  const prompt = () => document.querySelector<HTMLElement>(".dialog");
  /** The player on #/play, opened from the movie's details, in the given shared state. */
  const open = async (state: () => Together, extra: Record<string, Handler | unknown> = {}) => {
    await at(`#/movie/${uid(10)}`);
    await at(`#/play/${uid(10)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /watch-together": () => page([state()]),
          [`GET /watch-together/${uid(3)}`]: state,
          [`DELETE /watch-together/${uid(3)}`]: none,
          ...extra,
        }),
      ),
    });
    await until(() => r.querySelector(".pill.sync:not([hidden])"));
    return r;
  };

  it("starts at the shared position, names every other member and who paused, and Leave plays on alone", async () => {
    const shared = wt({
      members: [HELGA, BEA, JASON],
      positionMs: 72_000,
      pausedById: uid(5),
      pausedByName: "Helga",
      version: 3,
    });
    const r = await open(() => shared);
    expect(calls.find((c) => c.key === "POST /playback/sessions")!.body).toMatchObject({
      positionMs: 72_000,
    });
    expect(chip(r).textContent).toBe("In sync with Helga and JasonLeave");
    expect(note(r).textContent).toBe("Helga paused");
    expect(note(r).hidden).toBe(false);
    r.querySelector<HTMLElement>(".pill .leave")!.click();
    await until(() => deletes().length === 1);
    expect(deletes()[0].query).toBe("?scope=self");
    expect(chip(r).hidden).toBe(true);
    expect(location.hash).toBe(`#/play/${uid(10)}`);
    // Alone and out of it, Back asks nothing and leaves nothing more.
    r.querySelector<HTMLElement>("[aria-label=Back]")!.click();
    await until(() => !location.hash.startsWith("#/play"));
    expect(prompt()).toBeNull();
    expect(deletes().length).toBe(1);
  });

  it("reads Watch Together alone, and Back leaves it on this device with no question", async () => {
    const r = await open(() => wt({ status: "waiting", members: [BEA] }));
    expect(chip(r).textContent).toBe("Watch TogetherLeave");
    r.querySelector<HTMLElement>("[aria-label=Back]")!.click();
    await until(() => !location.hash.startsWith("#/play"));
    expect(prompt()).toBeNull();
    await until(() => deletes().length === 1);
    expect(deletes()[0]).toMatchObject({ query: "?scope=self", keepalive: true });
  });

  it("says nothing of its own pause, and tells who left while it plays on with the rest", async () => {
    let shared = wt({ members: [HELGA, BEA, JASON], pausedById: uid(1), pausedByName: "Bea" });
    const r = await open(() => shared);
    expect(note(r).hidden).toBe(true);
    shared = wt({ members: [HELGA, BEA], version: 4 });
    await until(() => note(r).textContent === "Jason left");
    expect(chip(r).textContent).toBe("In sync with HelgaLeave");
    expect(chip(r).hidden).toBe(false);
    expect(location.hash).toBe(`#/play/${uid(10)}`);
  });

  it("closes when another member ends it for all, and says who did", async () => {
    let shared = wt();
    await open(() => shared);
    shared = wt({ status: "ended", endedById: uid(5), endedByName: "Helga", version: 4 });
    await until(() => !location.hash.startsWith("#/play"));
    await until(() => document.querySelector(".toast"));
    expect(document.querySelector(".toast")!.textContent).toBe("Helga ended Watch Together");
    expect(deletes().length).toBe(0);
  });

  it("closes without a word when the server no longer knows it", async () => {
    let gone = false;
    await open(() => wt(), {
      [`GET /watch-together/${uid(3)}`]: () =>
        gone ? json({ code: "not_found", message: "gone" }, 404) : wt(),
    });
    gone = true;
    await until(() => !location.hash.startsWith("#/play"), 6000);
    expect(document.querySelector(".toast")).toBeNull();
  });

  it("asks before Back while others watch: Keep watching stays, End for all ends it for every member", async () => {
    const r = await open(() => wt({ members: [HELGA, BEA] }));
    r.querySelector<HTMLElement>("[aria-label=Back]")!.click();
    await until(prompt);
    expect(prompt()!.getAttribute("role")).toBe("dialog");
    expect(prompt()!.querySelector("h1")!.textContent).toBe("Leaving the player");
    expect(prompt()!.querySelector("p")!.textContent).toBe("Helga is still watching Dune.");
    expect([...prompt()!.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Keep watching",
      "Leave Watch Together",
      "End for all",
    ]);
    expect(document.activeElement!.textContent).toBe("Keep watching");
    // Escape is Keep watching.
    key("Escape");
    await until(() => !prompt());
    expect(location.hash).toBe(`#/play/${uid(10)}`);

    key("Escape");
    await until(prompt);
    button(prompt()!, "End for all").click();
    await until(() => !location.hash.startsWith("#/play"));
    await until(() => deletes().length === 1);
    expect(deletes()[0].query).toBe("?scope=everyone");
  });

  it("Leave Watch Together leaves it on this device and closes", async () => {
    const r = await open(() => wt({ members: [HELGA, BEA, JASON] }));
    r.querySelector<HTMLElement>("[aria-label=Back]")!.click();
    await until(prompt);
    expect(prompt()!.querySelector("p")!.textContent).toBe(
      "Helga and Jason are still watching Dune.",
    );
    button(prompt()!, "Leave Watch Together").click();
    await until(() => !location.hash.startsWith("#/play"));
    await until(() => deletes().length === 1);
    expect(deletes()[0].query).toBe("?scope=self");
  });

  it("leaves at the end of the title and closes with no question", async () => {
    const r = await open(() => wt({ members: [HELGA, BEA], playing: true, started: true }));
    r.querySelector("video")!.dispatchEvent(new Event("ended"));
    await until(() => !location.hash.startsWith("#/play"));
    expect(prompt()).toBeNull();
    await until(() => deletes().length === 1);
    expect(deletes()[0].query).toBe("?scope=self");
  });

  it("follows the one a kid is in", async () => {
    await at(`#/play/${uid(10)}`);
    const r = root();
    const shared = wt({ members: [HELGA, JASON], positionMs: 72_000 });
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /me": me(2),
          "GET /watch-together": page([shared]),
          [`GET /watch-together/${uid(3)}`]: shared,
        }),
      ),
    });
    await until(() => r.querySelector(".pill.sync:not([hidden])"));
    expect(r.querySelector(".pill.sync")!.textContent).toBe("In sync with HelgaLeave");
  });

  it("plays alone when no Watch together is open", async () => {
    await at(`#/play/${uid(10)}`);
    const r = root();
    await boot(r, { fetch: mockFetch(routes({ "GET /watch-together": page([]) })) });
    await until(() => calls.some((c) => c.key === "POST /playback/sessions"));
    expect((r.querySelector(".pill.sync") as HTMLElement).hidden).toBe(true);
    expect(calls.find((c) => c.key === "POST /playback/sessions")!.body).not.toHaveProperty(
      "positionMs",
    );
  });

  it("names a YouTube video, which is not a catalog item", async () => {
    await at(`#/play/${uid(60)}`);
    const r = root();
    await boot(r, {
      fetch: mockFetch(
        routes({
          [`GET /items/${uid(10)}`]: undefined,
          [`GET /youtube/videos/${uid(60)}`]: {
            id: uid(60),
            libraryId: uid(5),
            channelId: uid(40),
            channelTitle: "Workbench Weekly",
            title: "The dishwasher video",
            watched: false,
            positionMs: 0,
            addedAt: ts,
          },
        }),
      ),
    });
    await until(() => r.querySelector(".ph .t"));
    expect(r.querySelector(".ph")!.textContent).toContain("The dishwasher video");
    expect(r.querySelector(".ph .sub")!.textContent).toBe("Workbench Weekly");
  });
});

describe("holdCard", () => {
  const rows = (el: HTMLElement) =>
    [...el.querySelectorAll<HTMLElement>(".row")].map(
      (r) => `${r.className}|${r.textContent}|${r.querySelector(".spin") ? "spin" : ""}`,
    );
  const hold = (id: number, ...devices: NonNullable<Together["hold"]>["devices"]) =>
    wt({ hold: { id: uid(id), positionMs: 0, devices } });
  const row = (
    name: string,
    status: NonNullable<Together["hold"]>["devices"][number]["status"],
    deviceName?: string,
  ) => ({
    accountId: uid(1),
    name,
    status,
    thisDevice: false,
    ...(deviceName ? { deviceName } : {}),
  });

  it("shows only once a hold lasts a second, a row per device with its details", () => {
    vi.useFakeTimers();
    try {
      const c = holdCard();
      c.paint(
        hold(
          1,
          row("Alex", "ready", "Living room"),
          row("Alex", "buffering", "iPad"),
          row("Sam", "opening"),
          row("Jo", "not_responding"),
        ),
      );
      expect(c.el.hidden).toBe(true);
      vi.advanceTimersByTime(999);
      expect(c.el.hidden).toBe(true);
      vi.advanceTimersByTime(1);
      expect(c.el.hidden).toBe(false);
      expect(c.el.textContent).toContain("Waiting for everyone");
      expect(c.el.textContent).toContain("Playback starts when everyone is ready.");
      expect(rows(c.el)).toEqual([
        "row|Alex · Living room(ready)|",
        "row|Alex · iPad(buffering)|spin",
        "row|Sam(opening the player)|",
        "row gone|Jo(not responding)|",
      ]);
      // A new seek keeps the card up.
      c.paint(hold(2, row("Sam", "starting")));
      expect(c.el.hidden).toBe(false);
      expect(rows(c.el)).toEqual(["row|Sam(starting the stream)|spin"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ticks everyone as all start, then fades; goes at once when cancelled; never shows for a short wait", () => {
    vi.useFakeTimers();
    try {
      const c = holdCard();
      c.paint(hold(1, row("Sam", "buffering")));
      vi.advanceTimersByTime(1000);
      c.paint(wt({ playing: true }));
      expect(c.el.hidden).toBe(false);
      expect(c.el.classList.contains("done")).toBe(true);
      expect(rows(c.el)).toEqual(["row|Sam(ready)|"]);
      vi.advanceTimersByTime(800);
      expect(c.el.hidden).toBe(true);

      c.paint(hold(2, row("Sam", "buffering")));
      vi.advanceTimersByTime(1000);
      c.paint(wt({ playing: false }));
      expect(c.el.hidden).toBe(true);

      c.paint(hold(3, row("Sam", "buffering")));
      vi.advanceTimersByTime(500);
      c.paint(wt({ playing: true }));
      vi.advanceTimersByTime(2000);
      expect(c.el.hidden).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
