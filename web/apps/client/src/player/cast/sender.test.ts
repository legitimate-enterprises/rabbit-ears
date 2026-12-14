import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { NS as RECEIVER_NS } from "../../../../../../docs/site/cast/logic.js";
import type { Schemas } from "@rabbit-ears/core";
import {
  CAST_DRIFT_MS,
  NS,
  castSyncSeek,
  castTracks,
  loadRequest,
  serverBase,
  startCasting,
  watchAirPlay,
  withAirPlay,
  type CastMedia,
  type CastSession,
} from "./sender";

type Stream = Schemas["PlaybackStream"];

const stream = (o: Partial<Stream> = {}): Stream => ({
  sessionId: "s1",
  mediaFileId: "f1",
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
  positionMs: 61_500,
  negotiated: { verdict: "remux", width: 1920, height: 1080, bitrate: 8_000_000 },
  rungs: [],
  sidecars: [],
  ...o,
});

// Records what the sender built, shaped as chrome.cast.media's classes.
const media: CastMedia = {
  MediaInfo: class {
    streamType?: string;
    metadata?: unknown;
    constructor(
      public contentId: string,
      public contentType: string,
    ) {}
  },
  LoadRequest: class {
    currentTime?: number;
    autoplay?: boolean;
    customData?: unknown;
    constructor(public media: unknown) {}
  },
  GenericMediaMetadata: class {
    title?: string;
    subtitle?: string;
  },
};

const snapshot: Schemas["CapabilitySnapshot"] = {
  decoder: {
    protocols: ["http", "hls"],
    containers: [],
    videoCodecs: [],
    audioCodecs: [],
    subtitleFormats: ["webvtt"],
  },
  display: { width: 1920, height: 1080, refreshRate: 60, hdrFormats: [] },
  audioRoute: { channels: 2, passthroughCodecs: [] },
  network: { discoveredLocally: false, metered: false, lowData: false, vpn: false, auto: true },
};
const network: Schemas["NetworkPathCapabilities"] = {
  discoveredLocally: true,
  metered: false,
  lowData: false,
  vpn: false,
  auto: false,
  maxBitrate: 4_000_000,
};

/** A session whose receiver answers getCapabilities; emit plays a receiver message. */
function fakeSession(answer = true) {
  const listeners: ((ns: string, msg: string) => void)[] = [];
  const emit = (msg: object) => listeners.forEach((l) => l(NS, JSON.stringify(msg)));
  const session = {
    sendMessage: vi.fn(async (_ns: string, msg: { type: string }) => {
      if (answer && msg.type === "getCapabilities") emit({ type: "capabilities", snapshot });
    }),
    addMessageListener: vi.fn((_ns: string, fn: (ns: string, msg: string) => void) => {
      listeners.push(fn);
    }),
    removeMessageListener: vi.fn((_ns: string, fn: (ns: string, msg: string) => void) => {
      listeners.splice(listeners.indexOf(fn), 1);
    }),
    loadMedia: vi.fn<(req: object) => Promise<unknown>>(async () => undefined),
  } satisfies CastSession;
  return { session, emit, listeners };
}

describe("namespace", () => {
  it("is the receiver's, which deploys apart from the sender", () => {
    expect(NS).toBe(RECEIVER_NS);
  });
});

describe("serverBase", () => {
  it("prefers an https publicUrl, else the sender's own base", () => {
    expect(serverBase("https://media.example.com", "http://10.0.0.2:8477")).toBe(
      "https://media.example.com",
    );
    expect(serverBase("http://media.example.com", "http://10.0.0.2:8477")).toBe(
      "http://10.0.0.2:8477",
    );
    expect(serverBase(undefined, "http://10.0.0.2:8477/")).toBe("http://10.0.0.2:8477");
  });
});

describe("loadRequest", () => {
  it("builds an HLS item LOAD with the contract's customData", () => {
    const r = loadRequest(media, "https://h", stream(), { title: "Pilot", subtitle: "Show" }) as {
      currentTime: number;
      autoplay: boolean;
      customData: unknown;
      media: { contentId: string; contentType: string; streamType: string; metadata: object };
    };
    expect(r.media).toMatchObject({
      contentId: "https://h/api/v2/streams/k1/0/master.m3u8",
      contentType: "application/x-mpegurl",
      streamType: "BUFFERED",
      metadata: { title: "Pilot", subtitle: "Show" },
    });
    expect(r.currentTime).toBe(61.5);
    expect(r.autoplay).toBe(true);
    expect(r.customData).toEqual({ server: "https://h", stream: stream(), sessionId: "s1" });
  });

  it("marks a station LIVE and types a file stream by its file", () => {
    const r = loadRequest(media, "https://h", stream({ streamKind: "file" }), {
      title: "x",
      station: true,
      fileType: "video/x-matroska",
    }) as { media: { contentType: string; streamType: string } };
    expect(r.media).toMatchObject({ contentType: "video/x-matroska", streamType: "LIVE" });
  });

  it.each(["https://evil.com/api/v2/streams/k1/0/master.m3u8", "//evil.com/x", "@evil.com/x"])(
    "refuses a stream at %s",
    (streamUrl) => {
      expect(() => loadRequest(media, "https://h", stream({ streamUrl }), { title: "x" })).toThrow(
        "The stream is not on this server.",
      );
    },
  );
});

