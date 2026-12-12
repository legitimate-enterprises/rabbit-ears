// A profile's place in a playlist or a TMDB collection: read, moved and cleared through the API,
// and how a page words and plays it.
import { ApiError, ok, paged } from "../shared/api";
import type { Schemas } from "../api/client";
import type { Ctx } from "./data";
import { opt, refresh } from "./ui";

export type PlaylistProgress = Schemas["PlaylistProgress"];
export type CollectionProgress = Schemas["CollectionProgress"];
export type Progress = PlaylistProgress | CollectionProgress;
/** A container that keeps progress. */
export type Container = { kind: "playlist" | "collection"; id: string };

/** Whether the container has a place to continue from: progress that has not run out. */
export const continues = (p: Progress | undefined): p is Progress => !!p && p.status !== "complete";

/** The current row's place, such as "4 of 27". */
export const place = (p: Progress) => `${p.index + 1} of ${p.count}`;

/** The place named with its container, as Home words it: "4 of 27 in MCU Chronological". */
export const placeIn = (p: Progress, name: string) => `${place(p)} in ${name}`;

/** The hash that plays itemId as row index of the container, so playing it to the end moves the container on. */
export const startHref = (c: Container, itemId: string, index = 0, edition?: string) =>
  `#/play/${itemId}?${c.kind === "playlist" ? `playlist=${c.id}&n=${index}` : `collection=${c.id}`}${
    edition ? `&edition=${edition}` : ""
  }`;

const pl = (ctx: Ctx, c: Container) => ({
  params: { path: { profileId: ctx.profile.id, playlistId: c.id } },
});
const co = (ctx: Ctx, c: Container) => ({
  params: { path: { profileId: ctx.profile.id, collectionId: c.id } },
});

/** The container's progress; undefined when it has none, which the API answers with a 404. */
export async function getProgress(
  ctx: Ctx,
  c: Container & { kind: "playlist" },
): Promise<PlaylistProgress | undefined>;
export async function getProgress(ctx: Ctx, c: Container): Promise<Progress | undefined>;
export async function getProgress(ctx: Ctx, c: Container): Promise<Progress | undefined> {
  try {
    return c.kind === "playlist"
      ? await ok(ctx.api.GET("/profiles/{profileId}/playlists/{playlistId}/progress", pl(ctx, c)))
      : await ok(
          ctx.api.GET("/profiles/{profileId}/collections/{collectionId}/progress", co(ctx, c)),
        );
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return undefined;
    throw e;
  }
}

/** Moves the container to row index, which holds itemId; restart begins a new run, skip moves past it. */
export async function moveProgress(
  ctx: Ctx,
  c: Container,
  {
    restart = false,
    skip = false,
    ...at
  }: { index: number; itemId: string; restart?: boolean; skip?: boolean },
): Promise<Progress> {
  const body = { ...at, restart, skip };
  return c.kind === "playlist"
    ? ok(
        ctx.api.PUT("/profiles/{profileId}/playlists/{playlistId}/progress", {
          ...pl(ctx, c),
          body,
        }),
      )
    : ok(
        ctx.api.PUT("/profiles/{profileId}/collections/{collectionId}/progress", {
          ...co(ctx, c),
          body,
        }),
      );
}

export const clearProgress = (ctx: Ctx, c: Container) =>
  c.kind === "playlist"
    ? ok(ctx.api.DELETE("/profiles/{profileId}/playlists/{playlistId}/progress", pl(ctx, c)))
    : ok(ctx.api.DELETE("/profiles/{profileId}/collections/{collectionId}/progress", co(ctx, c)));

/**
 * The progress section of a container's More: Start over plays the first row from its start in a
 * new run, Skip to next moves past the current row, Clear progress forgets the place.
 */
export const progressRows = (
  ctx: Ctx,
  c: Container,
  p: Progress,
  first: { itemId: string } | undefined,
) => ({
  startOver: first
    ? opt("Start over", async () => {
        await moveProgress(ctx, c, { index: 0, itemId: first.itemId, restart: true });
        ctx.go(`${startHref(c, first.itemId, 0)}${c.kind === "playlist" ? "&" : "?"}pos=0`);
      })
    : null,
  skip: p.itemId
    ? opt("Skip to next", async () => {
        await moveProgress(ctx, c, { index: p.index, itemId: p.itemId!, skip: true });
        refresh();
      })
    : null,
  clear: opt("Clear progress", async () => {
    await clearProgress(ctx, c);
    refresh();
  }),
});

/**
 * What the player's Up next card says of the container it continues: the place of the next row
 * among the container's rows and the container's name, as "5 of 27 in MCU Chronological".
 */
export async function containerLine(
  ctx: Ctx,
  c: Container,
  up: { itemId: string; index?: number },
): Promise<string> {
  if (c.kind === "playlist") {
    const pl = await ok(
      ctx.api.GET("/profiles/{profileId}/playlists/{playlistId}", {
        params: { path: { profileId: ctx.profile.id, playlistId: c.id } },
      }),
    );
    return up.index === undefined
      ? `in ${pl.name}`
      : `${up.index + 1} of ${pl.itemCount} in ${pl.name}`;
  }
  const params = { path: { collectionId: c.id } };
  const [col, movies] = await Promise.all([
    ok(ctx.api.GET("/collections/{collectionId}", { params })),
    paged((offset) =>
      ok(
        ctx.api.GET("/collections/{collectionId}/movies", {
          params: { ...params, query: { limit: 200, offset } },
        }),
      ),
    ),
  ]);
  const n = movies.findIndex((m) => m.id === up.itemId);
  return n < 0 ? `in ${col.name}` : `${n + 1} of ${movies.length} in ${col.name}`;
}
