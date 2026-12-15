// Which watch changes read which queries again: item-scoped by ids, aggregate lists once a minute.
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AGGREGATE_MS, invalidateFor, type WatchScope } from "./live";

type Ev = Parameters<typeof invalidateFor>[1][number];
const ev = (e: Partial<Ev> & { kind: Ev["kind"] }) => e as Ev;

let qc: QueryClient;
let reads: Record<string, number>;
beforeEach(() => {
  vi.useFakeTimers();
  qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  reads = {};
});
afterEach(() => {
  qc.clear();
  vi.useRealTimers();
});

/** A query in view, as a mounted page holds it; hold() lets go as leaving the page does. */
async function show(
  name: string,
  meta: { live?: ["library"]; watch?: (data: never) => WatchScope },
) {
  const o = new QueryObserver(qc, {
    queryKey: [name],
    queryFn: async () => ((reads[name] = (reads[name] ?? 0) + 1), "data"),
    meta,
  });
  const stop = o.subscribe(() => {});
  await vi.advanceTimersByTimeAsync(0);
  return { read: () => reads[name], leave: stop, observer: o };
}

const batch = async (events: Ev[], later?: Map<string, ReturnType<typeof setTimeout>>) => {
  await invalidateFor(qc, events, later);
  await vi.advanceTimersByTimeAsync(0);
};

describe("item-scoped queries", () => {
  it("ignore a watch change to an item they do not show", async () => {
    const page = await show("movie", { watch: () => ["a", "b"] });
    await batch([ev({ kind: "watch_state", itemId: "z" })]);
    expect(page.read()).toBe(1);
  });

  it("read again on a change to an item they show", async () => {
    const page = await show("movie", { watch: () => ["a", "b"] });
    await batch([
      ev({ kind: "watch_state", itemId: "x" }),
      ev({ kind: "watch_state", itemId: "b" }),
    ]);
    expect(page.read()).toBe(2);
  });

  it("match a container's progress by its collection or playlist id", async () => {
    const page = await show("coll", { watch: () => ["c1"] });
    await batch([ev({ kind: "progress", playlistId: "p9" })]);
    await batch([ev({ kind: "progress", collectionId: "c0" })]);
    expect(page.read()).toBe(1);
    await batch([ev({ kind: "progress", collectionId: "c1" })]);
    expect(page.read()).toBe(2);
  });

  it("read again on an event that names nothing", async () => {
    const page = await show("movie", { watch: () => ["a"] });
    await batch([ev({ kind: "watch_state" })]);
    expect(page.read()).toBe(2);
  });
});

describe("queries without a watch scope", () => {
  it("never read again for watching, but still for the kinds they declare", async () => {
    const page = await show("list", { live: ["library"] });
    await batch([ev({ kind: "watch_state", itemId: "a" }), ev({ kind: "playback", itemId: "a" })]);
    expect(page.read()).toBe(1);
    await batch([ev({ kind: "library" })]);
    expect(page.read()).toBe(2);
  });
});

describe("aggregate queries", () => {
  const change = () => [ev({ kind: "watch_state", itemId: "a" })];

  it("read again at once when the last read is a minute old, then at most once a minute", async () => {
    const page = await show("smart", { watch: () => "aggregate" });
    await vi.advanceTimersByTimeAsync(AGGREGATE_MS);
    const later = new Map();
    await batch(change(), later);
    expect(page.read()).toBe(2);
    await vi.advanceTimersByTimeAsync(10_000);
    await batch(change(), later);
    await vi.advanceTimersByTimeAsync(10_000);
    await batch(change(), later);
    expect(page.read()).toBe(2);
    await vi.advanceTimersByTimeAsync(AGGREGATE_MS - 20_000 - 1);
    expect(page.read()).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(page.read()).toBe(3);
    await vi.advanceTimersByTimeAsync(AGGREGATE_MS * 2);
    expect(page.read()).toBe(3);
  });

  it("wait out the minute for a change that arrives just after a read", async () => {
    const page = await show("smart", { watch: () => "aggregate" });
    await batch(change());
    expect(page.read()).toBe(1);
    await vi.advanceTimersByTimeAsync(AGGREGATE_MS);
    expect(page.read()).toBe(2);
  });

  it("are read once on coming into view after a change they missed", async () => {
    const page = await show("smart", { watch: () => "aggregate" });
    page.leave();
    await batch(change());
    await batch(change());
    expect(page.read()).toBe(1);
    page.observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(page.read()).toBe(2);
  });

  it("are not read for a change that never came", async () => {
    const page = await show("smart", { watch: () => "aggregate" });
    await vi.advanceTimersByTimeAsync(AGGREGATE_MS * 3);
    await batch([ev({ kind: "library" })]);
    expect(page.read()).toBe(1);
  });
});

describe("queries that refresh their own ids and read aggregate beyond them", () => {
  const beyond = { watch: () => ({ beyond: ["a"] }) };

  it("leave an event on their own ids to the page", async () => {
    const page = await show("home", beyond);
    await vi.advanceTimersByTimeAsync(AGGREGATE_MS);
    await batch([ev({ kind: "watch_state", itemId: "a" }), ev({ kind: "playback" })]);
    expect(page.read()).toBe(1);
  });

  it("read an event beyond them at most once a minute", async () => {
    const page = await show("home", beyond);
    await batch([ev({ kind: "watch_state", itemId: "z" })]);
    expect(page.read()).toBe(1);
    await vi.advanceTimersByTimeAsync(AGGREGATE_MS);
    expect(page.read()).toBe(2);
  });

  it("are read on coming into view after any change", async () => {
    const page = await show("home", beyond);
    page.leave();
    await batch([ev({ kind: "watch_state", itemId: "a" })]);
    page.observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(page.read()).toBe(2);
  });
});

describe("an empty batch", () => {
  it("reads every query again", async () => {
    const a = await show("a", { watch: () => ["x"] });
    const b = await show("b", { watch: () => "aggregate" });
    await batch([]);
    expect([a.read(), b.read()]).toEqual([2, 2]);
  });
});
