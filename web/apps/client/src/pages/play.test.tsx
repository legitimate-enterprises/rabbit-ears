// The player against a mocked API: the session's start and end, its controls and menus, Up next,
// handoff from another device, and Watch Together's chip, notes and questions.
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Together } from "@rabbit-ears/core/together";
import { uid } from "@rabbit-ears/core/uid";
import { startRun } from "@rabbit-ears/core/shuffle-run";
import {
  acct,
  calls,
  item,
  json,
  me,
  none,
  page,
  renderApp,
  shell,
  ts,
  until,
} from "../test-support";

vi.mock("hls.js", () => ({
  default: class {
    static isSupported = () => true;
    static Events = { ERROR: "e", MANIFEST_PARSED: "m", LEVEL_SWITCHED: "l" };
  },
}));

const stream = (over = {}) => ({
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
  negotiated: { verdict: "direct_play", width: 1920, height: 1080, bitrate: 8e6 },
  rungs: [],
  sidecars: [],
  ...over,
});

const routes = (extra: Record<string, unknown> = {}) =>
  shell({
    [`GET /items/${uid(5)}`]: item(5, "movie"),
    "GET /media-files": page([]),
    "GET /watch-together": page([]),
    "GET /playback/sessions": page([]),
    "POST /playback/sessions": () => json(stream(), 201),
    [`PUT /playback/sessions/${uid(7)}/position`]: none,
    [`PUT /playback/sessions/${uid(7)}/throughput`]: { action: "continue", stream: stream() },
    [`DELETE /playback/sessions/${uid(7)}`]: none,
    ...extra,
  });

/** Opens path from /from, so Back returns there. */
function play(path: string, extra: Record<string, unknown> = {}, from = "/movie/x") {
  history.replaceState(null, "", from);
  history.pushState(null, "", path);
  return renderApp(path, routes(extra));
}
const go = (path: string) =>
  act(() => {
    history.pushState(null, "", path);
    dispatchEvent(new PopStateEvent("popstate"));
  });
const video = () => document.querySelector("video")!;
const count = (key: string) => calls.filter((c) => c.key === key).length;
const key = (k: string, init: KeyboardEventInit = {}, on: Element = document.body) =>
  act(
    () => void on.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...init })),
  );
const fire = (type: string) => act(() => void video().dispatchEvent(new Event(type)));
const started = () => until(() => document.querySelector(".player video"));
const opts = (menu: string) =>
  [...document.querySelectorAll(`.menu.${menu} .opt b`)].map((o) => o.textContent);

