import { describe, expect, it, vi } from "vitest";
import { createApi } from "@rabbit-ears/core";
import { mbps, resolutionLabel } from "@rabbit-ears/core/quality";
import { Playback, srtToVtt, tuneStation } from "./playback";
import type { Snapshot } from "./capabilities";
import { uid } from "@rabbit-ears/core/uid";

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
  positionMs: 90_000,
  negotiated: { verdict: "direct_play", width: 1920, height: 1080, bitrate: 8_000_000 },
  rungs: [],
  sidecars: [],
  ...over,
});
const snap = { decoder: {}, display: {}, audioRoute: {}, network: {} } as unknown as Snapshot;

function setup(answers: Record<string, () => Response>) {
  const calls: { key: string; body: unknown }[] = [];
  const api = createApi({
    baseUrl: "http://x/api/v2",
    fetch: async (req) => {
      const key = `${req.method} ${new URL(req.url, "http://x").pathname.replace("/api/v2", "")}`;
      calls.push({
        key,
        body: req.method === "GET" || req.method === "DELETE" ? undefined : await req.json(),
      });
      return (
        answers[key]?.() ??
        new Response("{}", { status: 404, headers: { "content-type": "application/json" } })
      );
    },
  });
  return {
    calls,
    pb: new Playback(api, { profileId: uid(2), itemId: uid(5), snapshot: async () => snap }),
  };
}
vi.mock("./device", () => ({ deviceSnapshot: async () => snap }));

