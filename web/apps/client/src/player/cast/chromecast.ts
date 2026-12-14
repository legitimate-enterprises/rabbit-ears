// The Chromecast output: the Cast sender SDK finds receivers and holds the Cast session,
// sender.ts starts and follows the cast playback session, and the SDK's remote player is what
// the controls drive. Closing the player leaves the receiver playing, as a phone's player does.
import { ok, type Api } from "@rabbit-ears/core";
import { report, toast } from "@rabbit-ears/web-ui";
import type { Handover, Output, OutputStart, RemoteHooks, RemoteOutput } from "../remote-output";
import {
  CAST_APP_ID,
  castSyncSeek,
  castTracks,
  startCasting,
  type CastApi,
  type CastMedia,
  type CastSession,
  type CastStart,
  type Casting,
} from "./sender";

const SDK_URL = "https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1";

type Listener = (e: { sessionState?: string }) => void;
interface Session extends CastSession {
  getMediaSession(): {
    editTracksInfo(req: object, done: () => void, fail: (e: unknown) => void): void;
  } | null;
  endSession(stopCasting: boolean): void;
}
interface Context {
  setOptions(o: { receiverApplicationId: string }): void;
  addEventListener(type: string, fn: Listener): void;
  removeEventListener(type: string, fn: Listener): void;
  getCastState(): string;
  getCurrentSession(): Session | null;
  requestSession(): Promise<unknown>;
}
/** The receiver's media status, which the controller's commands change. */
interface RemotePlayer {
  isConnected: boolean;
  isPaused: boolean;
  currentTime: number;
  duration: number;
  volumeLevel: number;
  isMuted: boolean;
}
interface Controller {
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
  playOrPause(): void;
  seek(): void;
  setVolumeLevel(): void;
  muteOrUnmute(): void;
  stop(): void;
}
/** The slice of the Cast sender SDK, `cast.framework` and `chrome.cast.media`, this output uses. */
export interface CastSdk {
  framework: {
    CastContext: { getInstance(): Context };
    RemotePlayer: new () => RemotePlayer;
    RemotePlayerController: new (player: RemotePlayer) => Controller;
    CastContextEventType: { CAST_STATE_CHANGED: string; SESSION_STATE_CHANGED: string };
    CastState: { NO_DEVICES_AVAILABLE: string };
    SessionState: { SESSION_STARTED: string; SESSION_ENDED: string };
    RemotePlayerEventType: { ANY_CHANGE: string };
  };
  media: CastMedia & { EditTracksInfoRequest: new (activeTrackIds: number[]) => object };
}
type CastWindow = Window & {
  __onGCastApiAvailable?: (yes: boolean) => void;
  cast?: { framework: CastSdk["framework"] };
  chrome?: { cast: { media: CastSdk["media"] } };
};

/** Whether this browser may offer Cast: a Chromium one, once the receiver is registered. */
export const castPossible = (win: object) => CAST_APP_ID !== "REPLACE_ME" && "chrome" in win;

let loading: Promise<CastSdk | undefined> | undefined;
/** Loads the sender SDK once and sets the receiver; undefined where the browser cannot cast. */
export function castSdk(win: Window = window): Promise<CastSdk | undefined> {
  return (loading ??= new Promise((resolve) => {
    const w = win as CastWindow;
    w.__onGCastApiAvailable = (yes) => {
      if (!yes || !w.cast || !w.chrome) return resolve(undefined);
      w.cast.framework.CastContext.getInstance().setOptions({ receiverApplicationId: CAST_APP_ID });
      resolve({ framework: w.cast.framework, media: w.chrome.cast.media });
    };
    const script = win.document.createElement("script");
    script.src = SDK_URL;
    script.onerror = () => resolve(undefined);
    win.document.head.append(script);
  }));
}

const castApi = (api: Api): CastApi => ({
  health: () => ok(api.GET("/health")),
  startPlayback: (body) => ok(api.POST("/playback/sessions", { body })),
  startStationPlayback: (stationId, body) =>
    ok(api.POST("/stations/{stationId}/playback", { params: { path: { stationId } }, body })),
});

function castStart(s: OutputStart): CastStart {
  if (s.kind === "station") {
    const { kind, stationId, ...request } = s;
    return { kind, stationId, request };
  }
  const { kind, ...request } = s;
  return { kind, request };
}

export function chromecast(sdk: () => Promise<CastSdk | undefined> = castSdk): RemoteOutput {
  return {
    label: "Cast",
    icon: "cast",
    attach(_video, handover, hooks) {
      let disposed = false;
      let cast: ReturnType<typeof connect> | undefined;
      void sdk().then((s) => {
        if (s && !disposed) cast = connect(s, handover, hooks);
      });
      return {
        pick: () => cast?.pick(),
        dispose() {
          disposed = true;
          cast?.dispose();
        },
      };
    },
  };
}