beforeEach(async () => {
  // The last test's player ends its session a moment after it unmounts.
  await new Promise((r) => setTimeout(r, 10));
  calls.length = 0;
  localStorage.clear();
  document.querySelectorAll(".toast").forEach((t) => t.remove());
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
afterEach(() => vi.useRealTimers());

describe("the session", () => {
  it("ends a session that finishes starting after the viewer has left", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    play(`/play/${uid(5)}`, {
      "POST /playback/sessions": async () => (await gate, json(stream(), 201)),
    });
    await until(() => count("POST /playback/sessions") === 1);
    go("/");
    release();
    await until(() => count(`DELETE /playback/sessions/${uid(7)}`) === 1);
  });

  it("reports the position when the page is hidden while playing, not while paused", async () => {
    play(`/play/${uid(5)}`);
    await started();
    let paused = true;
    Object.defineProperty(video(), "paused", { configurable: true, get: () => paused });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    const hide = () => act(() => void document.dispatchEvent(new Event("visibilitychange")));
    const reports = () =>
      calls.filter((c) => c.key === `PUT /playback/sessions/${uid(7)}/position`);
    hide();
    await new Promise((r) => setTimeout(r, 20));
    expect(reports()).toHaveLength(0);
    paused = false;
    hide();
    await until(() => reports().length === 1);
    expect(reports()[0].body).toMatchObject({ paused: false });
    delete (document as { visibilityState?: string }).visibilityState;
  });

  it("sends telemetry, which carries the position, only while playing", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    play(`/play/${uid(5)}`);
    await started();
    let paused = false;
    Object.defineProperty(video(), "paused", { configurable: true, get: () => paused });
    const sent = () => count(`PUT /playback/sessions/${uid(7)}/throughput`);
    const tick = async (ms: number) => {
      act(() => void vi.advanceTimersByTime(ms));
      await new Promise((r) => setTimeout(r, 20));
    };
    await tick(10_000);
    expect(sent()).toBe(1);
    paused = true;
    await tick(60_000);
    expect(sent()).toBe(1);
  });

  it("reports before playing on after a long pause, and starts an ended session again there", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let gone = false;
    let n = 7;
    play(`/play/${uid(5)}`, {
      "POST /playback/sessions": () =>
        json(
          stream(n === 7 ? {} : { sessionId: uid(n), streamUrl: "/api/v2/streams/k2/0/file" }),
          201,
        ),
      [`PUT /playback/sessions/${uid(7)}/position`]: () =>
        gone ? json({ code: "not_found", message: "gone" }, 404) : none(),
    });
    await started();
    n = 8;
    let paused = false;
    Object.defineProperty(video(), "paused", { configurable: true, get: () => paused });
    Object.defineProperty(video(), "currentTime", { configurable: true, value: 42 });
    const asked = () =>
      calls
        .filter((c) => c.key.includes("/position") || c.key.includes("POST /playback/sessions"))
        .map((c) => [c.key, c.body]);
    const pauseFor = async (ms: number) => {
      paused = true;
      fire("pause");
      vi.setSystemTime(Date.now() + ms);
      paused = false;
      fire("play");
      await new Promise((r) => setTimeout(r, 20));
    };
    await pauseFor(60_000);
    gone = true;
    await pauseFor(31 * 60_000);
    await until(() => video().getAttribute("src")?.endsWith("/k2/0/file"));
    const at = { positionMs: 42_000 };
    expect(asked()).toEqual([
      ["POST /playback/sessions", expect.anything()],
      [`PUT /playback/sessions/${uid(7)}/position`, { ...at, paused: true }],
      [`PUT /playback/sessions/${uid(7)}/position`, { ...at, paused: true }],
      [`PUT /playback/sessions/${uid(7)}/position`, { ...at, paused: false }],
      ["POST /playback/sessions", expect.objectContaining(at)],
    ]);
  });

  it("ends the session of a player left and returned to before it finished starting", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let n = 7;
    play(`/play/${uid(5)}`, {
      "POST /playback/sessions": async () => {
        const sessionId = uid(n++);
        await gate;
        return json(stream({ sessionId }), 201);
      },
      [`PUT /playback/sessions/${uid(8)}/position`]: none,
      [`DELETE /playback/sessions/${uid(8)}`]: none,
    });
    await until(() => count("POST /playback/sessions") === 1);
    go("/");
    go(`/play/${uid(5)}`);
    await until(() => count("POST /playback/sessions") === 2);
    release();
    await until(() => count(`DELETE /playback/sessions/${uid(7)}`) === 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(count(`DELETE /playback/sessions/${uid(8)}`)).toBe(0);
  });

  it("ends the session with its position on leaving, and says why one cannot start", async () => {
    play(`/play/${uid(5)}`);
    await started();
    Object.defineProperty(video(), "currentTime", { configurable: true, get: () => 40 });
    fire("timeupdate");
    go("/");
    await until(() => count(`DELETE /playback/sessions/${uid(7)}`) === 1);
    expect(calls.find((c) => c.key === `DELETE /playback/sessions/${uid(7)}`)).toMatchObject({
      query: "?positionMs=40000",
      keepalive: true,
    });
    cleanup();

    play(`/play/${uid(5)}`, {
      "POST /playback/sessions": () => json({ code: "unplayable", message: "no" }, 409),
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "No way to play this on this device.",
    );
    expect(screen.getByRole("link", { name: "Home" }).getAttribute("href")).toBe("/");
  });

  it("starts the session once under StrictMode's rehearsal", async () => {
    play(`/play/${uid(5)}`);
    await started();
    await new Promise((r) => setTimeout(r, 30));
    expect(count("POST /playback/sessions")).toBe(1);
    expect(count(`DELETE /playback/sessions/${uid(7)}`)).toBe(0);
  });
});

