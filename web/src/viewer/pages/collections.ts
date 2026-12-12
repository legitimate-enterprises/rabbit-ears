// Movie collections: TMDB franchises, read-only, which everyone sees.
import { h } from "../../shared/dom";
import { ok, paged } from "../../shared/api";
import type { Schemas } from "../../api/client";
import { color, inProgress, title, watchStates, type Ctx } from "../data";
import { movieSub, plural } from "../format";
import { watchDot, watchStatus, watchToggle } from "../watched";
import { actionRow, back, icon, playSpan, section } from "../ui";
import { addToPlaylist, addToStation } from "./playlists";
import { row } from "./music";
import { shuffleButton } from "../shuffle";
import { artOf } from "../artwork";
import { more } from "../more";
import { star } from "../favorites";
import { markWatched } from "../select";
import { togetherRow, watchTogether } from "../together";
import { continues, getProgress, progressRows, startHref, type Container } from "../progress";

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
  const container: Container = { kind: "collection", id: collectionId };
  const [c, movies, ws, progress] = await Promise.all([
    ok(ctx.api.GET("/collections/{collectionId}", p)),
    paged((offset) =>
      ok(
        ctx.api.GET("/collections/{collectionId}/movies", {
          params: { ...p.params, query: { limit: 200, offset } },
        }),
      ),
    ),
    watchStates(ctx),
    getProgress(ctx, container).catch(() => undefined),
  ]);
  // The row Play starts: where progress is, else the first movie with a file.
  const resumes = continues(progress);
  const here = resumes ? movies.findIndex((m) => m.id === progress.itemId) : -1;
  const target = here >= 0 ? here : movies.findIndex((m) => !m.unavailable);
  const to = movies[target];
  const rows = movies.map((m, i) =>
    row({
      n: i === here ? icon("play", 12) : String(i + 1),
      current: i === here,
      art: h(
        "div.art.sq36",
        {
          "aria-hidden": "true",
          style: `background:${color(m.id)}`,
          "data-art": artOf(m.posterUrl),
          "data-ph": "movie",
        },
        watchDot(watchStatus(ws.get(m.id))),
      ),
      title: title(m),
      sub: movieSub(m),
      ms: (m.metadata?.runtimeMinutes ?? 0) * 60000,
      on: () => ctx.go(`#/movie/${m.id}`),
    }),
  );
  const play = to
    ? h(
        "a.btn.p",
        {
          href: startHref(
            container,
            to.id,
            0,
            inProgress(ws.get(to.id)) ? ws.get(to.id)!.editionId : undefined,
          ),
        },
        icon("play", 16),
        resumes ? "Resume" : "Play",
      )
    : null;
  const tg = play && to ? await watchTogether(ctx, { id: to.id }, play) : undefined;
  const first = movies.find((m) => !m.unavailable);
  const steps =
    progress && resumes
      ? progressRows(ctx, container, progress, first && { itemId: first.id })
      : undefined;
  return [
    back("Collections", listHref),
    h(
      "div.detail",
      cover(c, "poster220"),
      h(
        "div.info",
        h("h1.big", c.name),
        h("div.meta", h("span", plural(c.movieCount, "movie"))),
        tg?.note,
        actionRow({
          play,
          span:
            to &&
            playSpan(`${target + 1} of ${resumes ? progress.count : movies.length}`, title(to)),
          shuffle: shuffleButton(ctx, movies),
          watch: watchToggle(
            watchStatus({
              total: c.movieCount,
              watched: c.movieCount - c.unwatchedCount,
              started: c.inProgress,
            }),
            (watched) => markWatched(ctx, [c.id], watched),
          ),
          fav: star(ctx, "collection", c.id),
          more: more(
            "collection",
            { adult: ctx.profile.kind === "adult", started: resumes },
            {
              startOver: () => steps?.startOver,
              skip: () => steps?.skip,
              clear: () => steps?.clear,
              together: () => tg && togetherRow(tg),
              addPlaylist: () => addToPlaylist(ctx, { collectionId: c.id }, "movies"),
              addStation: () => addToStation(ctx, { collectionId: c.id }, "movies"),
            },
          ),
        }),
        c.overview ? h("p.synopsis", c.overview) : null,
      ),
    ),
    section("Movies", rows.length ? h("ol.tracks", ...rows) : h("p.sub", "No movies here yet.")),
  ];
}
