// TV and Movies share one grid: view tabs, filters, sort, and unwatched markers drawn from the
// profile's watch state, a Playlists view, a Collections view for Movies, and Stations.
import { useMemo } from "react";
import { Link, useSearchParams } from "react-router";
import { useSuspenseQueries, useSuspenseQuery } from "@tanstack/react-query";
import { ok, paged, type Schemas } from "@rabbit-ears/core";
import { items, playFraction, showProgress, title, watchStates } from "@rabbit-ears/core/data";
import { favoriteIds } from "@rabbit-ears/core/favorites";
import { movieSub, showSub } from "@rabbit-ears/core/format";
import { showStatus, watchStatus } from "@rabbit-ears/core/watched";
import { Icon } from "@rabbit-ears/web-ui";
import { arrange, statsOf } from "../browse";
import { CollectionTile, PlaylistTile, StationTile, ViewTabs } from "../components/browse-tiles";
import { Controls, useControls, type Spec } from "../components/controls";
import {
  AUDIENCES,
  PickBox,
  SelectBar,
  SelectToggle,
  useSelection,
} from "../components/select-bar";
import { Section, Tile, WatchDot } from "../components/tile";
import { WATCHED } from "../live";
import { useSession } from "../session";

type Kind = "tv" | "movies";
type Item = Schemas["Item"];

const SORTS = ["Recently added", "Title", "Released", "Last watched"];

/** Links from before the For pick carried the Kids toggle. */
const upgrade = (query: URLSearchParams) => {
  if (query.get("kids") === "1" && !query.has("for")) query.set("for", "kids");
};

export default function GridPage({ kind }: { kind: Kind }) {
  const { api, profile } = useSession();
  const view = useSearchParams()[0].get("view");
  // A kid has a Playlists view once a playlist of this kind is shared with them; a failed check shows none.
  const { data: shown } = useSuspenseQuery({
    queryKey: ["has-playlists", kind, profile.id],
    queryFn: () =>
      profile.kind === "adult"
        ? true
        : ok(
            api.GET("/profiles/{profileId}/playlists", {
              params: { path: { profileId: profile.id }, query: { kind, limit: 1 } },
            }),
          ).then(
            (p) => p.items.length > 0,
            () => false,
          ),
    meta: { live: ["playlist"] },
  });
  const playlists = shown && view === "playlists";
  const collections = kind === "movies" && view === "collections";
  const stations = view === "stations";
  const to = (v?: string) => `/${kind}${v ? `?view=${v}` : ""}`;
  return (
    <>
      {/* The top bar's section navigation names the page; the heading is for assistive technology. */}
      <div className="titlerow">
        <h1 className="hidden">{kind === "tv" ? "TV" : "Movies"}</h1>
        <ViewTabs
          views={[
            [kind === "tv" ? "Shows" : "Movies", to(), !playlists && !collections && !stations],
            kind === "movies" && ["Collections", to("collections"), collections],
            shown && ["Playlists", to("playlists"), playlists],
            ["Stations", to("stations"), stations],
          ]}
        />
      </div>
      {stations ? (
        <StationsView kind={kind} />
      ) : collections ? (
        <CollectionsView />
      ) : playlists ? (
        <PlaylistsView kind={kind} />
      ) : (
        <Library key={kind} kind={kind} />
      )}
    </>
  );
}

function StationsView({ kind }: { kind: Kind }) {
  const { api, profile } = useSession();
  const { data: all } = useSuspenseQuery({
    queryKey: ["stations", kind],
    queryFn: () =>
      paged((offset) =>
        ok(api.GET("/stations", { params: { query: { kind, limit: 200, offset } } })),
      ),
    meta: { live: ["station"] },
  });
  return (
    <>
      <div className="filters">
        <span className="grow" />
        {profile.kind === "adult" ? (
          <Link className="btn s" to={`/station-new?kind=${kind}`}>
            <Icon name="plus" size={16} />
            New station
          </Link>
        ) : null}
      </div>
      <Section label="Stations">
        {all.length ? (
          <div className="grid st">
            {all.map((s) => (
              <StationTile key={s.id} s={s} />
            ))}
          </div>
        ) : (
          <p className="sub">No stations yet.</p>
        )}
      </Section>
    </>
  );
}

function CollectionsView() {
  const { api } = useSession();
  const { data: all } = useSuspenseQuery({
    queryKey: ["collections"],
    queryFn: () =>
      paged((offset) => ok(api.GET("/collections", { params: { query: { limit: 200, offset } } }))),
    meta: { live: [...WATCHED, "library"] },
  });
  return (
    <Section label="Collections">
      {all.length ? (
        <div className="grid">
          {all.map((c) => (
            <CollectionTile key={c.id} c={c} />
          ))}
        </div>
      ) : (
        <p className="sub">No collections yet.</p>
      )}
    </Section>
  );
}

