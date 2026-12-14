// The Cast receiver's pure logic, which docs/site/cast/ serves as plain JS.
import { describe, expect, it } from "vitest";
import {
  afterError,
  afterRetune,
  finished,
  loadPlan,
  positionReport,
  snapshot,
  stationMetadata,
} from "../../../../../../docs/site/cast/logic.js";

const env = (o: {
  maxW?: number;
  codecs?: string[];
  fps60?: boolean;
  hdr?: boolean;
  audio?: string[];
  files?: string[];
}) => ({
  canDisplay: (_m: string, cs: string, w: number, _h: number, fps: number) =>
    (o.codecs ?? ["avc1"]).some((c) => cs.startsWith(c)) &&
    w <= (o.maxW ?? 1920) &&
    (fps <= 30 || !!o.fps60),
  mse: (m: string) => (o.audio ?? ["mp4a.40.2"]).some((a) => m.includes(a)),
  canPlayType: (m: string) => ((o.files ?? ["video/mp4"]).includes(m) ? "probably" : ""),
  hdr: !!o.hdr,
});

describe("snapshot", () => {
  it("probes a 1080p H.264-only receiver", () => {
    const s = snapshot(env({}));
    expect(s.decoder.protocols).toEqual(["http", "hls"]);
    expect(s.decoder.segmentFormats).toEqual(["fmp4"]);
    expect(s.decoder.subtitleFormats).toEqual(["webvtt"]);
    expect(s.decoder.containers).toEqual(["mp4"]);
    expect(s.decoder.audioCodecs).toEqual(["aac"]);
    expect(s.decoder.videoCodecs).toEqual([
      {
        codec: "h264",
        profiles: ["Baseline", "Constrained Baseline", "Main", "High"],
        maxLevel: 51,
        hardware: true,
        maxWidth: 1920,
        maxHeight: 1080,
        maxFrameRate: 30,
        maxBitDepth: 8,
        hdrFormats: [],
      },
    ]);
    expect(s.display).toEqual({ width: 1920, height: 1080, refreshRate: 60, hdrFormats: [] });
    expect(s.audioRoute).toEqual({ channels: 2, passthroughCodecs: [] });
    expect(s.network).toEqual({
      discoveredLocally: false,
      metered: false,
      lowData: false,
      vpn: false,
      auto: true,
    });
  });

  it("probes a 4K HDR receiver with HEVC Main 10 and Dolby passthrough", () => {
    const s = snapshot(
      env({
        maxW: 3840,
        codecs: ["avc1", "hvc1"],
        fps60: true,
        hdr: true,
        audio: ["mp4a.40.2", "ac-3", "ec-3"],
      }),
    );
    const hevc = s.decoder.videoCodecs.find((v: { codec: string }) => v.codec === "hevc");
    expect(hevc).toMatchObject({
      profiles: ["Main", "Main 10"],
      maxWidth: 3840,
      maxHeight: 2160,
      maxFrameRate: 60,
      maxBitDepth: 10,
      hdrFormats: ["hdr10"],
    });
    expect(s.display).toEqual({
      width: 3840,
      height: 2160,
      refreshRate: 60,
      hdrFormats: ["hdr10"],
    });
    expect(s.decoder.audioCodecs).toEqual(["aac", "ac3", "eac3"]);
    expect(s.audioRoute).toEqual({ channels: 6, passthroughCodecs: ["ac3", "eac3"] });
  });
});

const stream = {
  sessionId: "s1",
  streamKey: "k1",
  streamUrl: "/api/v2/streams/k1/0/master.m3u8",
  streamKind: "hls",
  positionMs: 42_000,
  sidecars: [
    {
      trackId: "t-forced",
      language: "en",
      format: "webvtt",
      forced: true,
      url: "/api/v2/streams/k1/0/subtitles/f.vtt",
    },
    {
      trackId: "t-full",
      language: "fr",
      title: "Français",
      format: "webvtt",
      forced: false,
      url: "/api/v2/streams/k1/0/subtitles/a.vtt",
    },
  ],
};

