// The active profile's favorites, read and written through the API; kids have their own.
import { ok, paged, type Schemas } from "./api";
import type { ViewerCtx } from "./data";

export type FavoriteKind = Schemas["FavoriteKind"];

/** The profile's favorites, most recently starred first; only those of kind when given. */
export const favorites = (ctx: ViewerCtx, kind?: FavoriteKind) =>
  paged((offset) =>
    ok(
      ctx.api.GET("/profiles/{profileId}/favorites", {
        params: { path: { profileId: ctx.profile.id }, query: { kind, limit: 200, offset } },
      }),
    ),
  );

/** Ids of what was favorited of kind itself, so a list's Favorites filter never rolls up. */
export const favoriteIds = async (ctx: ViewerCtx, kind: FavoriteKind) =>
  new Set((await favorites(ctx, kind)).map((f) => f.itemId));

/** Stars item id, or takes its star away when on is false. */
export const setFavorite = (ctx: ViewerCtx, id: string, on: boolean) => {
  const p = { params: { path: { profileId: ctx.profile.id, itemId: id } } };
  return ok(
    on
      ? ctx.api.PUT("/profiles/{profileId}/favorites/{itemId}", p)
      : ctx.api.DELETE("/profiles/{profileId}/favorites/{itemId}", p),
  );
};
