import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApi, type Schemas } from "@rabbit-ears/core";
import { calls, json, mockFetch, until } from "@rabbit-ears/core/test-support";
import { uid } from "@rabbit-ears/core/uid";
import type { Handover, Output, RemoteHooks } from "../remote-output";
import { castPossible, castSdk, chromecast, type CastSdk } from "./chromecast";
import { CAST_APP_ID, CAST_DRIFT_MS, NS } from "./sender";

type Stream = Schemas["PlaybackStream"];

const castStream = (o: Partial<Stream> = {}): Stream => ({
  sessionId: uid(8),
  mediaFileId: uid(6),
  entry: {
    position: 0,
    verdict: "remux",
    videoAction: "copy",
    audioAction: "copy",
    subtitleAction: "none",
    bad: false,
  },
  streamUrl: "/api/v2/streams/k1/0/master.m3u8",
  streamKey: "k1",
  streamKind: "hls",
  positionMs: 61_000,
  negotiated: { verdict: "remux", width: 1920, height: 1080, bitrate: 8_000_000 },
  rungs: [],
  sidecars: [
    { trackId: uid(20), format: "webvtt", forced: true, url: "/api/v2/subs/f.vtt" },
    { trackId: uid(21), format: "webvtt", forced: false, url: "/api/v2/subs/e.vtt" },
  ],
  ...o,
});

const snapshot = {
  decoder: {
    protocols: ["http", "hls"],
    containers: ["mp4"],
    videoCodecs: [],
    audioCodecs: ["aac"],
    subtitleFormats: ["webvtt"],
  },
  display: { width: 1920, height: 1080, refreshRate: 60, hdrFormats: [] },
  audioRoute: { channels: 2, passthroughCodecs: [] },
  network: { discoveredLocally: false, metered: false, lowData: false, vpn: false, auto: true },
};

/** The Cast sender SDK as the output sees it: one context, one receiver, one remote player. */
function fakeSdk(o: { answers?: boolean } = {}) {
  const on: Record<string, (e: { sessionState?: string }) => void> = {};
  const changes: Record<string, () => void> = {};
  const listeners: ((ns: string, msg: string) => void)[] = [];
  const say = (msg: object) => listeners.forEach((l) => l(NS, JSON.stringify(msg)));
  const player = {
    isConnected: false,
    isPaused: true,
    currentTime: 0,
    duration: 0,
    volumeLevel: 1,
    isMuted: false,
  };
  const change = (p: Partial<typeof player>) => {
    Object.assign(player, p);
    changes.anyChanged?.();
  };
  const controller = {
    addEventListener: (t: string, fn: () => void) => void (changes[t] = fn),
    removeEventListener: (t: string) => void delete changes[t],
    playOrPause: vi.fn(),
    seek: vi.fn(),
    setVolumeLevel: vi.fn(),
    muteOrUnmute: vi.fn(),
    stop: vi.fn(),
  };
  const editTracksInfo = vi.fn((_req: object, done: () => void) => done());
  const session = {
    sendMessage: vi.fn(async (_ns: string, msg: { type: string }) => {
      if (o.answers !== false && msg.type === "getCapabilities")
        say({ type: "capabilities", snapshot });
    }),
    addMessageListener: (_ns: string, fn: (ns: string, msg: string) => void) =>
      void listeners.push(fn),
    removeMessageListener: (_ns: string, fn: (ns: string, msg: string) => void) =>
      void listeners.splice(listeners.indexOf(fn), 1),
    loadMedia: vi.fn<(req: object) => Promise<unknown>>(async () => undefined),
    getMediaSession: () => ({ editTracksInfo }),
    endSession: vi.fn<(stop: boolean) => void>(() => {
      current = null;
      on.sessionstatechanged?.({ sessionState: "SESSION_ENDED" });
    }),
  };
  let current: typeof session | null = null;
  const context = {
    addEventListener: (t: string, fn: (e: { sessionState?: string }) => void) => void (on[t] = fn),
    removeEventListener: (t: string) => void delete on[t],
    setOptions: () => {},
    getCurrentSession: () => current,
    requestSession: vi.fn(async () => {
      current = session;
      on.sessionstatechanged?.({ sessionState: "SESSION_STARTED" });
    }),
  };
  const sdk: CastSdk = {
    framework: {
      CastContext: { getInstance: () => context },
      RemotePlayer: function () {
        return player;
      } as unknown as CastSdk["framework"]["RemotePlayer"],
      RemotePlayerController: function () {
        return controller;
      } as unknown as CastSdk["framework"]["RemotePlayerController"],
      CastContextEventType: { SESSION_STATE_CHANGED: "sessionstatechanged" },
      SessionState: { SESSION_STARTED: "SESSION_STARTED", SESSION_ENDED: "SESSION_ENDED" },
      RemotePlayerEventType: { ANY_CHANGE: "anyChanged" },
    },
    media: {
      MediaInfo: class {
        streamType?: string;
        constructor(
          public contentId: string,
          public contentType: string,
        ) {}
      },
      LoadRequest: class {
        customData?: unknown;
        constructor(public media: unknown) {}
      },
      GenericMediaMetadata: class {},
      EditTracksInfoRequest: class {
        constructor(public activeTrackIds: number[]) {}
      },
    },
  };
  return {
    sdk,
    session,
    context,
    controller,
    player,
    editTracksInfo,
    on,
    say,
    change,
    connect: () => void (current = session),
  };
}

