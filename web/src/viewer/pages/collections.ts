// Movie collections: TMDB franchises, read-only, which everyone sees.
import { h } from "../../shared/dom";
import { ok, paged } from "../../shared/api";
import type { Schemas } from "../../api/client";
import { color, title, type Ctx } from "../data";
import { movieSub, plural } from "../format";
import { watchDot, watchStatus } from "../watched";
import { back, section } from "../ui";
import { addToPlaylist, addToStation } from "./playlists";
import { row } from "./music";
import { shuffleButton } from "../shuffle";
import { artOf } from "../artwork";

type Collection = Schemas["Collection"];

const listHref = "#/movies?view=collections";
const cover = (c: Collection, cls: string) =>
  h(`div.art.${cls}`, {
    "aria-hidden": "true",
    style: `background:${color(c.id)}`,
    "data-art": artOf(c.posterUrl),
    "data-ph": "collection",
  });

export async function collectionTiles(ctx: Ctx) {
  const list = await paged((offset) =>
    ok(ctx.api.GET("/collections", { params: { query: { limit: 200, offset } } })),
  );
  return list.map((c) => {
    const art = cover(c, "p");
    const dot = watchDot(
      watchStatus({
        total: c.movieCount,
        watched: c.movieCount - c.unwatchedCount,
        started: c.inProgress,
      }),
    );
    if (dot) art.append(dot);
    return h(
      "a.poster",
      { href: `#/collection/${c.id}` },
      art,
      h("b", c.name),
      h("span.sub", plural(c.movieCount, "movie")),
    );
  });
}

export async function collection(ctx: Ctx, [collectionId]: string[]) {
  const p = { params: { path: { collectionId } } };
  const [c, movies] = await Promise.all([
    ok(ctx.api.GET("/collections/{collectionId}", p)),
    paged((offset) =>
      ok(
        ctx.api.GET("/collections/{collectionId}/movies", {
          params: { ...p.params, query: { limit: 200, offset } },
        }),
      ),
    ),
  ]);
  const rows = movies.map((m) =>
    row({
      art: h("div.art.sq36", {
        "aria-hidden": "true",
        style: `background:${color(m.id)}`,
        "data-art": artOf(m.posterUrl),
        "data-ph": "movie",
      }),
      title: title(m),
      sub: movieSub(m),
      ms: (m.metadata?.runtimeMinutes ?? 0) * 60000,
      on: () => ctx.go(`#/movie/${m.id}`),
    }),
  );
  return [
    back("Collections", listHref),
    h(
      "div.detail",
      cover(c, "poster220"),
      h(
        "div.info",
        h("h1.big", c.name),
        h("div.meta", h("span", plural(c.movieCount, "movie"))),
        h(
          "div.actions",
          shuffleButton(ctx, movies),
          addToPlaylist(ctx, { collectionId: c.id }, "movies"),
          addToStation(ctx, { collectionId: c.id }, "movies"),
        ),
        c.overview ? h("p.synopsis", c.overview) : null,
      ),
    ),
    section("Movies", rows.length ? h("ol.tracks", ...rows) : h("p.sub", "No movies here yet.")),
  ];
}
