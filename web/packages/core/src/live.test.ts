// The live-events follower against a mocked event stream.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApi } from "./api";
import { follow, type LiveEvent, type Visibility } from "./live";
import { type Handler, calls, json, mockFetch } from "./test-support";
import { uid } from "./uid";

const until = (f: () => unknown, timeout = 4000) =>
  vi.waitFor(() => expect(f()).toBeTruthy(), { timeout });
const count = (key: string) => calls.filter((c) => c.key === key).length;

/** An event stream the test feeds: each poll with a cursor waits for the next batch. */
function stream() {
  let n = 0;
  let waiting: ((r: unknown) => void) | undefined;
  const asked: string[] = [];
  return {
    asked,
    route: (_b: unknown, url: URL) => {
      asked.push(url.searchParams.get("after") ?? "");
      if (!url.searchParams.has("after")) return { cursor: `c${n}`, resync: false, events: [] };
      return new Promise((done) => (waiting = done));
    },
    /** Answers the held poll. */
    say: async (events: Partial<LiveEvent>[], resync = false) => {
      await until(() => waiting);
      const done = waiting!;
      waiting = undefined;
      done({ cursor: `c${++n}`, resync, events });
    },
    held: () => !!waiting,
  };
}

let stop: (() => void) | undefined;
let state: "hidden" | "visible" = "visible";
const watchers = new Set<() => void>();
const visibility: Visibility = {
  hidden: () => state === "hidden",
  subscribe: (f) => (watchers.add(f), () => void watchers.delete(f)),
};
const hide = (s: "hidden" | "visible") => {
  state = s;
  watchers.forEach((f) => f());
};
beforeEach(() => {
  calls.length = 0;
});
afterEach(() => {
  stop?.();
  stop = undefined;
  hide("visible");
});

describe("follow", () => {
  const heard: LiveEvent[][] = [];
  const start = (
    routes: Record<string, Handler | unknown>,
    sleep?: (ms: number) => Promise<void>,
    signedOut?: () => void,
  ) => {
    heard.length = 0;
    stop = follow(createApi({ baseUrl: "http://x/api/v2", fetch: mockFetch(routes) }), {
      onEvents: (e) => heard.push(e),
      visibility,
      sleep,
      signedOut,
    });
  };

  it("asks for a cursor, then holds a poll from each answer's cursor and tells what it hears", async () => {
    const s = stream();
    start({ "GET /events": s.route });
    await s.say([{ kind: "watch_state", itemId: uid(10) }]);
    await until(() => heard.length === 1);
    expect(heard[0]).toEqual([{ kind: "watch_state", itemId: uid(10) }]);
    await s.say([]);
    await s.say([{ kind: "station", stationId: uid(4) }, { kind: "playlist" }]);
    await until(() => heard.length === 2);
    expect(heard[1].map((e) => e.kind)).toEqual(["station", "playlist"]);
    await until(() => s.asked.length > 3);
    expect(s.asked.slice(0, 4)).toEqual(["", "c0", "c1", "c2"]);
  });

  it("follows library, household and progress events, which the server sends only to a client that asks", async () => {
    const kinds: string[][] = [];
    const s = stream();
    start({
      "GET /events": (b: unknown, url: URL) => (
        kinds.push(url.searchParams.getAll("kinds")),
        s.route(b, url)
      ),
    });
    await s.say([{ kind: "library", libraryId: uid(1) }]);
    await until(() => heard.length === 1);
    expect(kinds.slice(0, 2)).toEqual([
      ["library", "household", "progress"],
      ["library", "household", "progress"],
    ]);
  });

  it("tells a resync as an empty batch: reload everything shown", async () => {
    const s = stream();
    start({ "GET /events": s.route });
    await s.say([], true);
    await until(() => heard.length === 1);
    expect(heard[0]).toEqual([]);
  });

  it("asks a failed poll again from the same cursor after a growing wait", async () => {
    const waits: number[] = [];
    let fail = 3;
    const s = stream();
    start(
      {
        "GET /events": (b: unknown, url: URL) =>
          url.searchParams.has("after") && fail-- > 0
            ? json({ code: "internal", message: "x" }, 500)
            : s.route(b, url),
      },
      async (ms) => void waits.push(ms),
    );
    await s.say([{ kind: "playlist" }]);
    await until(() => heard.length === 1);
    expect(waits).toEqual([1000, 2000, 4000]);
    expect(calls.filter((c) => new URLSearchParams(c.query).get("after") === "c0").length).toBe(4);
  });

  it("asks again after a proxy's 408 or 429, which are not a refusal", async () => {
    const waits: number[] = [];
    const answers = [429, 408];
    const s = stream();
    start(
      {
        "GET /events": (b: unknown, url: URL) =>
          url.searchParams.has("after") && answers.length
            ? json({ code: "x", message: "x" }, answers.shift())
            : s.route(b, url),
      },
      async (ms) => void waits.push(ms),
    );
    await s.say([{ kind: "playlist" }]);
    await until(() => heard.length === 1);
    expect(waits).toEqual([1000, 2000]);
  });

  it("gives up only on a device signed out, and asks again after any other refusal", async () => {
    const signedOut = vi.fn();
    start(
      { "GET /events": () => json({ code: "x", message: "x" }, 401) },
      async () => {},
      signedOut,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(count("GET /events")).toBe(1);
    expect(signedOut).toHaveBeenCalledOnce();
    stop!();
    for (const status of [400, 403, 404]) {
      const waits: number[] = [];
      const answers = [status, status];
      const s = stream();
      start(
        {
          "GET /events": (b: unknown, url: URL) =>
            answers.length ? json({ code: "x", message: "x" }, answers.shift()) : s.route(b, url),
        },
        async (ms) => void waits.push(ms),
        signedOut,
      );
      await s.say([{ kind: "playlist" }]);
      await until(() => heard.length === 1);
      expect(waits).toEqual([1000, 2000]);
      stop!();
    }
    expect(signedOut).toHaveBeenCalledOnce();
  });

  it("stops asking once stopped", async () => {
    const s = stream();
    start({ "GET /events": s.route });
    await until(() => s.held());
    stop!();
    await s.say([{ kind: "playlist" }]);
    await new Promise((r) => setTimeout(r, 20));
    expect(heard).toEqual([]);
    expect(s.asked).toEqual(["", "c0"]);
  });

  it("stops in the background, and on return reloads once and follows from a new cursor", async () => {
    const s = stream();
    start({ "GET /events": s.route });
    await until(() => s.held());
    hide("hidden");
    await s.say([{ kind: "playlist" }]);
    await new Promise((r) => setTimeout(r, 20));
    expect(heard).toEqual([]);
    expect(s.asked).toEqual(["", "c0"]);
    hide("visible");
    await until(() => s.asked.length === 4);
    expect(heard).toEqual([[]]);
    expect(s.asked.slice(2)).toEqual(["", "c1"]);
  });
});