const json =
  (b: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

describe("Playback", () => {
  it("starts with the full snapshot and keeps the server's start position", async () => {
    const { pb, calls } = setup({ "POST /playback/sessions": json(stream(), 201) });
    const s = await pb.start();
    expect(s.positionMs).toBe(90_000);
    expect(calls[0].body).toEqual({ profileId: uid(2), itemId: uid(5), snapshot: snap });
  });

  it("reports the position before a group change and sends only that group", async () => {
    const { pb, calls } = setup({
      "POST /playback/sessions": json(stream(), 201),
      [`PUT /playback/sessions/${uid(7)}/position`]: () => new Response(null, { status: 204 }),
      [`PUT /playback/sessions/${uid(7)}/display`]: json({
        action: "restart",
        stream: stream({ positionMs: 61_000, streamKind: "hls" }),
      }),
    });
    await pb.start();
    const u = await pb.groups(
      { display: { width: 1920, height: 1080, refreshRate: 60, hdrFormats: [] } },
      61_234.6,
    );
    expect(calls.slice(1).map((c) => c.key)).toEqual([
      `PUT /playback/sessions/${uid(7)}/position`,
      `PUT /playback/sessions/${uid(7)}/display`,
    ]);
    expect(calls[1].body).toEqual({ positionMs: 61_235, paused: false });
    expect(u?.action).toBe("restart");
    expect(pb.stream.streamKind).toBe("hls");
  });

  it("remembers the pick for later snapshots, Auto until the viewer chooses", async () => {
    const { pb } = setup({
      "POST /playback/sessions": json(stream(), 201),
      [`PUT /playback/sessions/${uid(7)}/position`]: () => new Response(null, { status: 204 }),
      [`PUT /playback/sessions/${uid(7)}/network`]: json({ action: "restart", stream: stream() }),
    });
    await pb.start();
    expect(pb.choice).toEqual({ auto: true });
    const net = {
      discoveredLocally: true,
      metered: false,
      lowData: false,
      vpn: false,
      auto: false,
    };
    await pb.quality({ ...net, maxBitrate: 4e6 }, 0);
    expect(pb.choice).toEqual({ maxBitrate: 4e6 });
    await pb.quality({ ...net, auto: true }, 0);
    expect(pb.choice).toEqual({ auto: true });
    await pb.quality(net, 0);
    expect(pb.choice).toEqual({ maxBitrate: undefined });
  });

  it("takes the stream the slow loop restarts on a throughput report", async () => {
    const { pb } = setup({
      "POST /playback/sessions": json(stream(), 201),
      [`PUT /playback/sessions/${uid(7)}/throughput`]: json({
        action: "restart",
        stream: stream({ streamUrl: "/api/v2/streams/k2/0/master.m3u8", positionMs: 30_000 }),
      }),
    });
    await pb.start();
    const u = await pb.throughput({ measuredBitrate: 1, bufferMs: 0, stallCount: 3 });
    expect(u.action).toBe("restart");
    expect(pb.stream.streamUrl).toBe("/api/v2/streams/k2/0/master.m3u8");
  });

  it("tells the server of a Watch Together sync jump, rounded, and keeps the stream", async () => {
    const { pb, calls } = setup({
      "POST /playback/sessions": json(stream(), 201),
      [`POST /playback/sessions/${uid(7)}/events`]: json({ action: "continue", stream: stream() }),
    });
    await pb.start();
    await pb.syncJumped(60_000.4, -4_199.6);
    expect(calls[1].body).toEqual({ kind: "sync_jump", positionMs: 60_000, driftMs: -4_200 });
    expect(pb.stream.sessionId).toBe(uid(7));
  });

  it("moves down the plan on a client failure and gives up on 409", async () => {
    const down = setup({
      "POST /playback/sessions": json(stream(), 201),
      [`POST /playback/sessions/${uid(7)}/events`]: json({
        action: "restart",
        stream: stream({ streamKind: "hls" }),
      }),
    });
    await down.pb.start();
    expect((await down.pb.failed(5000, "decode error"))?.stream.streamKind).toBe("hls");
    expect(down.calls[1].body).toEqual({
      kind: "client_failure",
      positionMs: 5000,
      reason: "decode error",
    });

    const none = setup({
      "POST /playback/sessions": json(stream(), 201),
      [`POST /playback/sessions/${uid(7)}/events`]: json(
        { code: "conflict", message: "no entry left" },
        409,
      ),
    });
    await none.pb.start();
    expect(await none.pb.failed(0, "x")).toBeUndefined();
  });

  it("starts a session the server ended again at the position, once until it answers", async () => {
    let n = 0;
    const { pb, calls } = setup({
      "POST /playback/sessions": () =>
        json(
          stream({ sessionId: ++n === 1 ? uid(7) : uid(8), positionMs: n === 1 ? 0 : 42_000 }),
          201,
        )(),
      [`PUT /playback/sessions/${uid(8)}/position`]: () => new Response(null, { status: 204 }),
    });
    await pb.start();
    const u = await pb.failed(42_000.4, "404");
    expect(u).toMatchObject({
      action: "restart",
      stream: { sessionId: uid(8), positionMs: 42_000 },
    });
    expect(calls.map((c) => c.key)).toEqual([
      "POST /playback/sessions",
      `POST /playback/sessions/${uid(7)}/events`,
      `GET /playback/sessions/${uid(7)}`,
      "POST /playback/sessions",
    ]);
    expect(calls[3].body).toEqual({
      profileId: uid(2),
      itemId: uid(5),
      positionMs: 42_000,
      snapshot: snap,
    });
    await expect(pb.failed(42_000, "404")).rejects.toMatchObject({ status: 404 });
    expect(n).toBe(2);
    await pb.position(43_000);
    expect((await pb.failed(43_000, "404"))?.action).toBe("restart");
  });

  it("reports first on playing on, and starts a session the server ended again there", async () => {
    let n = 0;
    const { pb, calls } = setup({
      "POST /playback/sessions": () =>
        json(
          stream({ sessionId: ++n === 1 ? uid(7) : uid(8), positionMs: n === 1 ? 0 : 42_000 }),
          201,
        )(),
      [`PUT /playback/sessions/${uid(8)}/position`]: () => new Response(null, { status: 204 }),
    });
    await pb.start();
    expect(await pb.resume(42_000.4)).toMatchObject({
      action: "restart",
      stream: { sessionId: uid(8), positionMs: 42_000 },
    });
    expect(await pb.resume(43_000)).toBeUndefined();
    expect(calls.map((c) => c.key)).toEqual([
      "POST /playback/sessions",
      `PUT /playback/sessions/${uid(7)}/position`,
      `GET /playback/sessions/${uid(7)}`,
      "POST /playback/sessions",
      `PUT /playback/sessions/${uid(8)}/position`,
    ]);
    expect(calls[1].body).toEqual({ positionMs: 42_000, paused: false });
    expect(calls[3].body).toMatchObject({ positionMs: 42_000 });

    const away = setup({
      "POST /playback/sessions": json(stream(), 201),
      [`PUT /playback/sessions/${uid(7)}/position`]: () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await away.pb.start();
    expect(await away.pb.resume(42_000)).toBeUndefined();
  });

  it("starts a session the server ended again on a pick, with the pick", async () => {
    let n = 0;
    const answers = {
      "POST /playback/sessions": () =>
        json(stream({ sessionId: ++n % 2 === 1 ? uid(7) : uid(8) }), 201)(),
    };
    const tracks = setup(answers);
    await tracks.pb.start();
    expect(
      await tracks.pb.tracks({ audioTrackId: uid(3), subtitleTrackId: uid(9) }, 42_000),
    ).toMatchObject({
      action: "restart",
      stream: { sessionId: uid(8) },
    });
    expect(tracks.calls.map((c) => c.key)).toEqual([
      "POST /playback/sessions",
      `PUT /playback/sessions/${uid(7)}/position`,
      `GET /playback/sessions/${uid(7)}`,
      "POST /playback/sessions",
    ]);
    expect(tracks.calls[3].body).toMatchObject({
      audioTrackId: uid(3),
      subtitleTrackId: uid(9),
      positionMs: 42_000,
    });

    const quality = setup(answers);
    await quality.pb.start();
    const net = { discoveredLocally: true, metered: false, lowData: false, vpn: false };
    expect((await quality.pb.quality({ ...net, auto: false, maxBitrate: 4e6 }, 0))?.action).toBe(
      "restart",
    );
    expect(quality.pb.choice).toEqual({ maxBitrate: 4e6 });
    expect(quality.calls.map((c) => c.key)).not.toContain(
      `PUT /playback/sessions/${uid(7)}/network`,
    );
  });

  it("starts a session the server ended again with the tracks the viewer picked", async () => {
    let n = 0;
    const { pb, calls } = setup({
      "POST /playback/sessions": () =>
        json(stream({ sessionId: ++n === 1 ? uid(7) : uid(8) }), 201)(),
      [`PUT /playback/sessions/${uid(7)}/position`]: () => new Response(null, { status: 204 }),
      [`PUT /playback/sessions/${uid(7)}/tracks`]: json({ action: "continue", stream: stream() }),
    });
    await pb.start();
    await pb.tracks({ audioTrackId: uid(3), subtitleTrackId: uid(9) }, 1000);
    await pb.failed(42_000, "404");
    expect(calls.filter((c) => c.key === "POST /playback/sessions")[1].body).toMatchObject({
      audioTrackId: uid(3),
      subtitleTrackId: uid(9),
    });
  });

  it("does not start again a session another device took with Move here", async () => {
    const { pb, calls } = setup({
      "POST /playback/sessions": json(stream(), 201),
      [`GET /playback/sessions/${uid(7)}`]: json({ id: uid(7), movedToDeviceName: "Kitchen iPad" }),
    });
    await pb.start();
    await expect(pb.failed(42_000, "404")).rejects.toThrow("Moved to Kitchen iPad");
    expect(calls.filter((c) => c.key === "POST /playback/sessions").length).toBe(1);
  });

  it("leaves a session ended by another tab's start to that tab", async () => {
    const { pb, calls } = setup({ "POST /playback/sessions": json(stream(), 201) });
    await pb.start();
    const tab = new BroadcastChannel("rabbit-ears.playback");
    tab.postMessage("start");
    await new Promise((r) => setTimeout(r, 20));
    tab.close();
    await expect(pb.failed(42_000, "404")).rejects.toThrow("Another tab started playing.");
    expect(calls.map((c) => c.key)).toEqual([
      "POST /playback/sessions",
      `POST /playback/sessions/${uid(7)}/events`,
    ]);
  });
});

describe("helpers", () => {
  it("converts SRT cues to WebVTT", () => {
    expect(srtToVtt("1\r\n00:00:01,500 --> 00:00:02,000\r\nHi\r\n")).toBe(
      "WEBVTT\n\n1\n00:00:01.500 --> 00:00:02.000\nHi\n",
    );
  });
  it("formats bitrates without a trailing zero", () => {
    expect([mbps(8e6), mbps(1.5e6), mbps(38e6)]).toEqual(["8 Mb/s", "1.5 Mb/s", "38 Mb/s"]);
  });
  it("labels resolutions", () => {
    expect([
      resolutionLabel(3840, 2160),
      resolutionLabel(1920, 800),
      resolutionLabel(1280, 720),
      resolutionLabel(854, 480),
      resolutionLabel(1600, 600),
      resolutionLabel(1200, 500),
    ]).toEqual(["4K", "1080p", "720p", "480p", "1080p", "720p"]);
  });
});

describe("tuneStation", () => {
  it("starts a session on the station's live stream", async () => {
    const calls: { key: string; body: unknown }[] = [];
    const api = createApi({
      baseUrl: "http://x/api/v2",
      fetch: async (req) => {
        calls.push({ key: `${req.method} ${new URL(req.url).pathname}`, body: await req.json() });
        return json({ stream: stream(), onAir: { status: "on_air", upNext: [] } }, 201)();
      },
    });
    const t = await tuneStation(api, uid(4));
    expect(t.state).toBe("on_air");
    if (t.state !== "on_air") return;
    expect(t.session.stream.sessionId).toBe(uid(7));
    expect(calls).toEqual([
      { key: `POST /api/v2/stations/${uid(4)}/playback`, body: { snapshot: snap, live: true } },
    ]);
  });
});