describe("controls", () => {
  // The movie's largest file is another cut; file 9 is the one in play.
  const sub = (id: number, title: string) => ({
    id: uid(id),
    kind: "subtitle",
    title,
    forced: false,
  });
  const subtitled = async (path: string, sidecars: unknown[] = [], who: unknown = me(1)) => {
    play(path, {
      "GET /me": who,
      "GET /media-files": page([
        { id: uid(8), durationMs: 200_000, chapters: [], tracks: [sub(30, "Commentary")] },
        { id: uid(9), durationMs: 120_000, chapters: [], tracks: [sub(31, "English")] },
      ]),
      "POST /playback/sessions": () => json(stream({ mediaFileId: uid(9), sidecars }), 201),
      [`PUT /playback/sessions/${uid(7)}/tracks`]: {
        action: "continue",
        stream: stream({ mediaFileId: uid(9), sidecars }),
      },
    });
    await until(() => document.querySelector(".menu.subs"));
  };

  it("lists the subtitles and the length of the file in play", async () => {
    await subtitled(`/play/${uid(5)}`);
    expect(opts("subs")).toEqual(["Off", "Forced only", "English"]);
    fire("timeupdate");
    await until(() => document.querySelector(".seek")!.getAttribute("aria-valuemax") === "120");
  });

  it("starts at the volume this device last chose and remembers a new one", async () => {
    localStorage.setItem("rabbit-ears.volume", "0.3");
    await subtitled(`/play/${uid(5)}`);
    expect(video().volume).toBe(0.3);
    const vol = screen.getByRole("slider", { name: "Volume" }) as HTMLInputElement;
    await until(() => vol.value === "0.3");
    fireEvent.change(vol, { target: { value: "0.65" } });
    await until(() => localStorage.getItem("rabbit-ears.volume") === "0.65");
  });

  it("checks the full subtitle the server started with for the profile's language", async () => {
    // jsdom has no TextTrack.
    const modes = new WeakMap<HTMLTrackElement, { mode: string }>();
    Object.defineProperty(HTMLTrackElement.prototype, "track", {
      configurable: true,
      get(this: HTMLTrackElement) {
        if (!modes.has(this)) modes.set(this, { mode: "disabled" });
        return modes.get(this);
      },
    });
    try {
      await subtitled(`/play/${uid(5)}`, [
        { trackId: uid(31), format: "webvtt", forced: false, language: "eng", url: "/s/31.vtt" },
      ]);
      const checked = () =>
        document.querySelector(".menu.subs .opt[aria-checked=true] b")?.textContent;
      expect(checked()).toBe("English");
      await until(
        () => document.querySelector<HTMLTrackElement>("video track")?.track.mode === "showing",
      );
    } finally {
      Reflect.deleteProperty(HTMLTrackElement.prototype, "track");
    }
  });

  it("plays a file's audio in the profile's language where the browser lists its tracks", async () => {
    const tracks = [
      { language: "en", enabled: true },
      { language: "fr", enabled: false },
    ];
    Object.defineProperty(HTMLMediaElement.prototype, "audioTracks", {
      configurable: true,
      get: () => tracks,
    });
    try {
      const fr = acct(1, "Helga", "adult", { audioLanguage: "fra" });
      await subtitled(`/play/${uid(5)}`, [], { ...me(1), profiles: [fr] });
      await until(() => video().getAttribute("src"));
      fire("loadedmetadata");
      expect(tracks.map((t) => t.enabled)).toEqual([false, true]);
    } finally {
      Reflect.deleteProperty(HTMLMediaElement.prototype, "audioTracks");
    }
  });

  it("keeps the audio track chosen at the start when a subtitle is picked", async () => {
    await subtitled(`/play/${uid(5)}?audio=${uid(12)}`);
    const english = [...document.querySelectorAll<HTMLElement>(".menu.subs .opt")].find(
      (o) => o.textContent === "English",
    )!;
    act(() => english.click());
    await until(() => count(`PUT /playback/sessions/${uid(7)}/tracks`) === 1);
    expect(calls.find((c) => c.key === `PUT /playback/sessions/${uid(7)}/tracks`)!.body).toEqual({
      audioTrackId: uid(12),
      subtitleTrackId: uid(31),
    });
  });

  it("loads the stream and subtitles from the server's origin, leaving out any off it", async () => {
    const fetched = vi.spyOn(globalThis, "fetch");
    // jsdom has no TextTrack, which the player shows or hides each subtitle by.
    Object.defineProperty(HTMLTrackElement.prototype, "track", {
      configurable: true,
      get(this: HTMLTrackElement & { t?: object }) {
        return (this.t ??= {});
      },
    });
    try {
      await subtitled(`/play/${uid(5)}`, [
        { trackId: uid(31), format: "webvtt", forced: false, language: "eng", url: "/s/31.vtt" },
        { trackId: uid(32), format: "webvtt", forced: true, url: "https://evil.com/32.vtt" },
        { trackId: uid(33), format: "srt", forced: false, url: "//evil.com/33.srt" },
      ]);
      await until(() => document.querySelector("video track"));
      expect(video().getAttribute("src")).toBe(`${location.origin}/api/v2/streams/k/0/file`);
      expect(
        [...document.querySelectorAll("video track")].map((t) => t.getAttribute("src")),
      ).toEqual([`${location.origin}/s/31.vtt`]);
      expect(fetched.mock.calls.map(([r]) => String(r instanceof Request ? r.url : r))).not.toEqual(
        expect.arrayContaining([expect.stringContaining("evil.com")]),
      );
    } finally {
      fetched.mockRestore();
      delete (HTMLTrackElement.prototype as { track?: unknown }).track;
    }
  });

  it.each(["https://evil.com/api/v2/streams/k/0/file", "//evil.com/s", "/\\evil.com/s"])(
    "plays nothing from a stream at %s and says it cannot play",
    async (streamUrl) => {
      play(`/play/${uid(5)}`, {
        "POST /playback/sessions": () => json(stream({ streamUrl }), 201),
      });
      expect(await screen.findByText("No way to play this on this device.")).toBeTruthy();
      expect(video().getAttribute("src")).toBeNull();
    },
  );

  it("moves to the next subtitles with C, and Escape leaves the player", async () => {
    await subtitled(`/play/${uid(5)}`);
    const checked = () =>
      document.querySelector(".menu.subs .opt[aria-checked=true] b")?.textContent;
    expect(checked()).toBe("Forced only");
    key("c");
    await until(() => checked() === "English");
    await until(() => count(`PUT /playback/sessions/${uid(7)}/tracks`) === 1);
    expect(
      calls.find((c) => c.key === `PUT /playback/sessions/${uid(7)}/tracks`)!.body,
    ).toMatchObject({ subtitleTrackId: uid(31) });
    key("Escape");
    await until(() => location.pathname === "/movie/x");
  });

  const skipping = async (profile: object) => {
    play(`/play/${uid(5)}`, {
      "GET /me": { ...me(1), profiles: [acct(1, "Helga", "adult", profile)] },
    });
    await started();
    let now = 100;
    Object.defineProperty(video(), "currentTime", {
      configurable: true,
      get: () => now,
      set: (v) => (now = v),
    });
    Object.defineProperty(video(), "duration", { configurable: true, get: () => 1000 });
    return () => now;
  };

  it("jumps by the profile's amounts, forward and back each its own, on the bar too", async () => {
    const at = await skipping({ skipForwardSeconds: 30, skipBackSeconds: 20 });
    await until(() => screen.queryByRole("button", { name: "Forward 30 seconds" }));
    act(() => screen.getByRole("button", { name: "Forward 30 seconds" }).click());
    expect(at()).toBe(130);
    act(() => screen.getByRole("button", { name: "Back 20 seconds" }).click());
    expect(at()).toBe(110);
    key("ArrowRight");
    expect(at()).toBe(140);
    key("ArrowLeft");
    expect(at()).toBe(120);
    const bar = document.querySelector(".seek")!;
    key("ArrowRight", {}, bar);
    expect(at()).toBe(150);
    key("ArrowLeft", {}, bar);
    expect(at()).toBe(130);
  });

  it("jumps 10 seconds each way for a profile that never chose, and 30 with Shift", async () => {
    const at = await skipping({});
    await until(() => screen.queryByRole("button", { name: "Forward 10 seconds" }));
    key("ArrowRight", { shiftKey: true });
    expect(at()).toBe(130);
    key("ArrowLeft", { shiftKey: true });
    expect(at()).toBe(100);
    key("ArrowLeft");
    expect(at()).toBe(90);
  });

  it("starts fading the controls after 2 s idle, but not while paused or a menu is open", async () => {
    play(`/play/${uid(5)}`);
    await started();
    const player = document.querySelector(".player")!;
    let paused = false;
    Object.defineProperty(video(), "paused", { configurable: true, get: () => paused });
    await until(() => screen.queryByRole("button", { name: "Subtitles" }));
    const idle = () => player.classList.contains("idle");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const move = () => act(() => void player.dispatchEvent(new Event("pointermove")));
    const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
    move();
    wait(1999);
    expect(idle()).toBe(false);
    wait(1);
    expect(idle()).toBe(true);
    move();
    expect(idle()).toBe(false);
    paused = true;
    move();
    wait(5000);
    expect(idle()).toBe(false);
    paused = false;
    act(() => screen.getByRole("button", { name: "Subtitles" }).click());
    move();
    wait(5000);
    expect(idle()).toBe(false);
  });
});

