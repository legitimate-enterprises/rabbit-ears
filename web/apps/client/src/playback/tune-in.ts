// Tuning in to a station: a session on its live stream, or what it shows while off the air.
import { ApiError, ok, type Api } from "@rabbit-ears/core";
import { setServerSkew, type OnAir } from "@rabbit-ears/core/stations";
import type { Snapshot } from "./capabilities";
import { Playback } from "./playback";

export type Tuned =
  | { state: "on_air"; pb: Playback; onAir: OnAir }
  | { state: "between_programs" | "off_schedule"; onAir: OnAir; resumesAt?: string };

/**
 * Tunes in to a video station: a session on its live stream, whose onAir has no now while an
 * ident plays, or, when the station is off the air, what it shows instead and when to ask again.
 */
export async function tuneIn(
  api: Api,
  stationId: string,
  snapshot: () => Promise<Snapshot>,
): Promise<Tuned> {
  const pb = new Playback(api, { stationId, snapshot, live: true });
  try {
    await pb.start();
    const { now, positionMs } = pb.onAir!;
    // The live position is how far the server's clock was into the program when it answered.
    if (now && positionMs !== undefined)
      setServerSkew(Date.parse(now.startsAt) + positionMs - Date.now());
    return { state: "on_air", pb, onAir: pb.onAir! };
  } catch (e) {
    if (!(e instanceof ApiError && e.code === "off_air")) throw e;
    const r = await api.GET("/stations/{stationId}", { params: { path: { stationId } } });
    const date = Date.parse(r.response.headers.get("Date") ?? "");
    if (date) setServerSkew(date - Date.now());
    const { onAir } = await ok(Promise.resolve(r));
    // A program that started since the refusal is next, joined by the call at resumesAt.
    if (onAir.status === "on_air")
      return {
        state: "between_programs",
        onAir: {
          status: "between_programs",
          next: onAir.now,
          upNext: [onAir.now!, ...onAir.upNext].slice(0, 10),
        },
        resumesAt: e.resumesAt,
      };
    return { state: onAir.status, onAir, resumesAt: e.resumesAt };
  }
}
