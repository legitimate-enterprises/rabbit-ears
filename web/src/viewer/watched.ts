// A title's or container's watch status, as the dot on its tile and the toggle on its page show it.
import { h } from "../shared/dom";
import type { Schemas } from "../api/client";
import { ok } from "../shared/api";
import { guard, icon, refresh } from "./ui";
import { showProgress, watchStates, type Ctx, type Item } from "./data";

export type WatchStatus = "unwatched" | "partial" | "watched";
type Single = { watched?: boolean; positionMs?: number } | undefined;
/** What a container's children add up to; started is whether any child has a resume position. */
export type Counts = { total: number; watched: number; started: boolean };

/**
 * A single title is watched, else partial with a resume position. A container is watched when
 * every child is, partial when any is watched or in progress, else unwatched; an empty one is
 * unwatched.
 */
export function watchStatus(of: Single | Counts): WatchStatus {
  if (of && "total" in of) {
    if (of.total > 0 && of.watched >= of.total) return "watched";
    return of.watched > 0 || of.started ? "partial" : "unwatched";
  }
  if (of?.watched) return "watched";
  return (of?.positionMs ?? 0) > 0 ? "partial" : "unwatched";
}

/** A show's status from its progress; a show the progress omits, as a kid's an adult hides, is left unmarked. */
export const showStatus = (p: Schemas["ShowProgress"] | undefined): WatchStatus =>
  p
    ? watchStatus({ total: p.episodes, watched: p.episodes - p.unwatched, started: p.inProgress })
    : "watched";

/** The counts of a container's children eps, by their watch states ws. */
export const countsOf = (
  eps: { id: string }[],
  ws: Map<string, { watched?: boolean; positionMs?: number }>,
): Counts => ({
  total: eps.length,
  watched: eps.filter((e) => ws.get(e.id)?.watched).length,
  started: eps.some((e) => (ws.get(e.id)?.positionMs ?? 0) > 0),
});

/** The mark on a tile's art: a full dot for unwatched, a half one for partial, none once watched. */
export const watchDot = (s: WatchStatus) =>
  s === "watched"
    ? null
    : h(`span.dot${s === "partial" ? ".half" : ""}`, {
        role: "img",
        "aria-label": s === "partial" ? "Partly watched" : "Unwatched",
      });

/** A full dot for unwatched, a half one for partial and a ring for watched. */
export function watchIcon(s: WatchStatus, size = 16) {
  const svg = icon("ring", size);
  if (s === "unwatched") svg.setAttribute("fill", "currentColor");
  if (s === "partial") {
    const half = icon("half", size).firstChild!;
    (half as SVGElement).setAttribute("fill", "currentColor");
    svg.append(half);
  }
  return svg;
}

/** The icon-only button that marks a page's item watched, or unwatched once it is; on gets the target. */
export const watchToggle = (s: WatchStatus, on: (watched: boolean) => Promise<unknown>) => {
  const label = s === "watched" ? "Mark as unwatched" : "Mark as watched";
  return h(
    "button.btn.s.mark",
    {
      type: "button",
      "aria-label": label,
      title: label,
      onclick: guard(async () => (await on(s !== "watched"), refresh())),
    },
    watchIcon(s),
  );
};

/** The dot for each of items on a tile, reading only the states they need; a show the profile cannot see is unmarked. */
export async function marksOf(ctx: Ctx, items: Item[]): Promise<(i: Item) => HTMLElement | null> {
  const [ws, progress] = await Promise.all([
    items.some((i) => i.kind !== "show") ? watchStates(ctx) : undefined,
    items.some((i) => i.kind === "show") ? showProgress(ctx) : undefined,
  ]);
  return (i) =>
    watchDot(i.kind === "show" ? showStatus(progress?.get(i.id)) : watchStatus(ws?.get(i.id)));
}

/** A show or season id marks every episode the profile may see; a collection or playlist, each of its items. */
export const markWatched = (ctx: Ctx, itemIds: string[], watched: boolean) =>
  ok(
    ctx.api.PUT("/profiles/{profileId}/watch-state/batch", {
      params: { path: { profileId: ctx.profile.id } },
      body: { itemIds, watched },
    }),
  );
