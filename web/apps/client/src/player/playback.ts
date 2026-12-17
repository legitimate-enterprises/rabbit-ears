// One playback session against the server: starts it with the current
// snapshot, forwards group changes, reports position, and walks the plan on
// failure. The DOM player drives it; nothing here touches the document.
import type { Api, Schemas } from "@rabbit-ears/core";
import { ok, ApiError } from "@rabbit-ears/core";
import { AUTO, type Quality, type Stream } from "@rabbit-ears/core/quality";
import { tuneIn } from "@rabbit-ears/core/stations";
import type { Groups, Snapshot } from "./capabilities";
import { deviceSnapshot } from "./device";
import { movedTo } from "./handoff";

type Update = Schemas["PlaybackUpdate"];

interface Common {
  snapshot: () => Promise<Snapshot>;
  audioTrackId?: string;
  subtitleTrackId?: string;
}
interface ItemOptions extends Common {
  profileId: string;
  itemId: string;
  /** Absent plays the default edition. */
  editionId?: string;
  positionMs?: number;
  /** A playlist's play-order row to play, which moves the profile's progress through it. */
  playlistId?: string;
  index?: number;
  /** A TMDB collection the movie plays in, which moves the profile's progress through it. */
  collectionId?: string;
}
/** Tunes in: the server picks the program and the live position. */
interface StationOptions extends Common {
  stationId: string;
  /** Asks for the station's continuous stream, which a video station has. */
  live?: boolean;
}
type StartOptions = ItemOptions | StationOptions;

/**
 * A pause at least this long reports before playing on: the server ends a session 30 minutes
 * after its last report, and a pause sends none after its own. A shorter one plays on at once.
 */
export const LONG_PAUSE_MS = 20 * 60_000;

// Tabs share one device, whose other session the server ends when one starts.
const tabs = new BroadcastChannel("rabbit-ears.playback");
let heard = 0;
tabs.addEventListener("message", () => heard++);

export class Playback {
  stream!: Stream;
  /** What the viewer last picked; sent again with every network group. */
  choice: Quality = AUTO;
  /** What a station is doing, from tuning in. */
  onAir?: Schemas["StationOnAir"];
  // Set by starting again after the server ended the session; an answer from the new one clears it.
  private again = false;
  // Starts heard from other tabs when this one last started.
  private heard = 0;

  constructor(
    private api: Api,
    private o: StartOptions,
  ) {}

  async start(positionMs?: number): Promise<Stream> {
    const o = this.o;
    this.heard = heard;
    tabs.postMessage("start");
    if ("stationId" in o) {
      const t = await ok(
        this.api.POST("/stations/{stationId}/playback", {
          params: { path: { stationId: o.stationId } },
          body: {
            audioTrackId: o.audioTrackId,
            subtitleTrackId: o.subtitleTrackId,
            snapshot: await o.snapshot(),
            live: o.live,
          },
        }),
      );
      this.onAir = t.onAir;
      this.stream = t.stream;
    } else
      this.stream = await ok(
        this.api.POST("/playback/sessions", {
          body: {
            profileId: o.profileId,
            itemId: o.itemId,
            editionId: o.editionId,
            audioTrackId: o.audioTrackId,
            subtitleTrackId: o.subtitleTrackId,
            positionMs: positionMs ?? o.positionMs,
            playlistId: o.playlistId,
            index: o.playlistId ? o.index : undefined,
            collectionId: o.collectionId,
            snapshot: await o.snapshot(),
          },
        }),
      );
    return this.stream;
  }

  private get path() {
    return { params: { path: { sessionId: this.stream.sessionId } } };
  }
  private take(u: Update): Update {
    this.stream = u.stream;
    return u;
  }

  /**
   * Reports the position first: group updates carry none, so the server resumes from it. keepalive
   * outlives the page. Answers the status, 404 once the server has ended the session.
   */
  async position(positionMs: number, paused = false, keepalive = false) {
    const { response } = await this.api.PUT("/playback/sessions/{sessionId}/position", {
      ...this.path,
      body: { positionMs: Math.max(0, Math.round(positionMs)), paused },
      keepalive,
    });
    if (response.ok) this.again = false;
    return response.status;
  }

  /**
   * Reports positionMs before playing on after a pause the session may not have outlived, or
   * before a change: one the server ended starts again there. A report that cannot reach the
   * server goes on.
   */
  async resume(positionMs: number): Promise<Update | undefined> {
    const status = await this.position(positionMs).catch(() => undefined);
    return status === 404 && !this.again ? this.restart(positionMs) : undefined;
  }

