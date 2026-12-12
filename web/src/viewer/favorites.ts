// The active profile's favorites, read and written through the API; kids have their own.
import { h } from "../shared/dom";
import { ok, paged } from "../shared/api";
import type { Schemas } from "../api/client";
import type { Ctx } from "./data";
import { guard, icon } from "./ui";

export type FavoriteKind = Schemas["FavoriteKind"];

/** The profile's favorites, most recently starred first; only those of kind when given. */
export const favorites = (ctx: Ctx, kind?: FavoriteKind) =>
  paged((offset) =>
    ok(
      ctx.api.GET("/profiles/{profileId}/favorites", {
        params: { path: { profileId: ctx.profile.id }, query: { kind, limit: 200, offset } },
      }),
    ),
  );

/** Ids of what was favorited of kind itself, so a list's Favorites filter never rolls up. */
export const favoriteIds = async (ctx: Ctx, kind: FavoriteKind) =>
  new Set((await favorites(ctx, kind)).map((f) => f.itemId));

/** The Favorite button for item id, outlined off and filled on; set paints a state read elsewhere. */
function toggle(ctx: Ctx, id: string) {
  let on = false;
  const b = h(
    "button.btn.s.star",
    { type: "button", "aria-label": "Favorite", title: "Favorite", disabled: true },
    icon("star", 16),
  ) as HTMLButtonElement;
  const set = (v: boolean) => {
    on = v;
    b.setAttribute("aria-pressed", String(on));
    b.querySelector("svg")!.setAttribute("fill", on ? "currentColor" : "none");
  };
  set(false);
  const p = { params: { path: { profileId: ctx.profile.id, itemId: id } } };
  b.onclick = guard(async () => {
    await ok(
      on
        ? ctx.api.DELETE("/profiles/{profileId}/favorites/{itemId}", p)
        : ctx.api.PUT("/profiles/{profileId}/favorites/{itemId}", p),
    );
    set(!on);
  });
  return { b, set };
}

/**
 * The Favorite toggle for item id. It stays disabled until the profile's favorites say which it
 * is, and for good when they cannot be read.
 */
export function star(ctx: Ctx, kind: FavoriteKind, id: string) {
  const { b, set } = toggle(ctx, id);
  favorites(ctx, kind).then(
    (all) => {
      set(all.some((f) => f.itemId === id));
      b.disabled = false;
    },
    () => {},
  );
  return b;
}

/** The Favorite toggle for item id when the caller already read which it is, as a list does once. */
export function starFrom(ctx: Ctx, _kind: FavoriteKind, id: string, initial: boolean) {
  const { b, set } = toggle(ctx, id);
  set(initial);
  b.disabled = false;
  return b;
}