function setup(o: { answers?: boolean; start?: number; loads?: boolean; publicUrl?: string } = {}) {
  const f = fakeSdk(o);
  const load = vi.fn(async () => (o.loads === false ? undefined : f.sdk));
  const api = createApi({
    baseUrl: "http://x/api/v2",
    fetch: mockFetch({
      "GET /health": { status: "ok", publicUrl: o.publicUrl ?? "https://media.example.com" },
      "POST /playback/sessions": () =>
        o.start ? json({ message: "No way" }, o.start) : json(castStream(), 201),
    }),
  });
  const endLocal = vi.fn(async () => {});
  const handover = (): Handover => ({
    api,
    start: { kind: "item", profileId: uid(2), itemId: uid(5), positionMs: 42_000 },
    title: "Pilot",
    subtitle: "S1 E1",
    sessionId: uid(7),
    display: snapshot.display,
    network: { ...snapshot.network, discoveredLocally: true },
    endLocal,
  });
  let output: Output | undefined;
  const hooks = {
    available: vi.fn(),
    connected: vi.fn((out: Output) => void (output = out)),
    changed: vi.fn(),
    stream: vi.fn(),
    ended: vi.fn(),
    reload: vi.fn(),
  } satisfies RemoteHooks;
  const video = document.createElement("video");
  const attached = chromecast(load).attach(video, handover, hooks);
  return { ...f, load, hooks, endLocal, attached, out: () => output! };
}

beforeEach(() => void (calls.length = 0));
afterEach(() => document.querySelectorAll(".toast").forEach((t) => t.remove()));