describe("loadPlan", () => {
  it("maps customData to absolute URLs, text tracks and the artwork", () => {
    const p = loadPlan({ server: "https://media.example.com/", stream, sessionId: "s1" }, 12);
    expect(p).toEqual({
      key: "k1",
      server: "https://media.example.com",
      url: "https://media.example.com/api/v2/streams/k1/0/master.m3u8",
      hls: true,
      currentTime: 12,
      tracks: [
        {
          trackId: 1,
          url: "https://media.example.com/api/v2/streams/k1/0/subtitles/f.vtt",
          name: "en",
          language: "en",
        },
        {
          trackId: 2,
          url: "https://media.example.com/api/v2/streams/k1/0/subtitles/a.vtt",
          name: "Français",
          language: "fr",
        },
      ],
      activeTrackIds: [2],
      image: "https://media.example.com/api/v2/playback/streams/k1/artwork",
    });
  });

  it("starts at the stream's position without a requested time, shows a lone forced track, and ignores position live", () => {
    const only = { ...stream, sidecars: [stream.sidecars[0]], streamKind: "file" };
    const p = loadPlan({ server: "http://h:8477", stream: only, sessionId: "s1" });
    expect(p?.hls).toBe(false);
    expect(p?.currentTime).toBe(42);
    expect(p?.activeTrackIds).toEqual([1]);
    const live = loadPlan(
      { server: "http://h", stream: { ...stream, live: true }, sessionId: "s1" },
      5,
    );
    expect(live?.currentTime).toBeUndefined();
  });

  it("is undefined for a LOAD without the contract's customData", () => {
    expect(loadPlan(undefined)).toBeUndefined();
    expect(loadPlan({ server: "http://h" })).toBeUndefined();
  });
});

describe("finished", () => {
  it("retunes a station at its end and ends anything else", () => {
    expect(finished("END_OF_STREAM", true)).toBe("retune");
    expect(finished("END_OF_STREAM", false)).toBe("finished");
    expect(finished("STOPPED", true)).toBe("stopped");
    expect(finished("ERROR", false)).toBe("recover");
    expect(finished("INTERRUPTED", false)).toBe("ignore");
  });
});

describe("afterRetune", () => {
  const now = Date.parse("2026-12-13T10:00:00Z");
  it("loads the new stream", () => {
    const body = {
      stream: { ...stream, streamKey: "k2" },
      onAir: { status: "on_air", upNext: [] },
    };
    expect(afterRetune(201, body, now)).toEqual({
      do: "load",
      stream: body.stream,
      onAir: body.onAir,
    });
  });
  it("waits off the air until resumesAt", () => {
    expect(afterRetune(409, { code: "off_air", resumesAt: "2026-12-13T10:05:00Z" }, now)).toEqual({
      do: "wait",
      ms: 300_000,
    });
  });
  it("ends on every other refusal", () => {
    expect(afterRetune(409, { code: "off_air" }, now)).toEqual({ do: "end" });
    expect(afterRetune(409, { code: "conflict" }, now)).toEqual({ do: "end" });
    expect(afterRetune(403, { code: "forbidden" }, now)).toEqual({ do: "end" });
    expect(afterRetune(404, undefined, now)).toEqual({ do: "end" });
  });
});

describe("afterError", () => {
  it("picks up the server's fallback entry", () => {
    const next = { ...stream, streamUrl: "/api/v2/streams/k1/1/master.m3u8" };
    expect(afterError(stream.streamUrl, 200, next)).toEqual({ do: "load", stream: next });
  });
  it("ends when the stream is unchanged or the session is gone", () => {
    expect(afterError(stream.streamUrl, 200, stream)).toEqual({ do: "end" });
    expect(afterError(stream.streamUrl, 404, undefined)).toEqual({ do: "end" });
  });
});

describe("stationMetadata", () => {
  it("titles each program kind", () => {
    const at = (now: object) => stationMetadata({ status: "on_air", upNext: [], now });
    expect(
      at({
        item: { parsedTitle: "pilot", metadata: { title: "Pilot" } },
        show: { showTitle: "x", metadata: { title: "Show" } },
      }),
    ).toEqual({
      title: "Pilot",
      subtitle: "Show",
    });
    expect(at({ song: { title: "Song", artistName: "Artist" } })).toEqual({
      title: "Song",
      subtitle: "Artist",
    });
    expect(at({ video: { title: "Clip", channelTitle: "Chan" } })).toEqual({
      title: "Clip",
      subtitle: "Chan",
    });
    expect(stationMetadata({ status: "off_air", upNext: [] })).toEqual({});
  });
});

describe("positionReport", () => {
  it("rounds to whole non-negative milliseconds", () => {
    expect(positionReport(12.3456, true)).toEqual({ positionMs: 12346, paused: true });
    expect(positionReport(-1, false)).toEqual({ positionMs: 0, paused: false });
  });
});