describe("startCasting", () => {
  const deps = (session: CastSession) => {
    const api = {
      health: vi.fn(async () => ({ publicUrl: "https://media.example.com" })),
      startPlayback: vi.fn(async () => stream()),
      startStationPlayback: vi.fn(async () => ({
        stream: stream({ live: true }),
        onAir: { status: "on_air" as const, upNext: [] },
      })),
    };
    return { session, media, api, ownBase: "http://10.0.0.2:8477" };
  };

  it("casts on a PlaybackPlatform, which no device Platform carries", () => {
    expectTypeOf<"chromecast">().toExtend<Schemas["PlaybackPlatform"]>();
    expectTypeOf<"chromecast">().not.toExtend<Schemas["Platform"]>();
    expectTypeOf<Schemas["PlaybackRequest"]["platform"]>().toEqualTypeOf<
      Schemas["PlaybackPlatform"] | undefined
    >();
    expectTypeOf<Schemas["StationPlaybackRequest"]["platform"]>().toEqualTypeOf<
      Schemas["PlaybackPlatform"] | undefined
    >();
  });

  it("asks the receiver, ends local playback, starts a chromecast session and LOADs it", async () => {
    const { session } = fakeSession();
    const d = deps(session);
    const order: string[] = [];
    const endLocal = vi.fn(async () => void order.push("endLocal"));
    d.api.startPlayback.mockImplementation(async () => (order.push("start"), stream()));
    const c = await startCasting(
      d,
      { kind: "item", request: { profileId: "p", itemId: "i", positionMs: 61_500 } },
      { title: "Pilot", network, endLocal },
    );
    expect(session.sendMessage).toHaveBeenCalledWith(NS, { type: "getCapabilities" });
    expect(order).toEqual(["endLocal", "start"]);
    expect(d.api.startPlayback).toHaveBeenCalledWith({
      profileId: "p",
      itemId: "i",
      positionMs: 61_500,
      platform: "chromecast",
      snapshot: { ...snapshot, network },
    });
    const req = session.loadMedia.mock.calls[0][0] as unknown as {
      customData: { server: string };
    };
    expect(req.customData.server).toBe("https://media.example.com");
    expect(c.stream.streamKey).toBe("k1");
    c.dispose();
  });

  it("starts a station live", async () => {
    const { session } = fakeSession();
    const d = deps(session);
    await startCasting(
      d,
      { kind: "station", stationId: "st", request: { live: true } },
      { title: "Station", network, endLocal: async () => {} },
    );
    expect(d.api.startStationPlayback).toHaveBeenCalledWith("st", {
      live: true,
      platform: "chromecast",
      snapshot: { ...snapshot, network },
    });
    const req = session.loadMedia.mock.calls[0][0] as unknown as { media: { streamType: string } };
    expect(req.media.streamType).toBe("LIVE");
  });

  it("fails without starting a session when the receiver never answers", async () => {
    const { session } = fakeSession(false);
    const d = deps(session);
    await expect(
      startCasting(
        d,
        { kind: "item", request: { profileId: "p", itemId: "i" } },
        { title: "x", network, endLocal: async () => {}, timeoutMs: 10 },
      ),
    ).rejects.toThrow(/capabilities/);
    expect(d.api.startPlayback).not.toHaveBeenCalled();
  });

  it("follows the receiver's stream and ended messages, and reloads on restart only", async () => {
    const { session, emit, listeners } = fakeSession();
    const onStream = vi.fn();
    const onEnded = vi.fn();
    const c = await startCasting(
      deps(session),
      { kind: "item", request: { profileId: "p", itemId: "i" } },
      { title: "x", network, endLocal: async () => {}, onStream, onEnded },
    );
    const next = stream({ streamKey: "k2", streamUrl: "/api/v2/streams/k2/0/master.m3u8" });
    emit({ type: "stream", stream: next });
    expect(c.stream).toEqual(next);
    expect(onStream).toHaveBeenCalledWith(next);
    emit({ type: "ended", reason: "stopped", positionMs: 9000 });
    expect(onEnded).toHaveBeenCalledWith({ reason: "stopped", positionMs: 9000 });

    await c.apply({ action: "continue", stream: next });
    expect(session.loadMedia).toHaveBeenCalledTimes(1);
    const moved = stream({ streamKey: "k3", positionMs: 12_000 });
    await c.apply({ action: "restart", stream: moved });
    expect(session.loadMedia).toHaveBeenCalledTimes(2);
    const req = session.loadMedia.mock.calls[1][0] as unknown as { currentTime: number };
    expect(req.currentTime).toBe(12);
    expect(c.stream).toEqual(moved);

    c.dispose();
    expect(listeners).toHaveLength(0);
  });

  it("reloads a continue whose subtitles changed, since a receiver's tracks come with its LOAD", async () => {
    const { session } = fakeSession();
    const c = await startCasting(
      deps(session),
      { kind: "item", request: { profileId: "p", itemId: "i" } },
      { title: "x", network, endLocal: async () => {} },
    );
    const subs = stream({
      positionMs: 70_000,
      sidecars: [{ trackId: "t1", format: "webvtt", forced: false, url: "/api/v2/subs/t1.vtt" }],
    });
    await c.apply({ action: "continue", stream: subs });
    expect(session.loadMedia).toHaveBeenCalledTimes(2);
    const req = session.loadMedia.mock.calls[1][0] as unknown as { currentTime: number };
    expect(req.currentTime).toBe(70);
    await c.apply({ action: "continue", stream: { ...subs, positionMs: 80_000 } });
    expect(session.loadMedia).toHaveBeenCalledTimes(2);
  });
});

