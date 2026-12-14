// Live updates: while signed in, unlocked and in view, core's follower holds a poll of the
// server's event stream. Each batch invalidates the queries that declared, in meta.live, a kind
// it holds, so what a page shows is read again in place; an empty batch (a resync, or a return
// to the tab) invalidates every query. Components that must act on an event itself, rather
// than on data, subscribe with useLiveEvents.
import { useEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { Api } from "@rabbit-ears/core";
import { follow, type LiveEvent, type LiveKind } from "@rabbit-ears/core/live";
import { documentVisibility } from "@rabbit-ears/web-ui";

declare module "@tanstack/react-query" {
  interface Register {
    queryMeta: {
      /** The kinds of live event that change what the query answers. */
      live?: readonly LiveKind[];
    };
  }
}

/** What watching changes: a title's watched mark and resume position. */
export const WATCHED: LiveKind[] = ["watch_state", "playback"];
/** What moves a container's rows and Home's watching rows: watching, and a container's progress. */
export const PROGRESSED: LiveKind[] = [...WATCHED, "progress"];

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

/** Invalidates the queries a batch changes: those following one of its kinds, or all for an empty batch. */
export function invalidateFor(qc: QueryClient, events: LiveEvent[]) {
  const kinds = new Set(events.map((e) => e.kind));
  return qc.invalidateQueries({
    predicate: (q) => !events.length || !!q.meta?.live?.some((k) => kinds.has(k)),
  });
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
    const flush = () => {
      const batch = held;
      held = [];
      void invalidateFor(qc, batch ?? []);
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
    return () => (stop(), clearTimeout(due));
  }, [api, enabled, qc]);
}