describe("chapters", () => {
  const chapter = (n: number, startMs: number, endMs: number, title?: string) => ({
    id: uid(40 + n),
    startMs,
    endMs,
    ...(title ? { title } : {}),
  });
  // The file in play runs 1000 s: Opening, an untitled second chapter, Ending.
  const three = [
    chapter(0, 0, 100_000, "Opening"),
    chapter(1, 100_000, 400_000),
    chapter(2, 400_000, 1_000_000, "Ending"),
  ];
  const playing = async (chapters: unknown[]) => {
    play(`/play/${uid(5)}`, {
      "GET /media-files": page([{ id: uid(9), durationMs: 1_000_000, chapters, tracks: [] }]),
      "POST /playback/sessions": () => json(stream({ mediaFileId: uid(9) }), 201),
    });
    await started();
    let now = 150;
    // As a browser does, a seek repaints the controls.
    Object.defineProperty(video(), "currentTime", {
      configurable: true,
      get: () => now,
      set: (v) => ((now = v), video().dispatchEvent(new Event("timeupdate"))),
    });
    Object.defineProperty(video(), "duration", { configurable: true, get: () => 1000 });
    fire("timeupdate");
    const line = () => document.querySelector<HTMLElement>(".chs .chn");
    await until(() => line()?.textContent === "2Chapter 2");
    const step = (label: string) => screen.getByRole("button", { name: label });
    return {
      at: () => now,
      seekTo: (s: number) => act(() => void (video().currentTime = s)),
      step,
      line,
    };
  };

  it("leaves a gap at each chapter start, names the one in play and steps by them", async () => {
    const p = await playing(three);
    expect(
      [...document.querySelectorAll<HTMLElement>(".seek .gap")].map((g) => g.style.left),
    ).toEqual(["10%", "40%"]);
    act(() => p.step("Next chapter").click());
    expect(p.at()).toBe(400);
    await until(() => p.line()!.textContent === "3Ending");
    expect(p.step("Next chapter").getAttribute("aria-disabled")).toBe("true");
    act(() => p.step("Previous chapter").click());
    expect(p.at()).toBe(100);
    act(() => p.step("Previous chapter").click());
    expect(p.at()).toBe(0);
    await until(() => p.step("Previous chapter").getAttribute("aria-disabled") === "true");
    key("ArrowRight", { shiftKey: true });
    expect(p.at()).toBe(100);
  });

  it("lists every chapter from the chapter line and plays from the one chosen", async () => {
    const p = await playing(three);
    const list = document.querySelector<HTMLElement>(".menu.chapters")!;
    expect(p.line()!.getAttribute("aria-label")).toBe("Chapters: 2 Chapter 2");
    expect(list.hidden).toBe(true);
    act(() => p.line()!.click());
    expect([list.hidden, p.line()!.getAttribute("aria-expanded")]).toEqual([false, "true"]);
    expect([...list.querySelectorAll(".opt")].map((o) => o.textContent)).toEqual([
      "1Opening0:00",
      "2Chapter 21:40",
      "3Ending6:40",
    ]);
    await until(() => document.activeElement === list.querySelector(".opt[aria-checked=true]"));
    key("ArrowDown", {}, document.activeElement!);
    expect(document.activeElement!.textContent).toBe("3Ending6:40");
    act(() =>
      [...list.querySelectorAll<HTMLElement>(".opt")]
        .find((o) => o.textContent?.includes("Opening"))!
        .click(),
    );
    expect(p.at()).toBe(0);
    expect(list.hidden).toBe(true);
    await until(() => document.activeElement === p.line());
  });

  it("names the chapter under the pointer on a card without frames", async () => {
    await playing(three);
    const bar = document.querySelector<HTMLElement>(".seek")!;
    bar.getBoundingClientRect = () => ({ left: 0, width: 1000 }) as DOMRect;
    act(() => void bar.dispatchEvent(new MouseEvent("pointermove", { clientX: 250 })));
    const pv = document.querySelector<HTMLElement>(".pv")!;
    expect(pv.hidden).toBe(false);
    expect(pv.querySelector("img")!.hidden).toBe(true);
    expect(pv.textContent).toBe("4:10Chapter 2");
    const seg = document.querySelector<HTMLElement>(".seek .seg")!;
    expect([seg.hidden, seg.style.left, seg.style.width]).toEqual([false, "10%", "30%"]);
    act(() => void bar.dispatchEvent(new MouseEvent("pointerleave")));
    expect([pv.hidden, seg.hidden]).toEqual([true, true]);
  });
});

