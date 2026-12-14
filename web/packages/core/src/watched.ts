// A title's or container's watch status, as the dot on its tile and the toggle on its page show it.
import { ok, type Schemas } from "./api";
import { showProgress, watchStates, type Item, type ViewerCtx } from "./data";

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

/** The status of each of items, reading only the states they need; a show the profile cannot see is watched (unmarked). */
export async function statusesOf(
  ctx: ViewerCtx,
  items: Pick<Item, "kind">[],
): Promise<(i: Item) => WatchStatus> {
  const [ws, progress] = await Promise.all([
    items.some((i) => i.kind !== "show") ? watchStates(ctx) : undefined,
    items.some((i) => i.kind === "show") ? showProgress(ctx) : undefined,
  ]);
  return (i) => (i.kind === "show" ? showStatus(progress?.get(i.id)) : watchStatus(ws?.get(i.id)));
}

/** A show or season id marks every episode the profile may see; a collection or playlist, each of its items. */
export const markWatched = (ctx: ViewerCtx, itemIds: string[], watched: boolean) =>
  ok(
    ctx.api.PUT("/profiles/{profileId}/watch-state/batch", {
      params: { path: { profileId: ctx.profile.id } },
      body: { itemIds, watched },
    }),
  );