describe("the Chromecast output", () => {
  it("offers its button at an https public URL and loads Google's SDK only on a press, then opens the picker", async () => {
    const c = setup();
    await until(() => c.hooks.available.mock.calls.length);
    expect(c.hooks.available).toHaveBeenCalledExactlyOnceWith(true);
    expect(c.load).not.toHaveBeenCalled();
    c.context.requestSession.mockRejectedValueOnce("cancel");
    c.attached.pick();
    expect(c.load).toHaveBeenCalledOnce();
    await until(() => c.context.requestSession.mock.calls.length);
    // Dismissing the picker is no failure.
    await new Promise((r) => setTimeout(r));
    expect(document.querySelector(".toast")).toBeNull();
    c.context.requestSession.mockRejectedValueOnce("session_error");
    c.attached.pick();
    await until(() => document.querySelector(".toast"));
    expect(document.querySelector(".toast")?.textContent).toBe("Could not cast (session_error).");
    expect(c.load).toHaveBeenCalledOnce();
  });

  it("offers no button without an https public URL", async () => {
    for (const publicUrl of ["", "http://media.example.com"]) {
      const c = setup({ publicUrl });
      await until(() => c.hooks.available.mock.calls.length);
      expect(c.hooks.available).toHaveBeenCalledExactlyOnceWith(false);
    }
  });

  it("says so when the browser cannot load the Cast SDK", async () => {
    const c = setup({ loads: false });
    c.attached.pick();
    await until(() => document.querySelector(".toast"));
    expect(document.querySelector(".toast")?.textContent).toBe(
      "Cast is not available in this browser.",
    );
    expect(c.context.requestSession).not.toHaveBeenCalled();
  });

  it("casts what plays once a session starts, and the controls drive the receiver", async () => {
    const c = setup();
    c.attached.pick();
    await until(() => c.hooks.connected.mock.calls.length);
    expect(c.context.requestSession).toHaveBeenCalledOnce();
    expect(c.endLocal).toHaveBeenCalledOnce();
    const start = calls.find((x) => x.key === "POST /playback/sessions");
    expect(start?.body).toMatchObject({
      profileId: uid(2),
      itemId: uid(5),
      positionMs: 42_000,
      platform: "chromecast",
      snapshot: { network: { discoveredLocally: true } },
    });
    expect(c.session.loadMedia).toHaveBeenCalledOnce();
    const load = c.session.loadMedia.mock.calls[0][0] as {
      media: { contentId: string };
      customData: { server: string };
    };
    expect(load.customData.server).toBe("https://media.example.com");
    expect(load.media.contentId).toBe("https://media.example.com/api/v2/streams/k1/0/master.m3u8");
    // The player's menus and session calls follow the cast session from here.
    expect(c.hooks.stream).toHaveBeenCalledWith(castStream());

    const out = c.out();
    c.change({ isConnected: true, isPaused: false, currentTime: 90, duration: 1200 });
    expect(c.hooks.changed).toHaveBeenCalled();
    expect(out.state()).toEqual({
      paused: false,
      positionMs: 90_000,
      durationMs: 1_200_000,
      volume: 1,
      muted: false,
    });
    out.play();
    expect(c.controller.playOrPause).not.toHaveBeenCalled();
    out.pause();
    expect(c.controller.playOrPause).toHaveBeenCalledOnce();
    out.seek(100_000);
    expect(c.player.currentTime).toBe(100);
    expect(c.controller.seek).toHaveBeenCalledOnce();
    out.setVolume(0.3);
    expect([c.player.volumeLevel, c.controller.setVolumeLevel.mock.calls.length]).toEqual([0.3, 1]);
    out.setMuted(false);
    expect(c.controller.muteOrUnmute).not.toHaveBeenCalled();
    out.setMuted(true);
    expect(c.controller.muteOrUnmute).toHaveBeenCalledOnce();
    out.stop();
    expect(c.controller.stop).toHaveBeenCalledOnce();

    // Subtitles are the receiver's tracks, numbered from 1 in sidecar order.
    const shown = () => c.editTracksInfo.mock.lastCall![0] as { activeTrackIds: number[] };
    out.textTrack(uid(21), false);
    expect(shown().activeTrackIds).toEqual([2]);
    out.textTrack(undefined, false);
    expect(shown().activeTrackIds).toEqual([1]);
    out.textTrack(uid(21), true);
    expect(shown().activeTrackIds).toEqual([]);

    // Watch Together moves the receiver only past the cast drift.
    c.controller.seek.mockClear();
    c.player.currentTime = 100;
    out.syncSeek(100_000 + CAST_DRIFT_MS);
    expect(c.controller.seek).not.toHaveBeenCalled();
    out.syncSeek(100_001 + CAST_DRIFT_MS);
    expect(c.player.currentTime).toBe(105.001);

    // A restart from a pick loads the receiver again, and the menus follow it.
    const moved = castStream({ streamKey: "k2", positionMs: 90_000 });
    await out.apply({ action: "restart", stream: moved });
    expect(c.session.loadMedia).toHaveBeenCalledTimes(2);
    expect(c.hooks.stream).toHaveBeenLastCalledWith(moved);
    c.say({ type: "stream", stream: castStream({ streamKey: "k3" }) });
    expect(c.hooks.stream).toHaveBeenLastCalledWith(castStream({ streamKey: "k3" }));
  });

  it("casts into a session already connected, and its button stops casting", async () => {
    const c = setup();
    c.connect();
    c.attached.pick();
    await until(() => c.hooks.connected.mock.calls.length);
    expect(c.context.requestSession).not.toHaveBeenCalled();
    c.change({ isConnected: true, currentTime: 300 });
    c.attached.pick();
    expect(c.session.endSession).toHaveBeenCalledWith(true);
    // Local playback takes over where the receiver was.
    expect(c.hooks.ended).toHaveBeenCalledExactlyOnceWith(300_000);
  });

  it("hands back on the receiver's end: at its position when stopped, nowhere when finished", async () => {
    const c = setup();
    c.attached.pick();
    await until(() => c.hooks.connected.mock.calls.length);
    c.say({ type: "ended", reason: "stopped", positionMs: 75_000 });
    expect(c.hooks.ended).toHaveBeenCalledExactlyOnceWith(75_000);
    // The same session's end afterwards is the same end.
    c.session.endSession(true);
    expect(c.hooks.ended).toHaveBeenCalledOnce();

    c.attached.pick();
    await until(() => c.hooks.connected.mock.calls.length === 2);
    c.say({ type: "ended", reason: "finished", positionMs: 1_200_000 });
    expect(c.hooks.ended).toHaveBeenLastCalledWith(undefined);
  });

  it("keeps playing here when the receiver never answers", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const c = setup({ answers: false });
      c.attached.pick();
      await vi.advanceTimersByTimeAsync(10_000);
      await until(() => document.querySelector(".toast"));
      expect(document.querySelector(".toast")?.textContent).toMatch(/capabilities/);
      expect(c.endLocal).not.toHaveBeenCalled();
      expect(c.hooks.connected).not.toHaveBeenCalled();
      expect(c.hooks.ended).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts here again when the server refuses the cast session", async () => {
    const c = setup({ start: 409 });
    c.attached.pick();
    await until(() => c.hooks.ended.mock.calls.length);
    expect(c.endLocal).toHaveBeenCalledOnce();
    expect(c.hooks.ended).toHaveBeenCalledWith(42_000);
    expect(c.hooks.connected).not.toHaveBeenCalled();
    expect(document.querySelector(".toast")?.textContent).toMatch(/No way/);
  });

  it("lets go of the SDK when the player closes, leaving the receiver playing", async () => {
    const c = setup();
    c.attached.pick();
    await until(() => c.hooks.connected.mock.calls.length);
    c.attached.dispose();
    expect(Object.keys(c.on)).toEqual([]);
    expect(c.session.endSession).not.toHaveBeenCalled();
    c.say({ type: "ended", reason: "stopped", positionMs: 1 });
    expect(c.hooks.ended).not.toHaveBeenCalled();
  });
});