describe("what comes next", () => {
  const upNext = (title = "T22", extra = {}) => ({
    [`GET /profiles/${uid(1)}/up-next/${uid(5)}`]: {
      itemId: uid(22),
      kind: "movie",
      title,
      ...extra,
    },
  });

  it("counts down to the next title, and leaving cancels it", async () => {
    play(`/play/${uid(5)}`, upNext());
    await until(() => screen.queryByRole("button", { name: "Next" }));
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    fire("ended");
    expect(document.querySelector(".upnext")!.textContent).toContain("Next up: T22 in 10s");
    go("/");
    // The player's teardown runs a moment after it unmounts.
    await new Promise((r) => setTimeout(r, 0));
    act(() => void vi.advanceTimersByTime(11_000));
    expect(location.pathname).toBe("/");
  });

  it("plays a playlist row, reads only its own row, and goes to the next row when it ends", async () => {
    play(`/play/${uid(5)}?playlist=${uid(9)}&n=1`, {
      ...upNext("T22", { index: 2 }),
      [`GET /profiles/${uid(1)}/playlists/${uid(9)}/play-order`]: page([
        { entryId: uid(1), itemId: uid(5), kind: "movie", item: item(5, "movie") },
      ]),
      [`GET /profiles/${uid(1)}/playlists/${uid(9)}`]: { name: "Binge", itemCount: 4 },
    });
    await until(() => screen.queryByRole("button", { name: "Next" }));
    expect(calls.find((c) => c.key === "POST /playback/sessions")!.body).toMatchObject({
      itemId: uid(5),
      playlistId: uid(9),
      index: 1,
    });
    const reads = calls.filter(
      (c) => c.key === `GET /profiles/${uid(1)}/playlists/${uid(9)}/play-order`,
    );
    expect(reads.map((c) => new URLSearchParams(c.query).toString())).toEqual(["limit=1&offset=1"]);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    fire("ended");
    expect(document.querySelector(".upnext")!.textContent).toBe(
      "Next up: T22 in 10s3 of 4 in BingePlay nowCancelAutoplay",
    );
    act(() => void vi.advanceTimersByTime(11_000));
    expect(location.pathname + location.search).toBe(`/play/${uid(22)}?playlist=${uid(9)}&n=2`);
  });

  it("waits for Play now with Autoplay off, and its checkbox turns Autoplay on", async () => {
    const off = me(1);
    off.profiles[0] = { ...off.profiles[0], autoplay: false } as (typeof off.profiles)[0];
    play(`/play/${uid(5)}`, {
      "GET /me": off,
      ...upNext(),
      [`PUT /profiles/${uid(1)}/preferences`]: (b: unknown) => b,
    });
    await until(() => screen.queryByRole("button", { name: "Next" }));
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    fire("ended");
    const card = document.querySelector(".upnext")!;
    expect(card.textContent).toContain("Next up: T22");
    expect(card.textContent).not.toContain(" in 10s");
    act(() => void vi.advanceTimersByTime(11_000));
    expect(location.pathname).toBe(`/play/${uid(5)}`);
    act(() =>
      within(card as HTMLElement)
        .getByRole("checkbox")
        .click(),
    );
    expect(card.textContent).toContain("Next up: T22 in 10s");
    act(() => void vi.advanceTimersByTime(11_000));
    expect(location.pathname).toBe(`/play/${uid(22)}`);
    vi.useRealTimers();
    await until(() => count(`PUT /profiles/${uid(1)}/preferences`) === 1);
    expect(calls.find((c) => c.key === `PUT /profiles/${uid(1)}/preferences`)!.body).toEqual({
      autoplay: true,
    });
  });

  it("closes back to where it was opened with nothing next, and on Cancel", async () => {
    play(`/play/${uid(5)}`);
    await started();
    await until(() => calls.some((c) => c.key.startsWith("GET /profiles/")));
    await new Promise((r) => setTimeout(r, 20));
    fire("ended");
    await until(() => location.pathname === "/movie/x");
    cleanup();

    play(`/play/${uid(5)}`, upNext());
    await until(() => screen.queryByRole("button", { name: "Next" }));
    fire("ended");
    act(() => screen.getByRole("button", { name: "Cancel" }).click());
    await until(() => location.pathname === "/movie/x");
  });

  it("follows a shuffle's run from the start of each title, never asking the server", async () => {
    const href = startRun([
      { id: uid(5), title: "T5" },
      { id: uid(6), title: "T6" },
    ])!;
    const first = href.includes(uid(5)) ? uid(5) : uid(6);
    play(href, { [`GET /items/${uid(6)}`]: item(6, "movie") });
    await until(() => screen.queryByRole("button", { name: "Next" }));
    expect(calls.find((c) => c.key === "POST /playback/sessions")!.body).toMatchObject({
      itemId: first,
      positionMs: 0,
    });
    expect(calls.filter((c) => c.key.includes("/up-next/"))).toEqual([]);
  });

  it("names an episode by its own show and a YouTube video by its channel", async () => {
    play(`/play/${uid(22)}`, {
      [`GET /items/${uid(22)}`]: item(22, "episode", {
        parentId: uid(11),
        seasonNumber: 1,
        episodeNumber: 2,
      }),
      [`GET /items/${uid(11)}`]: item(11, "season", { parentId: uid(10) }),
      [`GET /items/${uid(10)}`]: item(10, "show", {
        metadata: { status: "matched", title: "Severance" },
      }),
    });
    await started();
    expect(document.querySelector(".ph .t")!.textContent).toBe("Severance");
    expect(document.querySelector(".ph .sub")!.textContent).toBe("S1 E2 - T22");
    cleanup();

    play(`/play/${uid(60)}`, {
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
    });
    await until(() => document.querySelector(".ph .t")?.textContent === "The dishwasher video");
    expect(document.querySelector(".ph .sub")!.textContent).toBe("Workbench Weekly");
  });
});

