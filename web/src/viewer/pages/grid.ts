import { h } from "../../shared/dom";
import { ok, paged } from "../../shared/api";
import { tint } from "../../api/uid";
import {
  inProgress,
  items,
  playFraction,
  showProgress,
  title,
  titles,
  watchStates,
  type Ctx,
  type Item,
} from "../data";
import { plural, runtime } from "../format";
import { section, viewTabs, withWatched } from "../ui";
import { artKey, placeholderKind } from "../artwork";
import { collectionTiles } from "./collections";
import { hasPlaylists, playlistTiles } from "./playlists";
import { stationTiles } from "./stations";
import { selection } from "../select";
import { favoriteIds } from "../favorites";
import { controls, counted } from "../controls";

const SORTS = ["Recently added", "Title", "Released", "Last watched"];

/** TV and Movies share one grid: view tabs, filters, sort, and unwatched markers drawn from the profile's watch state, a Playlists view, and Movies a Collections view for everyone. */
export async function grid(
  ctx: Ctx,
  kind: "tv" | "movies",
  query = new URLSearchParams(),
): Promise<HTMLElement[]> {
  const view = query.get("view");
  const shown = await hasPlaylists(ctx, kind);
  const playlists = shown && view === "playlists";
  const collections = kind === "movies" && view === "collections";
  const stations = view === "stations";
  const views = viewTabs([
    [kind === "tv" ? "Shows" : "Movies", `#/${kind}`, !playlists && !collections && !stations],
    kind === "movies" && ["Collections", `#/${kind}?view=collections`, collections],
    shown && ["Playlists", `#/${kind}?view=playlists`, playlists],
    ["Stations", `#/${kind}?view=stations`, stations],
  ]);
  if (stations) {
    const { count, grid, create } = await stationTiles(ctx, kind);
    return [
      h("div.titlerow", h("h1", kind === "tv" ? "TV" : "Movies"), h("span.sub", count), ...views),
      h("div.filters", h("span.grow"), create),
      section("Stations", grid),
    ];
  }
  if (collections) {
    const { tiles, create } = await collectionTiles(ctx);
    return [
      h(
        "div.titlerow",
        h("h1", "Movies"),
        h("span.sub", plural(tiles.length, "collection")),
        ...views,
      ),
      h("div.filters", h("span.grow"), create),
      section(
        "Collections",
        tiles.length ? h("div.grid", ...tiles) : h("p.sub", "No collections yet."),
      ),
    ];
  }
  if (playlists) {
    const { tiles, create } = await playlistTiles(ctx, kind);
    return [
      h(
        "div.titlerow",
        h("h1", kind === "tv" ? "TV" : "Movies"),
        h("span.sub", plural(tiles.length, "playlist")),
        ...views,
      ),
      h("div.filters", h("span.grow"), create),
      section(
        "Playlists",
        tiles.length ? h("div.grid.sq", ...tiles) : h("p.sub", "No playlists yet."),
      ),
    ];
  }
  const itemKind = kind === "tv" ? "show" : "movie";
  // A show's counts come from its progress, a movie's from its own watch state.
  const [all, progress, ws] = await Promise.all([
    titles(ctx, itemKind),
    kind === "tv" ? showProgress(ctx) : undefined,
    kind === "tv" ? undefined : watchStates(ctx),
  ]);
  // Genres of the libraries these titles come from; names are unique ignoring case.
  const genres = (
    await Promise.all(
      [...new Set(all.map((i) => i.libraryId))].map((libraryId) =>
        paged((offset) =>
          ok(ctx.api.GET("/genres", { params: { query: { libraryId, limit: 200, offset } } })),
        ),
      ),
    )
  )
    .flat()
    .sort((a, b) => a.name.localeCompare(b.name));
  // Per title once, so filtering and sorting never rescan a show's episodes.
  const statEntries = (list: Item[]) =>
    list.map((i) => {
      const p = progress?.get(i.id);
      const w = ws?.get(i.id);
      const stat =
        kind === "tv"
          ? {
              unwatched: p?.unwatched ?? 0,
              started: !!p?.inProgress,
              at: p?.lastPlayedAt,
              seasons: p?.seasons ?? 0,
            }
          : {
              unwatched: w?.watched ? 0 : 1,
              started: inProgress(w),
              at: w?.lastPlayedAt,
              seasons: 0,
            };
      return [i.id, { ...stat, played: Date.parse(stat.at ?? "") || 0 }] as const;
    });
  const stats = new Map(statEntries(all));
  const isUnwatched = (i: Item) => stats.get(i.id)!.unwatched > 0;
  const isStarted = (i: Item) => stats.get(i.id)!.started;
  const played = (i: Item) => stats.get(i.id)!.played;

  const out = h("div.grid");
  const count = h("span.sub");
  const pick = selection(ctx, itemKind, out);
  const { state: s, line } = controls(
    ctx,
    {
      list: kind,
      toggles: [
        ["unwatched", "Unwatched"],
        ["inProgress", "In progress"],
        ["favorites", "Favorites"],
        ...(ctx.profile.kind === "adult" ? [["kids", "Kids"] as [string, string]] : []),
      ],
      pick: genres.length
        ? {
            key: "genre",
            label: "Genre",
            any: "Any genre",
            options: genres.map((g) => [g.id, g.name]),
          }
        : undefined,
      sorts: SORTS.map((x) => [x, x]),
    },
    query,
    () => redraw(),
    [pick.toggle],
  );
  // With Hide on, the unfiltered lists leave kids' titles out; the Kids filter asks for them by kidsContent.
  const hiding = !!ctx.profile.hideKidsContent;
  const kidsOnly = () => hiding && s.on.has("kids");
  let kids: Item[] | undefined;
  let starred: Set<string> | undefined;
  const inGenre = new Map<string, Set<string>>();
  const genreKey = (g: string) => `${g}${kidsOnly() ? "k" : ""}`;
  // Loads what the current picks need; the kids list stays out of the shared cache of unfiltered titles.
  const ready = async () => {
    if (s.on.has("favorites") && !starred) starred = await favoriteIds(ctx, itemKind);
    if (kidsOnly() && !kids) {
      kids = await items(ctx.api, { kind: itemKind, kidsContent: true });
      statEntries(kids).forEach(([id, s]) => stats.set(id, s));
    }
    const genre = s.pick;
    if (genre && !inGenre.has(genreKey(genre))) {
      const ids = await items(ctx.api, {
        kind: itemKind,
        genreId: genre,
        kidsContent: kidsOnly() || undefined,
      });
      inGenre.set(genreKey(genre), new Set(ids.map((i) => i.id)));
    }
  };
  await ready();
  // Draws at once when everything is loaded, so a pick that needs no request stays synchronous.
  const loaded = () =>
    !(s.on.has("favorites") && !starred) &&
    !(kidsOnly() && !kids) &&
    !(s.pick && !inGenre.has(genreKey(s.pick)));
  // Draws only once what the picks need is loaded, so a slower earlier pick never draws over a later one.
  const redraw = () => (loaded() ? draw() : void ready().then(() => loaded() && draw()));

  const draw = () => {
    const base = kidsOnly() ? kids! : all;
    const on = (k: string, test: (i: Item) => boolean) => (i: Item) => !s.on.has(k) || test(i);
    const keeps = [
      on("unwatched", isUnwatched),
      on("inProgress", isStarted),
      on("favorites", (i) => !!starred?.has(i.id)),
      on("kids", (i) => !!i.kidsContent),
      (i: Item) => !s.pick || !!inGenre.get(genreKey(s.pick))?.has(i.id),
    ];
    const list = base
      .filter((i) => keeps.every((k) => k(i)))
      .sort((a, b) => {
        if (s.sort === "Title")
          return (a.sortTitle ?? title(a)).localeCompare(b.sortTitle ?? title(b));
        if (s.sort === "Released") return (b.parsedYear ?? 0) - (a.parsedYear ?? 0);
        if (s.sort === "Last watched") return played(b) - played(a);
        return b.addedAt.localeCompare(a.addedAt);
      });
    count.textContent = counted(s, list.length, base.length, kind === "tv" ? "show" : "movie");
    out.replaceChildren(
      ...(list.length
        ? list.map((i) => {
            const n = kind === "tv" ? stats.get(i.id)!.unwatched : 0;
            const seasons = stats.get(i.id)!.seasons;
            return h(
              "a.poster",
              { href: `#/${i.kind}/${i.id}`, "data-id": i.id },
              withWatched(
                h(
                  "div.art.p",
                  {
                    style: `background:var(--c${tint(i.id, 10)})`,
                    "data-art": artKey(i),
                    "data-ph": placeholderKind(i.kind),
                  },
                  n ? h("span.badge", `${n} new`) : null,
                  kind === "movies" && isUnwatched(i)
                    ? h("span.dot", { role: "img", "aria-label": "Unwatched" })
                    : null,
                ),
                ws && playFraction(i, ws),
              ),
              h("b", title(i)),
              h(
                "span.sub",
                // Show progress leaves out the kids' shows an adult hides, so the Kids pill has no season count for them.
                kind === "tv" && seasons
                  ? `${runtime(i.metadata?.runtimeMinutes)} - ${plural(seasons, "season")}`.replace(
                      /^ - /,
                      "",
                    )
                  : runtime(i.metadata?.runtimeMinutes),
              ),
            );
          })
        : [h("p.sub", kind === "tv" ? "No shows match." : "No movies match.")]),
    );
  };
  draw();
  return [
    h("div.titlerow", h("h1", kind === "tv" ? "TV" : "Movies"), count, ...views),
    line,
    section(kind === "tv" ? "Shows" : "Movies", out),
    pick.bar,
  ];
}