function PlaylistsView({ kind }: { kind: Kind }) {
  const { api, profile } = useSession();
  const { data: all } = useSuspenseQuery({
    queryKey: ["playlists", kind, profile.id],
    queryFn: () =>
      paged((offset) =>
        ok(
          api.GET("/profiles/{profileId}/playlists", {
            params: { path: { profileId: profile.id }, query: { kind, limit: 200, offset } },
          }),
        ),
      ),
    meta: { live: ["playlist"] },
  });
  return (
    <>
      <div className="filters">
        <span className="grow" />
        {/* shortcut: an adult's New playlist button (name dialog, Smart switch) comes with the playlist batch's dialog; wire it here. */}
      </div>
      <Section label="Playlists">
        {all.length ? (
          <div className="grid sq">
            {all.map((p) => (
              <PlaylistTile key={p.id} p={p} />
            ))}
          </div>
        ) : (
          <p className="sub">No playlists yet.</p>
        )}
      </Section>
    </>
  );
}

function Library({ kind }: { kind: Kind }) {
  const session = useSession();
  const { api, profile } = session;
  const tv = kind === "tv";
  const itemKind = tv ? "show" : "movie";
  const { data } = useSuspenseQuery({
    queryKey: ["grid", itemKind, profile.id],
    queryFn: async () => {
      // A show's counts come from its progress, a movie's from its own watch state.
      const [all, progress, ws] = await Promise.all([
        items(api, { kind: itemKind }),
        tv ? showProgress(session) : undefined,
        tv ? undefined : watchStates(session),
      ]);
      // Genres of the libraries these titles come from; names are unique ignoring case.
      const genres = (
        await Promise.all(
          [...new Set(all.map((i) => i.libraryId))].map((libraryId) =>
            paged((offset) =>
              ok(api.GET("/genres", { params: { query: { libraryId, limit: 200, offset } } })),
            ),
          ),
        )
      )
        .flat()
        .sort((a, b) => a.name.localeCompare(b.name));
      return { all, progress, ws, genres };
    },
    meta: { live: [...WATCHED, "library"] },
  });
  const { all, progress, ws, genres } = data;

  const spec: Spec = {
    list: kind,
    toggles: [
      ["unwatched", "Unwatched"],
      ["inProgress", "In progress"],
      ["favorites", "Favorites"],
    ],
    pick: genres.length
      ? {
          key: "genre",
          label: "Genre",
          any: "Any genre",
          options: genres.map((g) => [g.id, g.name]),
        }
      : undefined,
    pick2:
      profile.kind === "adult"
        ? { key: "for", label: "For", any: "Anyone", options: AUDIENCES.map(([a, l]) => [a, l]) }
        : undefined,
    sorts: SORTS.map((x) => [x, x]),
  };
  const { state, applied, change } = useControls(spec, profile.id, upgrade);

  // With Hide on, the unfiltered lists leave kids' titles out; the Kids filter asks for them by kidsContent.
  const kidsOnly = !!profile.hideKidsContent && applied.pick2 === "kids";
  const favorites = applied.on.has("favorites");
  const wanted = [
    favorites && {
      key: "starred",
      queryKey: ["favorite-ids", itemKind, profile.id],
      queryFn: () => favoriteIds(session, itemKind),
      // No live event says a favorite changed, so each visit reads them again.
      staleTime: 0,
    },
    kidsOnly && {
      key: "kids",
      queryKey: ["titles", itemKind, "kids"],
      queryFn: () => items(api, { kind: itemKind, kidsContent: true }),
      meta: { live: ["library" as const] },
    },
    applied.pick && {
      key: "genre",
      queryKey: ["genre-items", itemKind, applied.pick, kidsOnly],
      queryFn: async () =>
        new Set(
          (
            await items(api, {
              kind: itemKind,
              genreId: applied.pick,
              kidsContent: kidsOnly || undefined,
            })
          ).map((i) => i.id),
        ),
      meta: { live: ["library" as const] },
    },
  ].filter((w) => !!w);
  const loaded = useSuspenseQueries({ queries: wanted });
  const got = (key: string) => loaded[wanted.findIndex((w) => w.key === key)]?.data;
  const kids = got("kids") as Item[] | undefined;
  const starred = got("starred") as Set<string> | undefined;
  const inGenre = got("genre") as Set<string> | undefined;

  const base = kids ?? all;
  const stats = useMemo(() => statsOf(tv, base, progress, ws), [tv, base, progress, ws]);
  const list = arrange(base, stats, applied, starred, inGenre);
  const sel = useSelection(list.map((i) => i.id));
  // A show the progress omits, as a kid's an adult hides, is left unmarked.
  const statusOf = (i: Item) =>
    progress ? showStatus(progress.get(i.id)) : watchStatus(ws?.get(i.id));
  const label = tv ? "Shows" : "Movies";
  return (
    <>
      <Controls spec={spec} state={state} change={change} />
      <Section label={label}>
        <div className={sel.on ? "grid selecting" : "grid"} {...sel.list}>
          {list.length ? (
            list.map((i) => (
              <PickBox key={i.id} sel={sel} id={i.id} name={title(i)}>
                <Tile
                  item={i}
                  // Show progress leaves out the kids' shows an adult hides, so the Kids pick has no season count for them.
                  caption={tv ? showSub(i, stats.get(i.id)!.seasons) : movieSub(i)}
                  mark={<WatchDot status={statusOf(i)} />}
                  fraction={ws && playFraction(i, ws)}
                  link={sel.link(i.id)}
                />
              </PickBox>
            ))
          ) : (
            <p className="sub">{tv ? "No shows match." : "No movies match."}</p>
          )}
        </div>
      </Section>
      <SelectBar sel={sel} kind={itemKind} />
      <SelectToggle sel={sel} />
    </>
  );
}
