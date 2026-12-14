/*
 * Casting from the web player: Chromecast through the Cast sender SDK, and
 * AirPlay through Safari's picker. DOM-free; the player injects the SDK, the
 * API client and the video element.
 *
 * Chromecast hooks, what the player provides and calls:
 * - Shows the Cast button while the server has an https public URL, and only
 *   on its press loads the SDK and initializes cast.framework.CastContext with
 *   CAST_APP_ID (chromecast.ts); when a session connects, calls startCasting
 *   with the CastSession, `chrome.cast.media` as `media`, an API client, the
 *   item (or station) with the current position and track
 *   choices, its network group (path and quality pick), title and subtitle,
 *   the file's MIME type for a file stream, and endLocal, which ends the
 *   local session (and stops its position reports) before the cast one starts.
 * - While casting: mirrors the receiver's media status (RemotePlayer) in its
 *   UI and sends play, pause, seek, stop, text track (castTracks) and volume
 *   as standard Cast media commands. A track or quality pick calls the usual
 *   session endpoints and passes the PlaybackUpdate to Casting.apply, which
 *   LOADs again on a restart or new subtitles. Watch Together
 *   seeks the receiver to castSyncSeek's answer.
 * - onStream: the receiver moved to a new stream (station retune, fallback);
 *   the player's menus follow it. onEnded: the receiver ended the session;
 *   the player may resume locally from positionMs with a new session.
 * - Calls Casting.dispose when the Cast session ends.
 *
 * AirPlay hooks (Safari, where airPlayAvailable is true):
 * - Starts every session with withAirPlay(display, video) as the snapshot's
 *   display, and calls watchAirPlay on the video element: it shows an AirPlay
 *   button while `available(true)`, calls pick() from it, and reloads the
 *   stream at positionMs when reload is called. dispose() on teardown.
 */
import { serverUrl, type Schemas } from "@rabbit-ears/core";

type Stream = Schemas["PlaybackStream"];
type Snapshot = Schemas["CapabilitySnapshot"];
type Display = Schemas["DisplayCapabilities"];
type Update = Schemas["PlaybackUpdate"];

/** The receiver's App ID, set once it is registered with Google; while REPLACE_ME the player offers no Cast. */
export const CAST_APP_ID = "REPLACE_ME";
export const NS = "urn:x-cast:enterprises.legitimate.rabbitears";
/** Watch Together drift a receiver may keep: each seek there costs a rebuffer. */
export const CAST_DRIFT_MS = 5000;

interface MediaInfo {
  streamType?: string;
  metadata?: unknown;
  customData?: unknown;
}
interface LoadRequest {
  currentTime?: number;
  autoplay?: boolean;
  customData?: unknown;
}
/** The slice of `chrome.cast.media` a LOAD is built from. */
export interface CastMedia {
  MediaInfo: new (contentId: string, contentType: string) => MediaInfo;
  LoadRequest: new (info: MediaInfo) => LoadRequest;
  GenericMediaMetadata: new () => { title?: string; subtitle?: string };
}
type Listener = (namespace: string, message: string) => void;
/** The slice of `cast.framework.CastSession` the sender uses. */
export interface CastSession {
  sendMessage(namespace: string, message: object): Promise<unknown>;
  addMessageListener(namespace: string, fn: Listener): void;
  removeMessageListener(namespace: string, fn: Listener): void;
  loadMedia(request: LoadRequest): Promise<unknown>;
}
export interface CastApi {
  health(): Promise<{ publicUrl?: string }>;
  startPlayback(body: Schemas["PlaybackRequest"]): Promise<Stream>;
  startStationPlayback(
    stationId: string,
    body: Schemas["StationPlaybackRequest"],
  ): Promise<Schemas["StationPlayback"]>;
}

export type CastStart =
  | { kind: "item"; request: Omit<Schemas["PlaybackRequest"], "snapshot" | "platform"> }
  | {
      kind: "station";
      stationId: string;
      request: Omit<Schemas["StationPlaybackRequest"], "snapshot" | "platform">;
    };
export interface CastOptions {
  title: string;
  subtitle?: string;
  /** The media file's MIME type, for a file stream. */
  fileType?: string;
  /** The sender's network group: the receiver knows neither the path nor the quality pick. */
  network: Schemas["NetworkPathCapabilities"];
  endLocal(): Promise<void>;
  onStream?(stream: Stream): void;
  onEnded?(ended: { reason: "finished" | "stopped" | "error"; positionMs: number }): void;
  timeoutMs?: number;
}
export interface Casting {
  readonly stream: Stream;
  apply(update: Update): Promise<void>;
  dispose(): void;
}

/** The base the receiver reaches the server at: its https public URL, as an https page may not fetch plain http; undefined without one. */
export function serverBase(publicUrl: string | undefined): string | undefined {
  return publicUrl?.startsWith("https://") ? publicUrl.replace(/\/+$/, "") : undefined;
}

export function loadRequest(
  media: CastMedia,
  server: string,
  stream: Stream,
  o: { title: string; subtitle?: string; station?: boolean; fileType?: string },
): LoadRequest {
  const type = stream.streamKind === "hls" ? "application/x-mpegurl" : (o.fileType ?? "video/mp4");
  const url = serverUrl(server, stream.streamUrl);
  if (!url) throw new Error("The stream is not on this server.");
  const info = new media.MediaInfo(url, type);
  info.streamType = o.station ? "LIVE" : "BUFFERED";
  const meta = new media.GenericMediaMetadata();
  meta.title = o.title;
  meta.subtitle = o.subtitle;
  info.metadata = meta;
  const req = new media.LoadRequest(info);
  req.currentTime = stream.positionMs / 1000;
  req.autoplay = true;
  req.customData = { server, stream, sessionId: stream.sessionId };
  return req;
}

