// The receiver's decisions, free of the Cast SDK so web/'s vitest runs them
// (web/src/cast/receiver.test.ts). receiver.js wires them to CAF.

export const NS = "urn:x-cast:enterprises.legitimate.rabbitears";

// One probe per codec profile; profile is ffprobe's name, cs the RFC 6381 string.
const PROBES = [
  {
    codec: "h264",
    profile: "Baseline",
    cs: "avc1.42E033",
    level: 51,
    depth: 8,
  },
  {
    codec: "h264",
    profile: "Constrained Baseline",
    cs: "avc1.42E033",
    level: 51,
    depth: 8,
  },
  { codec: "h264", profile: "Main", cs: "avc1.4D4033", level: 51, depth: 8 },
  { codec: "h264", profile: "High", cs: "avc1.640033", level: 51, depth: 8 },
  {
    codec: "hevc",
    profile: "Main",
    cs: "hvc1.1.6.L153.B0",
    level: 153,
    depth: 8,
  },
  {
    codec: "hevc",
    profile: "Main 10",
    cs: "hvc1.2.4.L153.B0",
    level: 153,
    depth: 10,
  },
  {
    codec: "vp9",
    profile: "Profile 0",
    cs: "vp09.00.50.08",
    level: 0,
    depth: 8,
  },
  {
    codec: "vp9",
    profile: "Profile 2",
    cs: "vp09.02.50.10",
    level: 0,
    depth: 10,
  },
  { codec: "av1", profile: "Main", cs: "av01.0.13M.10", level: 0, depth: 10 },
];
const SIZES = [
  [3840, 2160],
  [1920, 1080],
  [1280, 720],
];
const AUDIO = {
  aac: 'audio/mp4; codecs="mp4a.40.2"',
  ac3: 'audio/mp4; codecs="ac-3"',
  eac3: 'audio/mp4; codecs="ec-3"',
  flac: 'audio/mp4; codecs="flac"',
  opus: 'audio/webm; codecs="opus"',
  mp3: "audio/mpeg",
  vorbis: 'audio/webm; codecs="vorbis"',
  alac: 'audio/mp4; codecs="alac"',
};
const CONTAINERS = {
  mp4: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  flac: "audio/flac",
  mp3: "audio/mpeg",
};

/**
 * The spec's CapabilitySnapshot as this device reads it. env: canDisplay is
 * CastReceiverContext.canDisplayType, mse MediaSource.isTypeSupported,
 * canPlayType a video element's, hdr the IS_HDR_SUPPORTED capability.
 * Network is a placeholder: only the sender knows its path and quality pick.
 */
export function snapshot(env) {
  const found = new Map();
  for (const p of PROBES) {
    const size = SIZES.find(([w, h]) => env.canDisplay("video/mp4", p.cs, w, h, 30));
    if (!size) continue;
    const [w, h] = size;
    const d = found.get(p.codec) ?? {
      codec: p.codec,
      profiles: [],
      maxLevel: 0,
      hardware: true,
      maxWidth: 1,
      maxHeight: 1,
      maxFrameRate: 30,
      maxBitDepth: 8,
      hdrFormats: [],
    };
    d.profiles.push(p.profile);
    d.maxLevel = Math.max(d.maxLevel, p.level) || undefined;
    d.maxWidth = Math.max(d.maxWidth, w);
    d.maxHeight = Math.max(d.maxHeight, h);
    if (env.canDisplay("video/mp4", p.cs, w, h, 60)) d.maxFrameRate = 60;
    d.maxBitDepth = Math.max(d.maxBitDepth, p.depth);
    // HDR10 output needs a 10-bit decode and an HDR display.
    if (p.depth >= 10 && env.hdr && !d.hdrFormats.includes("hdr10")) d.hdrFormats.push("hdr10");
    found.set(p.codec, d);
  }
  const videoCodecs = [...found.values()];
  const [width, height] = SIZES.find(([w, h]) =>
    PROBES.some((p) => env.canDisplay("video/mp4", p.cs, w, h, 30)),
  ) ?? [1280, 720];
  const audioCodecs = Object.keys(AUDIO).filter((k) => env.mse(AUDIO[k]));
  // A Chromecast plays Dolby only as a bitstream to an HDMI sink that takes it.
  const passthroughCodecs = audioCodecs.filter((c) => c === "ac3" || c === "eac3");
  return {
    decoder: {
      protocols: ["http", "hls"],
      containers: Object.keys(CONTAINERS).filter((k) => env.canPlayType(CONTAINERS[k]) !== ""),
      videoCodecs,
      audioCodecs,
      // Side-loaded text tracks are WebVTT only.
      subtitleFormats: ["webvtt"],
      // receiver.js sets FMP4 on every HLS load, so it takes no MPEG-TS.
      segmentFormats: ["fmp4"],
    },
    display: {
      width,
      height,
      refreshRate: 60,
      hdrFormats: env.hdr ? ["hdr10"] : [],
    },
    audioRoute: {
      channels: passthroughCodecs.length ? 6 : 2,
      passthroughCodecs,
    },
    network: {
      discoveredLocally: false,
      metered: false,
      lowData: false,
      vpn: false,
      auto: true,
    },
  };
}