describe("handoff", () => {
  const there = {
    id: uid(70),
    itemId: uid(5),
    deviceId: uid(2),
    deviceName: "Living Room",
    platform: "roku",
    thisDevice: false,
    positionMs: 2_472_000,
    modifiedAt: ts,
  };
  const prompt = () => document.querySelector<HTMLElement>(".dialog");
  const press = (label: string) =>
    act(() => within(prompt()!).getByRole("button", { name: label }).click());

  it("asks first, and Move here takes it over where it is", async () => {
    play(`/play/${uid(5)}`, {
      "GET /playback/sessions": page([there]),
      [`POST /playback/sessions/${uid(70)}/move`]: () => json({ ...there, endedAt: ts }, 200),
    });
    await until(prompt);
    expect(prompt()!.querySelector("h1")!.textContent).toBe("Playing on Living Room at 41:12");
    expect([...prompt()!.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Move here",
      "Watch Together",
      "Cancel",
    ]);
    expect(document.activeElement!.textContent).toBe("Move here");
    expect(count("POST /playback/sessions")).toBe(0);
    press("Move here");
    await until(() => count("POST /playback/sessions") === 1);
    expect(calls.find((c) => c.key === "POST /playback/sessions")!.body).toMatchObject({
      positionMs: 2_472_000,
    });
    expect(prompt()).toBeNull();
  });

  it("Cancel plays nothing and leaves; Watch Together opens one from the other session", async () => {
    play(`/play/${uid(5)}`, { "GET /playback/sessions": page([there]) });
    await until(prompt);
    press("Cancel");
    await until(() => location.pathname === "/movie/x");
    expect(count("POST /playback/sessions")).toBe(0);
    cleanup();

    play(`/play/${uid(5)}`, {
      "GET /playback/sessions": page([there]),
      "POST /watch-together": () => json({}, 201),
    });
    await until(prompt);
    press("Watch Together");
    await until(() => count("POST /playback/sessions") === 1);
    expect(calls.find((c) => c.key === "POST /watch-together")!.body).toEqual({
      itemId: uid(5),
      fromSessionId: uid(70),
    });
  });

  it("does not ask about this device's own session, nor with a position given", async () => {
    play(`/play/${uid(5)}`, { "GET /playback/sessions": page([{ ...there, thisDevice: true }]) });
    await until(() => count("POST /playback/sessions") === 1);
    expect(prompt()).toBeNull();
    cleanup();
    await new Promise((r) => setTimeout(r, 10));
    calls.length = 0;
    play(`/play/${uid(5)}?pos=0`, { "GET /playback/sessions": page([there]) });
    await until(() => count("POST /playback/sessions") === 1);
    expect(count("GET /playback/sessions")).toBe(0);
  });
});

