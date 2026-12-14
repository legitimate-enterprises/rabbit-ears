import { describe, expect, it } from "vitest";
import { createApi } from "@rabbit-ears/core";
import { uid } from "@rabbit-ears/core/uid";
import { untilMs } from "@rabbit-ears/core/stations";
import { tuneIn } from "./tune-in";

// Local wall-clock instants, so the expectations hold in any time zone.
const local = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).toISOString();

const ts = "2026-01-01T00:00:00Z";
const movie = (id: number, name: string, startsAt: string, extra = {}) => ({
  itemId: uid(id),
  editionId: uid(id * 10),
  kind: "movie" as const,
  startsAt,
  endsAt: startsAt,
  durationMs: 6_000_000,
  item: {
    id: uid(id),
    posterUrl: `/api/v2/artwork/w500/${uid(id)}.jpg`,
    backdropUrl: `/api/v2/artwork/w1280/${uid(id)}.jpg`,
    libraryId: uid(1),
    kind: "movie" as const,
    parsedTitle: name,
    addedAt: ts,
    createdAt: ts,
    modifiedAt: ts,
  },
  ...extra,
});
describe("tuneIn", () => {
  const json = (b: unknown, status: number) =>
    new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  const station = (onAir: unknown) => ({
    id: uid(4),
    name: "The Big Screen",
    kind: "movies",
    ownerId: uid(1),
    householdId: uid(1),
    mine: true,
    playlistId: uid(9),
    order: "playlist",
    visibility: "household",
    days: [],
    times: [],
    onAir,
    createdAt: ts,
    modifiedAt: ts,
  });
  const stream = {
    sessionId: uid(7),
    entry: { position: 0, verdict: "direct_play", videoAction: "copy", audioAction: "copy" },
    streamUrl: "/s",
    streamKind: "file",
    positionMs: 1234,
    negotiated: { verdict: "direct_play" },
    rungs: [],
    sidecars: [],
  };
  const api = (playback: () => Response, onAir: unknown = {}, date?: string) => {
    const sent: { key: string; body?: unknown }[] = [];
    const fetch = async (req: Request) => {
      const key = `${req.method} ${new URL(req.url).pathname}`;
      sent.push({ key, body: req.method === "POST" ? await req.json() : undefined });
      if (key === `POST /api/v2/stations/${uid(4)}/playback`) return playback();
      if (key === `GET /api/v2/stations/${uid(4)}`) {
        const r = json(station(onAir), 200);
        if (date) r.headers.set("Date", date);
        return r;
      }
      return json({ code: "not_found", message: key }, 404);
    };
    return { api: createApi({ baseUrl: "http://x/api/v2", fetch }), sent };
  };
  const snapshot = async () => ({ decoder: {} }) as never;

  it("on air starts a session on the station's live stream", async () => {
    const now = movie(1, "On", ts);
    const { api: a, sent } = api(() =>
      json({ stream, onAir: { status: "on_air", now, upNext: [] } }, 201),
    );
    const t = await tuneIn(a, uid(4), snapshot);
    expect(t.state).toBe("on_air");
    if (t.state !== "on_air") return;
    expect(t.pb.stream.sessionId).toBe(uid(7));
    expect(t.onAir.now?.itemId).toBe(uid(1));
    expect(sent[0].body).toEqual({ snapshot: { decoder: {} }, live: true });
  });

  it("tuned in to an ident, it plays with no program on", async () => {
    const next = movie(2, "Next", local(15, 16));
    const { api: a } = api(() =>
      json({ stream, onAir: { status: "between_programs", next, upNext: [next] } }, 201),
    );
    const t = await tuneIn(a, uid(4), snapshot);
    expect(t.state).toBe("on_air");
    expect(t.onAir.now).toBeUndefined();
    expect(t.onAir.next?.itemId).toBe(uid(2));
  });

  it("off air between programs shows what is next and asks again at resumesAt", async () => {
    const next = movie(2, "Next", local(15, 16));
    const { api: a } = api(
      () => json({ code: "off_air", message: "off", resumesAt: next.startsAt }, 409),
      { status: "between_programs", next, upNext: [next] },
    );
    const t = await tuneIn(a, uid(4), snapshot);
    expect(t).toMatchObject({ state: "between_programs", resumesAt: next.startsAt });
    expect(t.onAir.next?.itemId).toBe(uid(2));
  });

  it("off air outside the schedule is off schedule", async () => {
    const { api: a } = api(
      () => json({ code: "off_air", message: "off", resumesAt: local(20, 22) }, 409),
      {
        status: "off_schedule",
        next: movie(2, "Next", local(20, 22)),
        upNext: [movie(2, "Next", local(20, 22))],
      },
    );
    expect((await tuneIn(a, uid(4), snapshot)).state).toBe("off_schedule");
  });

  it("off air with nothing scheduled asks again never", async () => {
    const { api: a } = api(() => json({ code: "off_air", message: "off" }, 409), {
      status: "off_schedule",
      upNext: [],
    });
    const t = await tuneIn(a, uid(4), snapshot);
    expect(t.state).toBe("off_schedule");
    expect(t.state !== "on_air" && t.resumesAt).toBeUndefined();
  });

  it("an answer that just went on air still waits for the next call", async () => {
    const now = movie(2, "Next", local(15, 16));
    const { api: a } = api(
      () => json({ code: "off_air", message: "off", resumesAt: now.startsAt }, 409),
      { status: "on_air", now, positionMs: 0, upNext: [] },
    );
    const t = await tuneIn(a, uid(4), snapshot);
    expect(t.state).toBe("between_programs");
    expect(t.onAir).toEqual({ status: "between_programs", next: now, upNext: [now] });
  });

  // A browser clock 30 seconds ahead of the server's.
  const server = () => Date.now() - 30_000;
  const iso = (ms: number) => new Date(ms).toISOString();

  it("times the program on air by the server's clock", async () => {
    const at = server();
    const now = movie(1, "On", iso(at - 60_000), { endsAt: iso(at + 5000) });
    const { api: a } = api(() =>
      json({ stream, onAir: { status: "on_air", now, positionMs: 60_000, upNext: [] } }, 201),
    );
    await tuneIn(a, uid(4), snapshot);
    expect(untilMs(now.endsAt)).toBeGreaterThan(4500);
  });

  it("times off air by the Date of the answer that carried the schedule", async () => {
    const at = server();
    const next = movie(2, "Next", iso(at + 5000));
    const { api: a } = api(
      () => json({ code: "off_air", message: "off", resumesAt: next.startsAt }, 409),
      { status: "between_programs", next, upNext: [next] },
      new Date(at).toUTCString(),
    );
    await tuneIn(a, uid(4), snapshot);
    // Date has whole seconds, so the wait is up to a second long, never short.
    expect(untilMs(next.startsAt)).toBeGreaterThan(4500);
    expect(untilMs(next.startsAt)).toBeLessThanOrEqual(6000);
  });

  it("passes any other refusal on", async () => {
    const { api: a } = api(() => json({ code: "conflict", message: "nothing plays" }, 409));
    await expect(tuneIn(a, uid(4), snapshot)).rejects.toMatchObject({
      status: 409,
      code: "conflict",
    });
  });
});