const abs = (server, url) => (url.startsWith("/") ? server + url : url);

/** The receiver endpoints' base for a stream key. */
export const keyUrl = (server, key) =>
  `${server}/api/v2/playback/streams/${encodeURIComponent(key)}`;

/**
 * The LOAD a sender's customData {server, stream, sessionId} asks for;
 * undefined without one. currentTime is the LOAD's own, in seconds.
 */
export function loadPlan(customData, currentTime) {
  const s = customData?.stream;
  if (!customData?.server || !s?.streamUrl || !s.streamKey) return undefined;
  const server = customData.server.replace(/\/+$/, "");
  const tracks = (s.sidecars ?? []).map((c, i) => ({
    trackId: i + 1,
    url: abs(server, c.url),
    name: c.title || c.language || "Subtitles",
    language: c.language,
  }));
  // As the web player: the server's full track when it sent one, else the forced one.
  const shown =
    (s.sidecars ?? []).findIndex((c) => !c.forced) + 1 ||
    (s.sidecars ?? []).findIndex((c) => c.forced) + 1;
  return {
    key: s.streamKey,
    server,
    url: abs(server, s.streamUrl),
    hls: s.streamKind === "hls",
    // A live stream starts at its live edge.
    currentTime: s.live ? undefined : (currentTime ?? s.positionMs / 1000),
    tracks,
    activeTrackIds: shown ? [shown] : [],
    image: `${keyUrl(server, s.streamKey)}/artwork`,
  };
}

/** What a MEDIA_FINISHED endedReason asks of the receiver; station is a LIVE load. */
export function finished(reason, station) {
  if (reason === "END_OF_STREAM") return station ? "retune" : "finished";
  if (reason === "STOPPED") return "stopped";
  if (reason === "ERROR") return "recover";
  return "ignore";
}

/** The retune endpoint's answer, as the next step. */
export function afterRetune(status, body, now) {
  if (status === 201) return { do: "load", stream: body.stream, onAir: body.onAir };
  if (status === 409 && body?.code === "off_air" && body.resumesAt)
    return { do: "wait", ms: Math.max(0, Date.parse(body.resumesAt) - now) };
  return { do: "end" };
}

/** After a media error: the server's fallback entry when it moved to one, else the end. */
export function afterError(currentUrl, status, body) {
  return status === 200 && body?.streamUrl && body.streamUrl !== currentUrl
    ? { do: "load", stream: body }
    : { do: "end" };
}

const titleOf = (item) => item?.metadata?.title ?? item?.parsedTitle;

/** Title and subtitle of the program a retune tuned in to. */
export function stationMetadata(onAir) {
  const n = onAir?.now;
  if (!n) return {};
  if (n.song) return { title: n.song.title, subtitle: n.song.artistName };
  if (n.video) return { title: n.video.title, subtitle: n.video.channelTitle };
  return { title: titleOf(n.item), subtitle: titleOf(n.show) };
}

export function positionReport(seconds, paused) {
  return { positionMs: Math.max(0, Math.round(seconds * 1000)), paused };
}