describe("castTracks", () => {
  const sc = (trackId: string, forced: boolean) => ({
    trackId,
    forced,
    format: "webvtt" as const,
    url: `/api/v2/subs/${trackId}.vtt`,
  });
  const s = stream({ sidecars: [sc("forced", true), sc("full", false), sc("other", false)] });

  it("numbers tracks as the receiver does, from 1 in sidecar order", () => {
    expect(castTracks(s, "full", false)).toEqual([2]);
    expect(castTracks(s, "other", false)).toEqual([3]);
  });

  it("shows only the forced track without a pick, and none when off", () => {
    expect(castTracks(s, undefined, false)).toEqual([1]);
    expect(castTracks(stream(), undefined, false)).toEqual([]);
    expect(castTracks(s, "full", true)).toEqual([]);
  });
});

describe("castSyncSeek", () => {
  it("seeks only past the looser cast drift", () => {
    expect(castSyncSeek(10_000, 10_000 + CAST_DRIFT_MS)).toBeUndefined();
    expect(castSyncSeek(10_000, 10_001 + CAST_DRIFT_MS)).toBe(10_001 + CAST_DRIFT_MS);
    expect(castSyncSeek(20_000, 20_000 - CAST_DRIFT_MS - 1)).toBe(20_000 - CAST_DRIFT_MS - 1);
  });
});

describe("AirPlay", () => {
  const display: Schemas["DisplayCapabilities"] = {
    width: 2560,
    height: 1600,
    refreshRate: 60,
    hdrFormats: [],
  };
  function fakeVideo() {
    const on: Record<string, (e: { availability?: string }) => void> = {};
    return {
      on,
      webkitCurrentPlaybackTargetIsWireless: false,
      webkitShowPlaybackTargetPicker: vi.fn(),
      addEventListener: vi.fn((t: string, fn: (e: { availability?: string }) => void) => {
        on[t] = fn;
      }),
      removeEventListener: vi.fn((t: string) => delete on[t]),
    };
  }

  it("targets airplay at start only while wireless", () => {
    const v = fakeVideo();
    expect(withAirPlay(display, v)).toEqual(display);
    v.webkitCurrentPlaybackTargetIsWireless = true;
    expect(withAirPlay(display, v)).toEqual({ ...display, target: "airplay" });
  });

  it("reports availability, shows the picker, and re-sends the display on each route change", async () => {
    const v = fakeVideo();
    const available = vi.fn();
    const reload = vi.fn();
    const moved = stream({ streamKey: "k2", positionMs: 30_000 });
    const updateDisplay = vi
      .fn()
      .mockResolvedValueOnce({ action: "restart", stream: moved })
      .mockResolvedValueOnce({ action: "continue", stream: moved });
    const air = watchAirPlay(v, {
      available,
      display: () => display,
      sessionId: () => "s1",
      updateDisplay,
      reload,
    });
    v.on.webkitplaybacktargetavailabilitychanged({ availability: "available" });
    v.on.webkitplaybacktargetavailabilitychanged({ availability: "not-available" });
    expect(available.mock.calls).toEqual([[true], [false]]);
    air.pick();
    expect(v.webkitShowPlaybackTargetPicker).toHaveBeenCalled();

    v.webkitCurrentPlaybackTargetIsWireless = true;
    await v.on.webkitcurrentplaybacktargetiswirelesschanged({});
    expect(updateDisplay).toHaveBeenLastCalledWith("s1", { ...display, target: "airplay" });
    expect(reload).toHaveBeenCalledWith(moved, 30_000);

    v.webkitCurrentPlaybackTargetIsWireless = false;
    await v.on.webkitcurrentplaybacktargetiswirelesschanged({});
    expect(updateDisplay).toHaveBeenLastCalledWith("s1", display);
    expect(reload).toHaveBeenCalledTimes(1);

    air.dispose();
    expect(Object.keys(v.on)).toEqual([]);
  });

  it("sends nothing without a session", async () => {
    const v = fakeVideo();
    const updateDisplay = vi.fn();
    watchAirPlay(v, {
      available: () => {},
      display: () => display,
      sessionId: () => undefined,
      updateDisplay,
      reload: () => {},
    });
    await v.on.webkitcurrentplaybacktargetiswirelesschanged({});
    expect(updateDisplay).not.toHaveBeenCalled();
  });
});