function connect(s: CastSdk, handover: () => Handover, hooks: RemoteHooks) {
  const f = s.framework;
  const context = f.CastContext.getInstance();
  const player = new f.RemotePlayer();
  const controller = new f.RemotePlayerController(player);
  let casting: Casting | undefined;
  let starting = false;
  let disposed = false;
  // The receiver's last position, which a session's end hands back to local playback.
  let lastMs = 0;

  const output: Output = {
    state: () => ({
      paused: player.isPaused,
      positionMs: player.currentTime * 1000,
      durationMs: player.duration > 0 ? player.duration * 1000 : NaN,
      volume: player.volumeLevel,
      muted: player.isMuted,
    }),
    play: () => void (player.isPaused && controller.playOrPause()),
    pause: () => void (!player.isPaused && controller.playOrPause()),
    seek(ms) {
      player.currentTime = ms / 1000;
      controller.seek();
    },
    setVolume(v) {
      player.volumeLevel = v;
      controller.setVolumeLevel();
    },
    setMuted: (m) => void (player.isMuted !== m && controller.muteOrUnmute()),
    textTrack(trackId, off) {
      if (!casting) return;
      const req = new s.media.EditTracksInfoRequest(castTracks(casting.stream, trackId, off));
      context
        .getCurrentSession()
        ?.getMediaSession()
        ?.editTracksInfo(
          req,
          () => {},
          (e) => report("cast", e),
        );
    },
    async apply(u) {
      await casting?.apply(u);
      hooks.stream(u.stream);
    },
    syncSeek(groupMs) {
      const to = castSyncSeek(player.currentTime * 1000, groupMs);
      if (to !== undefined) output.seek(to);
    },
    stop: () => controller.stop(),
  };

  /** Hands playback back: at positionMs locally, or nowhere when what played finished. */
  const finish = (positionMs?: number) => {
    if (!casting) return;
    casting.dispose();
    casting = undefined;
    hooks.ended(positionMs);
  };

  async function cast(session: Session) {
    if (casting || starting) return;
    starting = true;
    const h = handover();
    let localEnded = false;
    try {
      const c = await startCasting(
        { session, media: s.media, api: castApi(h.api), ownBase: h.baseUrl },
        castStart(h.start),
        {
          title: h.title,
          subtitle: h.subtitle,
          fileType: h.fileType,
          network: h.network,
          endLocal: () => ((localEnded = true), h.endLocal()),
          onStream: (stream) => hooks.stream(stream),
          onEnded: (e) => finish(e.reason === "finished" ? undefined : e.positionMs),
        },
      );
      if (disposed) return c.dispose();
      casting = c;
    } catch (e) {
      report("cast", e);
      toast(`Could not cast: ${(e as Error).message}`);
      if (localEnded && !disposed) hooks.ended(h.start.kind === "item" ? h.start.positionMs : 0);
      return;
    } finally {
      starting = false;
    }
    lastMs = casting.stream.positionMs;
    hooks.connected(output);
    hooks.stream(casting.stream);
  }

  const castState = () =>
    hooks.available(context.getCastState() !== f.CastState.NO_DEVICES_AVAILABLE);
  const sessionState: Listener = (e) => {
    const session = context.getCurrentSession();
    if (e.sessionState === f.SessionState.SESSION_STARTED && session) void cast(session);
    else if (e.sessionState === f.SessionState.SESSION_ENDED) finish(lastMs);
  };
  const changed = () => {
    if (!casting) return;
    if (player.isConnected) lastMs = player.currentTime * 1000;
    hooks.changed();
  };
  const E = f.CastContextEventType;
  context.addEventListener(E.CAST_STATE_CHANGED, castState);
  context.addEventListener(E.SESSION_STATE_CHANGED, sessionState);
  controller.addEventListener(f.RemotePlayerEventType.ANY_CHANGE, changed);
  castState();

  return {
    pick() {
      const session = context.getCurrentSession();
      if (casting) session?.endSession(true);
      else if (session) void cast(session);
      // Dismissing the SDK's receiver picker rejects with "cancel".
      else
        context
          .requestSession()
          .catch((e) => e !== "cancel" && toast(`Could not cast: ${String(e)}`));
    },
    dispose() {
      disposed = true;
      context.removeEventListener(E.CAST_STATE_CHANGED, castState);
      context.removeEventListener(E.SESSION_STATE_CHANGED, sessionState);
      controller.removeEventListener(f.RemotePlayerEventType.ANY_CHANGE, changed);
      casting?.dispose();
      casting = undefined;
    },
  };
}