function receiverCapabilities(session: CastSession, timeoutMs: number): Promise<Snapshot> {
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      session.removeMessageListener(NS, fn);
    };
    const fn: Listener = (_ns, message) => {
      const m = JSON.parse(message);
      if (m.type !== "capabilities") return;
      done();
      resolve(m.snapshot);
    };
    const timer = setTimeout(() => {
      done();
      reject(new Error("The Cast receiver sent no capabilities"));
    }, timeoutMs);
    session.addMessageListener(NS, fn);
    session.sendMessage(NS, { type: "getCapabilities" }).catch((e) => {
      done();
      reject(e);
    });
  });
}

export async function startCasting(
  deps: { session: CastSession; media: CastMedia; api: CastApi },
  start: CastStart,
  o: CastOptions,
): Promise<Casting> {
  const { session, media, api } = deps;
  const receiver = await receiverCapabilities(session, o.timeoutMs ?? 10_000);
  const snapshot = { ...receiver, network: o.network };
  const [health] = await Promise.all([api.health(), o.endLocal()]);
  const server = serverBase(health.publicUrl);
  if (!server) throw new Error("The server has no https public URL.");
  const station = start.kind === "station";
  const platform: Schemas["PlaybackPlatform"] = "chromecast";
  let stream =
    start.kind === "station"
      ? (
          await api.startStationPlayback(start.stationId, {
            ...start.request,
            platform,
            snapshot,
          })
        ).stream
      : await api.startPlayback({ ...start.request, platform, snapshot });
  const load = (s: Stream) => session.loadMedia(loadRequest(media, server, s, { ...o, station }));
  await load(stream);

  const fn: Listener = (_ns, message) => {
    const m = JSON.parse(message);
    if (m.type === "stream") {
      stream = m.stream;
      o.onStream?.(stream);
    } else if (m.type === "ended") o.onEnded?.({ reason: m.reason, positionMs: m.positionMs });
  };
  session.addMessageListener(NS, fn);
  return {
    get stream() {
      return stream;
    },
    async apply(u) {
      const was = stream;
      stream = u.stream;
      if (u.action === "restart" || sidecarKey(u.stream) !== sidecarKey(was)) await load(u.stream);
    },
    dispose: () => session.removeMessageListener(NS, fn),
  };
}

// A receiver gets its text tracks with a LOAD only.
const sidecarKey = (s: Stream) => s.sidecars.map((c) => `${c.trackId} ${c.url}`).join("\n");

/**
 * The receiver's active text track ids for a pick, as the local player shows tracks: trackId's,
 * else only a forced one, none when off. The receiver numbers the sidecars from 1 in order.
 */
export function castTracks(stream: Stream, trackId: string | undefined, off: boolean): number[] {
  if (off) return [];
  const i = stream.sidecars.findIndex((c) =>
    trackId === undefined ? c.forced : c.trackId === trackId,
  );
  return i < 0 ? [] : [i + 1];
}

/** Where to seek the receiver for Watch Together, or undefined within the cast drift. */
export function castSyncSeek(receiverMs: number, groupMs: number): number | undefined {
  return Math.abs(receiverMs - groupMs) > CAST_DRIFT_MS ? groupMs : undefined;
}

type AirPlayEvent = { availability?: string };
/** The Safari-only slice of HTMLVideoElement. */
export interface AirPlayVideo {
  webkitCurrentPlaybackTargetIsWireless?: boolean;
  webkitShowPlaybackTargetPicker?(): void;
  addEventListener(type: string, fn: (e: AirPlayEvent) => void): void;
  removeEventListener(type: string, fn: (e: AirPlayEvent) => void): void;
}

export const airPlayAvailable = (win: object) => "WebKitPlaybackTargetAvailabilityEvent" in win;

/** display with target airplay while the video plays on an AirPlay receiver. */
export function withAirPlay(display: Display, video: AirPlayVideo): Display {
  return video.webkitCurrentPlaybackTargetIsWireless ? { ...display, target: "airplay" } : display;
}

export function watchAirPlay(
  video: AirPlayVideo,
  hooks: {
    available(yes: boolean): void;
    display(): Display;
    sessionId(): string | undefined;
    updateDisplay(sessionId: string, display: Display): Promise<Update>;
    reload(stream: Stream, positionMs: number): void;
  },
) {
  const availability = (e: AirPlayEvent) => hooks.available(e.availability === "available");
  const route = async () => {
    const id = hooks.sessionId();
    if (!id) return;
    const u = await hooks.updateDisplay(id, withAirPlay(hooks.display(), video));
    if (u.action === "restart") hooks.reload(u.stream, u.stream.positionMs);
  };
  video.addEventListener("webkitplaybacktargetavailabilitychanged", availability);
  video.addEventListener("webkitcurrentplaybacktargetiswirelesschanged", route);
  return {
    pick: () => video.webkitShowPlaybackTargetPicker?.(),
    dispose() {
      video.removeEventListener("webkitplaybacktargetavailabilitychanged", availability);
      video.removeEventListener("webkitcurrentplaybacktargetiswirelesschanged", route);
    },
  };
}
