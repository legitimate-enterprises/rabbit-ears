// Where the player's picture and sound go. The controls drive an Output: the local <video> (and
// hls.js) by default, or a remote one (Chromecast, AirPlay) that a RemoteOutput hands the player
// once it connects. A remote output plugs in through attach: the player shows its button while
// it is available, hands over what plays, and takes playback back when the remote session ends.
import type { Api, Schemas } from "@rabbit-ears/core";
import { airPlay } from "./cast/airplay";
import { castPossible, chromecast } from "./cast/chromecast";
import { airPlayAvailable } from "./cast/sender";

type Stream = Schemas["PlaybackStream"];
type Update = Schemas["PlaybackUpdate"];
type Display = Schemas["DisplayCapabilities"];

/** What plays: an item at a position with its track choices, or a station tuned in to. */
export type OutputStart =
  | {
      kind: "item";
      profileId: string;
      itemId: string;
      editionId?: string;
      positionMs: number;
      audioTrackId?: string;
      subtitleTrackId?: string;
      playlistId?: string;
      index?: number;
      collectionId?: string;
    }
  | {
      kind: "station";
      stationId: string;
      live?: boolean;
      audioTrackId?: string;
      subtitleTrackId?: string;
    };

/** What the output plays, as the controls show it. */
export interface OutputState {
  paused: boolean;
  positionMs: number;
  /** NaN until known. */
  durationMs: number;
  volume: number;
  muted: boolean;
}

/** What the controls drive. */
export interface Output {
  state(): OutputState;
  play(): void;
  pause(): void;
  seek(ms: number): void;
  setVolume(v: number): void;
  setMuted(muted: boolean): void;
  /** Shows subtitle track trackId; undefined shows only a forced track, and off shows none. */
  textTrack(trackId: string | undefined, off: boolean): void;
  /** A session endpoint's answer to a track or quality pick: restart plays its stream. */
  apply(u: Update): Promise<void>;
  /** Watch Together's shared position, which the output seeks to when it is too far off. */
  syncSeek(groupMs: number): void;
  stop(): void;
}

/** What the player hands a remote output, read when it is asked for. */
export interface Handover {
  api: Api;
  /** The server's origin as this page reaches it; stream URLs are relative to it. */
  baseUrl: string;
  start: OutputStart;
  title: string;
  subtitle?: string;
  /** The file's MIME type, for a file stream. */
  fileType?: string;
  /** The local session, while one plays. */
  sessionId?: string;
  /** The display group the session started with. */
  display: Display;
  /** The network group: this device's path and the viewer's quality pick. */
  network: Schemas["NetworkPathCapabilities"];
  /** Ends the local session and its position reports. */
  endLocal(): Promise<void>;
}

/** What a remote output tells the player. */
export interface RemoteHooks {
  /** Whether its button shows. */
  available(yes: boolean): void;
  /** Its session connected: the controls drive output until ended. */
  connected(output: Output): void;
  /** What output plays changed; the controls read its state again. */
  changed(): void;
  /** The receiver moved to another stream, as a retune or fallback does; the menus follow it. */
  stream(s: Stream): void;
  /** Its session ended; with positionMs, local playback starts again there with a new session. */
  ended(positionMs?: number): void;
  /** The local stream must load again at positionMs, as an AirPlay route change asks. */
  reload(s: Stream, positionMs: number): void;
}

export interface RemoteOutput {
  /** Its button's name: "Cast", "AirPlay". */
  label: string;
  /** Its button's icon. */
  icon: string;
  /** The display group every session of this player starts with, given the browser's. */
  display?(d: Display, video: HTMLVideoElement): Display;
  /** Attached for the player's life; pick is its button's press. */
  attach(
    video: HTMLVideoElement,
    handover: () => Handover,
    hooks: RemoteHooks,
  ): { pick(): void; dispose(): void };
}

/** The default output: the page's own video element; apply is the player's stream loader. */
export function localOutput(video: HTMLVideoElement, apply: (u: Update) => Promise<void>): Output {
  return {
    state: () => ({
      paused: video.paused,
      positionMs: video.currentTime * 1000,
      durationMs: video.duration * 1000,
      volume: video.volume,
      muted: video.muted,
    }),
    play: () => void video.play().catch(() => {}),
    pause: () => video.pause(),
    seek: (ms) => void (video.currentTime = ms / 1000),
    setVolume: (v) => void (video.volume = v),
    setMuted: (m) => void (video.muted = m),
    textTrack: (id, off) =>
      video.querySelectorAll("track").forEach((t) => {
        const on = id === undefined ? t.dataset.forced === "true" : t.dataset.id === id;
        t.track.mode = !off && on ? "showing" : "hidden";
      }),
    apply,
    syncSeek: (ms) => void (video.currentTime = ms / 1000),
    stop: () => video.pause(),
  };
}

/** The remote outputs every player offers, in button order: those this browser can use. */
export const remoteOutputs: RemoteOutput[] = [
  ...(airPlayAvailable(window) ? [airPlay] : []),
  ...(castPossible(window) ? [chromecast()] : []),
];