describe("live events", () => {
  function events() {
    let waiting: ((r: unknown) => void) | undefined;
    let n = 0;
    return {
      route: (_b: unknown, url: URL) =>
        url.searchParams.has("after")
          ? new Promise((done) => (waiting = done))
          : { cursor: "c0", resync: false, events: [] },
      say: async (evs: object[]) => {
        await until(() => waiting);
        const done = waiting!;
        waiting = undefined;
        done({ cursor: `c${++n}`, resync: false, events: evs });
      },
    };
  }

  it("closes with Moved to the device that took its session over", async () => {
    const s = events();
    play(`/play/${uid(5)}`, {
      "GET /events": s.route,
      [`GET /playback/sessions/${uid(7)}`]: {
        id: uid(7),
        itemId: uid(5),
        deviceId: uid(1),
        deviceName: "Den",
        platform: "web",
        thisDevice: true,
        positionMs: 0,
        modifiedAt: ts,
        movedToDeviceName: "Kitchen iPad",
      },
    });
    await started();
    await s.say([{ kind: "playback", change: "moved", sessionId: uid(99) }]);
    await s.say([{ kind: "playback", change: "moved", sessionId: uid(7) }]);
    await until(() => document.querySelector(".toast")?.textContent === "Moved to Kitchen iPad");
    await until(() => location.pathname === "/movie/x");
    expect(count(`GET /playback/sessions/${uid(99)}`)).toBe(0);
  });

  it("joins the Watch Together another device opened from its session, and starts over", async () => {
    const s = events();
    play(`/play/${uid(5)}`, {
      "GET /events": s.route,
      [`POST /watch-together/${uid(3)}/join`]: () => json({}, 200),
      [`PUT /watch-together/${uid(3)}/state`]: () => json({}, 200),
    });
    await started();
    await s.say([{ kind: "watch_together", change: "opened", watchTogetherId: uid(2) }]);
    await s.say([
      { kind: "watch_together", change: "opened", watchTogetherId: uid(3), sessionId: uid(7) },
    ]);
    await until(() => count(`PUT /watch-together/${uid(3)}/state`) === 1);
    expect(count(`POST /watch-together/${uid(2)}/join`)).toBe(0);
    expect(calls.find((c) => c.key === `PUT /watch-together/${uid(3)}/state`)!.body).toMatchObject({
      playing: true,
    });
    await until(() => count("POST /playback/sessions") === 2);
  });
});

