// The views of the Music page: Albums, Artists, Songs, Playlists and Stations.
import { type ReactNode } from "react";
import { Link } from "react-router";
import { keepPreviousData, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { ok, paged, type Schemas } from "@rabbit-ears/core";
import { WATCHED } from "../live";
import { Icon } from "@rabbit-ears/web-ui";
import { useSession } from "../session";
import { FilterLine, useFilters, type Spec, type State } from "./filter-line";
import { useStarred } from "./favorite";
import { usePlay } from "./play";
import { useMusic } from "./engine";
import { albumsOf, artistsOf, songsOf } from "./queries";
import { SongRow } from "./rows";
import { NewPlaylist } from "./seams";
import { Pickable, SelectBar, SelectButton, useSelection } from "./selection";
import { AlbumTile, ArtistTile, PlaylistTile, StationTile } from "./tiles";

type Album = Schemas["MusicAlbum"];
type Kind = "album" | "artist" | "song";

const theless = (s: string) => s.replace(/^the\s+/i, "");
const SORTS: Record<string, (a: Album, b: Album) => number> = {
  "Recently added": (a, b) => b.addedAt.localeCompare(a.addedAt),
  Title: (a, b) => theless(a.title).localeCompare(theless(b.title)),
  Artist: (a, b) =>
    theless(a.artistName).localeCompare(theless(b.artistName)) || (a.year ?? 0) - (b.year ?? 0),
  Year: (a, b) => (b.year ?? 0) - (a.year ?? 0),
};
const SONG_SORTS: [Schemas["MusicSongSort"], string][] = [
  ["title", "Title"],
  ["artist", "Artist"],
  ["album", "Album"],
  ["added", "Recently added"],
  ["popular", "Popular"],
];
const FAVORITES: [string, string][] = [["favorites", "Favorites"]];

const genre = (options: [string, string][]) =>
  options.length ? { key: "genre", label: "Genre", any: "Any genre", options } : undefined;
/** The genres among those of a list's rows, by name, each once. */
const genresOf = (rows: { genres: Schemas["Genre"][] }[]) =>
  [...new Map(rows.flatMap((r) => r.genres.map((g) => [g.id, g.name] as const))).entries()].sort(
    (a, b) => a[1].localeCompare(b[1]),
  );

/** What a list says when the library has nothing, and when the filters leave nothing. */
function Empty() {
  const { me } = useSession();
  return (
    <p className="sub">
      {me.account.isAdmin
        ? "Nothing here yet. Add a library in the admin console"
        : "Nothing here yet."}
    </p>
  );
}

/** Whether the Favorites filter is on, its stars read yet, and which ids it keeps. */
function useFavoritesFilter(kind: Kind, s: State) {
  const on = s.on.has("favorites");
  const { ids, failed } = useStarred(kind, on);
  return { loading: on && !ids && !failed, keeps: (id: string) => !on || !!ids?.has(id) };
}

/** Everything a view shares: its control line, its list under a label, and selection. */
function Frame({
  label,
  line,
  before,
  sel,
  children,
}: {
  label: string;
  line: ReactNode;
  before?: ReactNode;
  sel?: ReturnType<typeof useSelection>;
  children: ReactNode;
}) {
  return (
    <div className={sel?.on ? "selecting" : undefined}>
      {line}
      {before}
      <section aria-label={label}>{children}</section>
      {sel ? (
        <>
          <SelectBar sel={sel} />
          <SelectButton sel={sel} />
        </>
      ) : null}
    </div>
  );
}

export function AlbumsView() {
  const { api, profile } = useSession();
  const albums = useSuspenseQuery({
    queryKey: ["music", "albums", "added"],
    queryFn: () => albumsOf(api, { sort: "added" }),
    meta: { live: ["library"] },
  }).data;
  // A failed read shows no row; the albums still show.
  const played = useSuspenseQuery({
    queryKey: ["music", "recent", profile.id],
    queryFn: () =>
      ok(
        api.GET("/profiles/{profileId}/music/recently-played", {
          params: { path: { profileId: profile.id }, query: { limit: 20 } },
        }),
      ).then(
        (p) => p.items,
        () => [],
      ),
    refetchOnMount: "always",
    meta: { live: [...WATCHED, "playlist"] },
  }).data;
  const names = [...new Set(albums.flatMap((a) => a.genres.map((g) => g.name)))].sort();
  const spec: Spec = {
    list: "albums",
    toggles: FAVORITES,
    pick: genre(names.map((n) => [n, n] as [string, string])),
    sorts: Object.keys(SORTS).map((k) => [k, k]),
  };
  const filters = useFilters(spec);
  const s = filters.state;
  const fav = useFavoritesFilter("album", s);
  const shown = albums
    .filter((a) => fav.keeps(a.id) && (!s.pick || a.genres.some((g) => g.name === s.pick)))
    .sort(SORTS[s.sort]);
  const sel = useSelection(shown.map((a) => a.id));
  return (
    <Frame
      label="Albums"
      line={<FilterLine spec={spec} filters={filters} />}
      before={
        played.length ? (
          <section aria-label="Recently played">
            <h2 className="sec">Recently played</h2>
            <div className="strip sq">
              {played.map((x) =>
                x.album ? (
                  <AlbumTile key={x.album.id} album={x.album} caption={x.album.artistName} />
                ) : x.artist ? (
                  <ArtistTile key={x.artist.id} artist={x.artist} />
                ) : x.playlist ? (
                  <PlaylistTile key={x.playlist.id} playlist={x.playlist} />
                ) : null,
              )}
            </div>
          </section>
        ) : null
      }
      sel={profile.kind === "kid" ? undefined : sel}
    >
      {fav.loading ? (
        <p className="sub">Loading</p>
      ) : !albums.length ? (
        <Empty />
      ) : shown.length ? (
        <div className="grid sq" {...sel.listProps}>
          {shown.map((a) => (
            <Pickable key={a.id} sel={sel} id={a.id} label={a.title}>
              <AlbumTile album={a} caption={a.artistName} />
            </Pickable>
          ))}
        </div>
      ) : (
        <p className="sub">No albums match.</p>
      )}
    </Frame>
  );
}

export function ArtistsView() {
  const { api, profile } = useSession();
  const list = useSuspenseQuery({
    queryKey: ["music", "artists"],
    queryFn: async () =>
      (await artistsOf(api)).sort((a, b) => a.sortName.localeCompare(b.sortName)),
    meta: { live: ["library"] },
  }).data;
  const spec: Spec = { list: "artists", toggles: FAVORITES, pick: genre(genresOf(list)) };
  const filters = useFilters(spec);
  const s = filters.state;
  // The server says which artists a genre holds; each genre is asked once.
  const inGenre = useQuery({
    queryKey: ["music", "artists", s.pick],
    queryFn: async () => new Set((await artistsOf(api, s.pick)).map((a) => a.id)),
    enabled: !!s.pick,
  }).data;
  const fav = useFavoritesFilter("artist", s);
  const shown = list.filter((a) => fav.keeps(a.id) && (!s.pick || !!inGenre?.has(a.id)));
  const sel = useSelection(shown.map((a) => a.id));
  return (
    <Frame
      label="Artists"
      line={<FilterLine spec={spec} filters={filters} />}
      sel={profile.kind === "kid" ? undefined : sel}
    >
      {fav.loading || (s.pick && !inGenre) ? (
        <p className="sub">Loading</p>
      ) : !list.length ? (
        <Empty />
      ) : shown.length ? (
        <div className="grid sq" {...sel.listProps}>
          {shown.map((a) => (
            <Pickable key={a.id} sel={sel} id={a.id} label={a.name}>
              <ArtistTile artist={a} />
            </Pickable>
          ))}
        </div>
      ) : (
        <p className="sub">No artists match.</p>
      )}
    </Frame>
  );
}

export function SongsView() {
  const { api, profile } = useSession();
  const play = usePlay();
  const current = useMusic()?.q.current?.id;
  // Albums carry the genres songs are filed under, which the Genre menu offers.
  // shortcut: every song loads at once, as albums do; page it when libraries outgrow that.
  const albums = useSuspenseQuery({
    queryKey: ["music", "albums", "all"],
    queryFn: () => albumsOf(api),
    meta: { live: ["library"] },
  }).data;
  const spec: Spec = {
    list: "songs",
    toggles: FAVORITES,
    pick: genre(genresOf(albums)),
    sorts: SONG_SORTS,
  };
  const filters = useFilters(spec);
  const s = filters.state;
  const songs = useQuery({
    queryKey: ["music", "songs", s.sort, s.pick],
    queryFn: () => songsOf(api, { sort: s.sort as Schemas["MusicSongSort"], genreId: s.pick }),
    placeholderData: keepPreviousData,
    meta: { live: ["library"] },
  });
  // Whether the library has any song, which a genre's empty answer does not say.
  const total = useQuery({
    queryKey: ["music", "songs", "total"],
    queryFn: async () =>
      (await ok(api.GET("/music/songs", { params: { query: { limit: 1 } } }))).total,
    enabled: !!s.pick,
    meta: { live: ["library"] },
  }).data;
  const fav = useFavoritesFilter("song", s);
  const all = songs.data;
  const shown = all?.filter((x) => fav.keeps(x.id)) ?? [];
  const sel = useSelection(shown.map((x) => x.id));
  const empty = !s.pick ? !all?.length : total === 0;
  return (
    <Frame
      label="Songs"
      line={<FilterLine spec={spec} filters={filters} />}
      sel={profile.kind === "kid" ? undefined : sel}
    >
      {songs.error ? (
        <p className="err" role="alert">
          {songs.error.message}
        </p>
      ) : !all || fav.loading || (s.pick && total === undefined) ? (
        <p className="sub">Loading</p>
      ) : empty ? (
        <Empty />
      ) : shown.length ? (
        <ol className="tracks" {...sel.listProps}>
          {shown.map((x, i) => (
            <SongRow
              key={x.id}
              id={x.id}
              title={x.title}
              sub={`${x.artistName} · ${x.albumTitle}`}
              ms={x.durationMs}
              playing={x.id === current}
              onPlay={() => play(shown, i, "Songs", "/music?view=songs")}
              selection={sel.itemProps(x.id)}
            />
          ))}
        </ol>
      ) : (
        <p className="sub">No songs match.</p>
      )}
    </Frame>
  );
}

/** Whether the profile gets a Playlists view: an adult always, a kid once a playlist is shared with them. */
export function usePlaylistsShown() {
  const { api, profile } = useSession();
  return useSuspenseQuery({
    queryKey: ["music", "has-playlists", profile.id],
    queryFn: async () =>
      profile.kind === "adult" ||
      (await ok(
        api.GET("/profiles/{profileId}/playlists", {
          params: { path: { profileId: profile.id }, query: { kind: "music", limit: 1 } },
        }),
      ).then(
        (p) => p.items.length > 0,
        () => false,
      )),
    meta: { live: ["playlist"] },
  }).data;
}

export function PlaylistsView() {
  const { api, profile } = useSession();
  const lists = useSuspenseQuery({
    queryKey: ["music", "playlists", profile.id],
    queryFn: () =>
      paged((offset) =>
        ok(
          api.GET("/profiles/{profileId}/playlists", {
            params: {
              path: { profileId: profile.id },
              query: { kind: "music", limit: 200, offset },
            },
          }),
        ),
      ),
    meta: { live: ["playlist"] },
  }).data;
  return (
    <Frame
      label="Playlists"
      line={
        <div className="filters">
          <span className="grow" />
          {profile.kind === "adult" ? <NewPlaylist kind="music" /> : null}
        </div>
      }
    >
      {lists.length ? (
        <div className="grid sq">
          {lists.map((p) => (
            <PlaylistTile key={p.id} playlist={p} />
          ))}
        </div>
      ) : (
        <p className="sub">No playlists yet.</p>
      )}
    </Frame>
  );
}

export function StationsView() {
  const { api, profile } = useSession();
  const all = useSuspenseQuery({
    queryKey: ["music", "stations"],
    queryFn: () =>
      paged((offset) =>
        ok(api.GET("/stations", { params: { query: { kind: "music", limit: 200, offset } } })),
      ),
    meta: { live: ["station"] },
  }).data;
  return (
    <Frame
      label="Stations"
      line={
        <div className="filters">
          <span className="grow" />
          {profile.kind === "adult" ? (
            <Link className="btn s" to="/station-new?kind=music">
              <Icon name="plus" size={16} />
              New station
            </Link>
          ) : null}
        </div>
      }
    >
      {all.length ? (
        <div className="grid sq">
          {all.map((st) => (
            <StationTile key={st.id} station={st} />
          ))}
        </div>
      ) : (
        <p className="sub">No stations yet.</p>
      )}
    </Frame>
  );
}