describe("castSdk", () => {
  it("loads the sender SDK once and sets the receiver", async () => {
    const setOptions = vi.fn();
    const w = {
      document,
      cast: {
        framework: { CastContext: { getInstance: () => ({ setOptions }) } },
      },
      chrome: { cast: { media: {} } },
    } as unknown as Window & { __onGCastApiAvailable?: (yes: boolean) => void };
    const sdk = castSdk(w);
    expect(castSdk(w)).toBe(sdk);
    const script = document.head.querySelector<HTMLScriptElement>("script[src*='cast_sender']");
    expect(script?.src).toBe(
      "https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1",
    );
    w.__onGCastApiAvailable!(true);
    expect(await sdk).toMatchObject({ media: {} });
    // A session is never resumed on a later page load, which would load the SDK unasked.
    expect(setOptions).toHaveBeenCalledWith({
      receiverApplicationId: CAST_APP_ID,
      resumeSavedSession: false,
    });
  });
});

describe("castPossible", () => {
  const chromium = { isSecureContext: true, chrome: {} };
  it("offers nothing while the App ID is the placeholder", () => {
    expect(CAST_APP_ID).toBe("REPLACE_ME");
    expect(castPossible(chromium)).toBe(false);
  });

  it("needs a registered App ID, a secure origin and a Chromium browser", () => {
    expect(castPossible(chromium, "ABCD1234")).toBe(true);
    expect(castPossible({ ...chromium, isSecureContext: false }, "ABCD1234")).toBe(false);
    expect(castPossible({ isSecureContext: true }, "ABCD1234")).toBe(false);
  });
});