  /** Re-sends only the groups that changed, at the given position. */
  async groups(c: Partial<Groups>, positionMs: number): Promise<Update | undefined> {
    if (c.network) this.choice = c.network.auto ? AUTO : { maxBitrate: c.network.maxBitrate };
    // A session started again reads every group afresh in its snapshot.
    const again = await this.resume(positionMs);
    if (again) return again;
    let last: Update | undefined;
    if (c.display)
      last = this.take(
        await ok(
          this.api.PUT("/playback/sessions/{sessionId}/display", { ...this.path, body: c.display }),
        ),
      );
    if (c.audioRoute)
      last = this.take(
        await ok(
          this.api.PUT("/playback/sessions/{sessionId}/audio-route", {
            ...this.path,
            body: c.audioRoute,
          }),
        ),
      );
    if (c.network)
      last = this.take(
        await ok(
          this.api.PUT("/playback/sessions/{sessionId}/network", { ...this.path, body: c.network }),
        ),
      );
    return last;
  }

  /** The viewer picked a quality: the network group saying so, resumed at positionMs. */
  async quality(network: Schemas["NetworkPathCapabilities"], positionMs: number) {
    return this.groups({ network }, positionMs);
  }

  /** The pick replaces the session's whole selection, and a session started again keeps it. */
  async tracks(sel: Schemas["TrackSelection"], positionMs: number) {
    this.o.audioTrackId = sel.audioTrackId;
    this.o.subtitleTrackId = sel.subtitleTrackId;
    return (
      (await this.resume(positionMs)) ??
      this.take(
        await ok(
          this.api.PUT("/playback/sessions/{sessionId}/tracks", { ...this.path, body: sel }),
        ),
      )
    );
  }

  /** Telemetry; the answer is restart when the slow loop gave Auto its floor rung. */
  async throughput(t: Schemas["ThroughputTelemetry"]) {
    return this.take(
      await ok(
        this.api.PUT("/playback/sessions/{sessionId}/throughput", { ...this.path, body: t }),
      ),
    );
  }

  /** A Watch together sync jump to positionMs, driftMs off before it, for the server's log and its stall grace. */
  async syncJumped(positionMs: number, driftMs: number) {
    await ok(
      this.api.POST("/playback/sessions/{sessionId}/events", {
        ...this.path,
        body: {
          kind: "sync_jump",
          positionMs: Math.max(0, Math.round(positionMs)),
          driftMs: Math.round(driftMs),
        },
      }),
    );
  }

  /**
   * A client failure marks this entry bad; undefined when the plan has no entry left.
   * A session the server ended starts again at positionMs, once until the new one answers,
   * unless another tab has started one since.
   */
  async failed(positionMs: number, reason: string): Promise<Update | undefined> {
    try {
      return this.take(
        await ok(
          this.api.POST("/playback/sessions/{sessionId}/events", {
            ...this.path,
            body: {
              kind: "client_failure",
              positionMs: Math.round(positionMs),
              reason: reason.slice(0, 500),
            },
          }),
        ),
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) return undefined;
      if (!(e instanceof ApiError) || e.status !== 404 || this.again) throw e;
      return this.restart(positionMs, e);
    }
  }

  private async restart(positionMs: number, cause?: unknown): Promise<Update> {
    if (heard !== this.heard) throw new Error("Another tab started playing.", { cause });
    // A session another device took with Move here is not started again.
    const to = await movedTo(this.api, this.stream.sessionId);
    if (to) throw new Error(`Moved to ${to}`, { cause });
    this.again = true;
    return { action: "restart", stream: await this.start(Math.max(0, Math.round(positionMs))) };
  }

  async end(positionMs?: number, keepalive = false) {
    if (!this.stream) return;
    const query =
      positionMs === undefined ? {} : { positionMs: Math.max(0, Math.round(positionMs)) };
    await this.api.DELETE("/playback/sessions/{sessionId}", {
      params: { path: { sessionId: this.stream.sessionId }, query },
      keepalive,
    });
  }
}

/** SRT to WebVTT, since <track> reads only the latter. */
export const srtToVtt = (srt: string) =>
  "WEBVTT\n\n" + srt.replace(/\r/g, "").replace(/(\d\d:\d\d:\d\d),(\d{3})/g, "$1.$2");

/** Tunes in to a station: a session on its live stream, or what it shows while off the air. */
export const tuneStation = (api: Api, stationId: string) =>
  tuneIn(api, stationId, async () => {
    const pb = new Playback(api, { stationId, snapshot: () => deviceSnapshot(), live: true });
    await pb.start();
    return pb;
  });
