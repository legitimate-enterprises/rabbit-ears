// Live updates: while signed in, unlocked and in view, core's follower holds a poll of the
// server's event stream. Each batch invalidates the queries that declared, in meta.live, a kind
// it holds, so what a page shows is read again in place; an empty batch (a resync, or a return
// to the tab) invalidates every query. The server sends a profile only its own watch changes.
// A watch change (kinds in WATCH) reaches only a query that declared meta.watch, naming either
// the ids it shows, which must match the event's, or "aggregate" for a list whose order,
// membership or counts derive from watching across many titles: that is read again at most
// once per AGGREGATE_MS while in view, and once on coming into view after a change.
// Components that must act on an event itself, rather than on data, subscribe with useLiveEvents.
import { useEffect, useRef } from "react";
import { useQueryClient, type Query, type QueryClient } from "@tanstack/react-query";
import type { Api } from "@rabbit-ears/core";
import { follow, type LiveEvent, type LiveKind } from "@rabbit-ears/core/live";
import { documentVisibility } from "@rabbit-ears/web-ui";

/** The kinds that say a profile's watching changed. */
export const WATCH = ["watch_state", "playback", "progress"] as const;
type WatchKind = (typeof WATCH)[number];

/**
 * What a query shows of watching: the ids of its titles, containers and playlists, or
 * "aggregate". `beyond` ids: the page refreshes events on those ids itself, as through
 * useLiveEvents, and the query is read as an aggregate one for any other.
 */
export type WatchScope = "aggregate" | readonly string[] | { beyond: readonly string[] };

declare module "@tanstack/react-query" {
  interface Register {
    queryMeta: {
      /** The kinds of live event, other than watching, that change what the query answers. */
      live?: readonly Exclude<LiveKind, WatchKind>[];
      /** What of watching the query shows, from its data; none, as absent, and watching never reads it again. */
      watch?: (data: never) => WatchScope | undefined;
    };
  }
}

/** The scope of titles shown: their ids, except that a show's status derives from episodes it does not list. */
export const shownScope = (items: { id: string; kind: string }[]): WatchScope =>
  items.some((i) => i.kind === "show") ? "aggregate" : items.map((i) => i.id);

/** What watching changes: a title's watched mark and resume position. */
export const WATCHED: LiveKind[] = ["watch_state", "playback"];
/** What moves a container's rows and Home's watching rows: watching, and a container's progress. */
export const PROGRESSED: LiveKind[] = [...WATCHED, "progress"];

/** The longest an aggregate list in view goes between two reads for watching. */
export const AGGREGATE_MS = 60_000;

/** Whether a watch event may change what shows the ids; one that names none is assumed to. */
export const touches = (e: LiveEvent, ids: ReadonlySet<string>) => {
  const named = [e.itemId, e.collectionId, e.playlistId].filter((x) => x !== undefined);
  return !named.length || named.some((x) => ids.has(x));
};

type Listener = (events: LiveEvent[]) => void;
const listeners = new Set<Listener>();

/** Hears every batch while mounted; an empty batch says everything shown may have changed. */
export function useLiveEvents(listener: Listener) {
  const latest = useRef(listener);
  useEffect(() => void (latest.current = listener));
  useEffect(() => {
    const l: Listener = (e) => latest.current(e);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
}

/**
 * Invalidates the queries a batch changes: those following one of its kinds, those whose shown
 * ids a watch event names, and aggregate ones when they are due; all for an empty batch. An
 * aggregate query in view that is not due waits in later for its turn.
 */
export function invalidateFor(
  qc: QueryClient,
  events: LiveEvent[],
  later: Map<string, ReturnType<typeof setTimeout>> = new Map(),
) {
  if (!events.length) return qc.invalidateQueries();
  const kinds = new Set(events.map((e) => e.kind));
  const watched = events.filter((e) => (WATCH as readonly string[]).includes(e.kind));
  const due = new Set<Query>();
  for (const q of qc.getQueryCache().getAll()) {
    if (q.meta?.live?.some((k) => kinds.has(k))) due.add(q);
    else if (q.meta?.watch && watched.length) {
      if (q.state.data === undefined) {
        if (q.state.fetchStatus !== "fetching") due.add(q);
        continue;
      }
      const scope = (q.meta.watch as (data: unknown) => WatchScope | undefined)(q.state.data);
      if (!scope) continue;
      if (scope !== "aggregate" && !("beyond" in scope)) {
        const ids = new Set(scope);
        if (watched.some((e) => touches(e, ids))) due.add(q);
        continue;
      }
      if (scope !== "aggregate") {
        const ids = new Set(scope.beyond);
        // A page out of view cannot refresh its own ids.
        if (q.getObserversCount() && watched.every((e) => touches(e, ids))) continue;
      }
      const wait = q.state.dataUpdatedAt + AGGREGATE_MS - Date.now();
      if (!q.getObserversCount() || wait <= 0) due.add(q);
      else if (!later.has(q.queryHash))
        later.set(
          q.queryHash,
          setTimeout(() => {
            later.delete(q.queryHash);
            void qc.invalidateQueries({ queryKey: q.queryKey, exact: true });
          }, wait),
        );
    }
  }
  return qc.invalidateQueries({ predicate: (q) => due.has(q) });
}

/** A burst of events within this long is one refresh. */
const BURST_MS = 250;

/** Follows the event stream until unmounted or enabled turns false; a 401 calls signedOut. */
export function useFollowLive(api: Api, enabled: boolean, signedOut: () => void) {
  const qc = useQueryClient();
  const out = useRef(signedOut);
  useEffect(() => void (out.current = signedOut));
  useEffect(() => {
    if (!enabled) return;
    let held: LiveEvent[] | null = [];
    let due: ReturnType<typeof setTimeout> | undefined;
    const later = new Map<string, ReturnType<typeof setTimeout>>();
    const flush = () => {
      const batch = held;
      held = [];
      void invalidateFor(qc, batch ?? [], later);
    };
    const stop = follow(api, {
      onEvents: (events) => {
        listeners.forEach((l) => l(events));
        // An empty batch outranks whatever the burst held: everything is read again.
        if (!events.length) held = null;
        else held?.push(...events);
        clearTimeout(due);
        due = setTimeout(flush, BURST_MS);
      },
      visibility: documentVisibility,
      signedOut: () => out.current(),
    });
    return () => (stop(), clearTimeout(due), later.forEach(clearTimeout));
  }, [api, enabled, qc]);
}