describe("Watch Together", () => {
  const member = (id: number, name: string, extra = {}) => ({
    accountId: uid(id),
    name,
    role: "guest" as const,
    deviceName: "Apple TV",
    platform: "tvos" as const,
    present: true,
    joinedAt: ts,
    ...extra,
  });
  const ME = member(1, "Helga", { thisDevice: true });
  const BEA = member(5, "Bea");
  const JASON = member(2, "Jason");
  const wt = (extra: Partial<Together> = {}): Together =>
    ({
      id: uid(3),
      itemId: uid(5),
      kind: "movie",
      title: "Dune",
      status: "joined",
      started: false,
      members: [BEA, ME],
      joinBy: ts,
      joinMsLeft: 0,
      playing: false,
      positionMs: 0,
      version: 1,
      serverTime: ts,
      openedAt: ts,
      serverTimeMs: Date.now(),
      effectiveAtMs: Date.now(),
      effectivePositionMs: extra.positionMs ?? 0,
      ...extra,
    }) as Together;
  const chip = () => document.querySelector<HTMLElement>(".pill.sync")!;
  const note = () => document.querySelector<HTMLElement>(".pnote")!;
  const deletes = () => calls.filter((c) => c.key === `DELETE /watch-together/${uid(3)}`);
  const prompt = () => document.querySelector<HTMLElement>(".dialog");
  const open = async (state: () => unknown, extra: Record<string, unknown> = {}) => {
    play(`/play/${uid(5)}`, {
      "GET /watch-together": () => page([state()]),
      [`GET /watch-together/${uid(3)}`]: state,
      [`DELETE /watch-together/${uid(3)}`]: none,
      ...extra,
    });
    await until(() => document.querySelector(".pill.sync:not([hidden])"));
  };

  it("starts at the shared position, names the others and who paused, and Leave plays on alone", async () => {
    const shared = wt({
      members: [BEA, ME, JASON],
      positionMs: 72_000,
      pausedById: uid(5),
      pausedByName: "Bea",
      version: 3,
    });
    await open(() => shared);
    expect(calls.find((c) => c.key === "POST /playback/sessions")!.body).toMatchObject({
      positionMs: 72_000,
    });
    expect(chip().textContent).toBe("In sync with Bea and JasonLeave");
    expect(note().textContent).toBe("Bea paused");
    expect(note().hidden).toBe(false);
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    act(() => chip().querySelector<HTMLElement>(".leave")!.click());
    await until(() => deletes().length === 1);
    expect(deletes()[0].query).toBe("?scope=self");
    expect(chip().hidden).toBe(true);
    // Alone and out of it, Back asks nothing and leaves nothing more.
    act(() => screen.getByRole("button", { name: "Back" }).click());
    await until(() => location.pathname === "/movie/x");
    expect(prompt()).toBeNull();
    expect(deletes().length).toBe(1);
  });

  it("reads Watch Together alone, and Back leaves it on this device with no question", async () => {
    await open(() => wt({ status: "waiting", members: [ME] }));
    expect(chip().textContent).toBe("Watch TogetherLeave");
    act(() => screen.getByRole("button", { name: "Back" }).click());
    await until(() => location.pathname === "/movie/x");
    expect(prompt()).toBeNull();
    await until(() => deletes().length === 1);
    expect(deletes()[0]).toMatchObject({ query: "?scope=self", keepalive: true });
  });

  it("tells who left while it plays on with the rest, and closes when one ends it for all", async () => {
    let shared = wt({ members: [BEA, ME, JASON], pausedById: uid(1), pausedByName: "Helga" });
    await open(() => shared);
    expect(note().hidden).toBe(true);
    shared = wt({ members: [BEA, ME], version: 4 });
    await until(() => note().textContent === "Jason left", 4000);
    expect(chip().textContent).toBe("In sync with BeaLeave");
    shared = wt({ status: "ended", endedById: uid(5), endedByName: "Bea", version: 5 });
    await until(() => location.pathname === "/movie/x", 4000);
    await until(() => document.querySelector(".toast")?.textContent === "Bea ended Watch Together");
    expect(deletes().length).toBe(0);
  });

  it("asks before Back while others watch: Escape keeps watching, End for all ends it", async () => {
    await open(() => wt({ members: [BEA, ME, JASON] }));
    act(() => screen.getByRole("button", { name: "Back" }).click());
    await until(prompt);
    expect(prompt()!.querySelector("h1")!.textContent).toBe("Leaving the player");
    expect(prompt()!.querySelector("p")!.textContent).toBe(
      "Bea and Jason are still watching Dune.",
    );
    expect([...prompt()!.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Keep watching",
      "Leave Watch Together",
      "End for all",
    ]);
    expect(document.activeElement!.textContent).toBe("Keep watching");
    key("Escape", {}, document.activeElement!);
    await until(() => !prompt());
    expect(location.pathname).toBe(`/play/${uid(5)}`);

    key("Escape");
    await until(prompt);
    act(() => within(prompt()!).getByRole("button", { name: "End for all" }).click());
    await until(() => location.pathname === "/movie/x");
    await until(() => deletes().length === 1);
    expect(deletes()[0].query).toBe("?scope=everyone");
  });

  it("leaves at the end of the title and closes with no question", async () => {
    await open(() => wt({ playing: true, started: true }));
    fire("ended");
    await until(() => location.pathname === "/movie/x");
    expect(prompt()).toBeNull();
    await until(() => deletes().length === 1);
    expect(deletes()[0].query).toBe("?scope=self");
  });

  it("starts a session ended in a long pause again, and the viewer's play still reaches the others", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let n = 7;
    await open(() => wt({ members: [BEA, ME] }), {
      "POST /playback/sessions": () =>
        json(
          stream(n === 7 ? {} : { sessionId: uid(n), streamUrl: "/api/v2/streams/k2/0/file" }),
          201,
        ),
      [`PUT /watch-together/${uid(3)}/state`]: () => wt({ members: [BEA, ME], version: 2 }),
      [`PUT /playback/sessions/${uid(7)}/position`]: () =>
        json({ code: "not_found", message: "gone" }, 404),
    });
    n = 8;
    let paused = true;
    Object.defineProperty(video(), "paused", { configurable: true, get: () => paused });
    HTMLMediaElement.prototype.play = async function (this: HTMLMediaElement) {
      paused = false;
      this.dispatchEvent(new Event("play"));
    };
    HTMLMediaElement.prototype.pause = () => void (paused = true);
    vi.setSystemTime(Date.now() + 31 * 60_000);
    act(() => screen.getByRole("button", { name: "Play" }).click());
    await until(() => count(`PUT /watch-together/${uid(3)}/state`) === 1);
    const keys = calls.map((c) => c.key);
    expect(keys.indexOf(`PUT /watch-together/${uid(3)}/state`)).toBeGreaterThan(
      keys.lastIndexOf("POST /playback/sessions"),
    );
    expect(count("POST /playback/sessions")).toBe(2);
    expect(video().getAttribute("src")).toMatch(/\/k2\/0\/file$/);
  });

  it("checks before a start the others asked for after a long pause, and keeps the sound on", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let shared = wt({ members: [BEA, ME] });
    let n = 7;
    await open(() => shared, {
      "POST /playback/sessions": () => json(stream({ sessionId: uid(n) }), 201),
      [`PUT /playback/sessions/${uid(7)}/position`]: () =>
        json({ code: "not_found", message: "gone" }, 404),
    });
    n = 8;
    let paused = true;
    Object.defineProperty(video(), "paused", { configurable: true, get: () => paused });
    Object.defineProperty(video(), "readyState", { configurable: true, value: 4 });
    // A pause before a start settles rejects it, as browsers do.
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      paused = false;
      this.dispatchEvent(new Event("play"));
      return paused ? Promise.reject(new DOMException("", "AbortError")) : Promise.resolve();
    };
    HTMLMediaElement.prototype.pause = () => void (paused = true);
    vi.setSystemTime(Date.now() + 31 * 60_000);
    shared = wt({ members: [BEA, ME], playing: true, started: true, version: 2 });
    await until(() => count("POST /playback/sessions") === 2, 4000);
    await until(() => !paused);
    expect(video().muted).toBe(false);
  });

  it("plays alone when no Watch Together is open", async () => {
    play(`/play/${uid(5)}`);
    await started();
    expect(chip().hidden).toBe(true);
    expect(calls.find((c) => c.key === "POST /playback/sessions")!.body).not.toHaveProperty(
      "positionMs",
    );
  });
});
