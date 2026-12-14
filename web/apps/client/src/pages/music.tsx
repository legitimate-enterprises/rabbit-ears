// Music: the library as albums, artists, songs, playlists and stations, one view at a time.
import { useSearchParams } from "react-router";
import { ViewTabs } from "../components/browse-tiles";
import { PlaylistsView, usePlaylistsShown } from "../components/playlist-tiles";
import { AlbumsView, ArtistsView, SongsView, StationsView } from "../music/library-views";

const VIEWS = {
  albums: ["Albums", AlbumsView],
  artists: ["Artists", ArtistsView],
  songs: ["Songs", SongsView],
  playlists: ["Playlists", () => <PlaylistsView kind="music" />],
  stations: ["Stations", StationsView],
} as const;
type View = keyof typeof VIEWS;

export default function MusicPage() {
  const shown = usePlaylistsShown("music");
  const asked = useSearchParams()[0].get("view") ?? "albums";
  const view: View =
    asked in VIEWS && (shown || asked !== "playlists") ? (asked as View) : "albums";
  const Current = VIEWS[view][1];
  return (
    <>
      <div className="titlerow">
        <h1 className="hidden">Music</h1>
        <ViewTabs
          views={(Object.keys(VIEWS) as View[]).map(
            (v) =>
              (shown || v !== "playlists") && [
                VIEWS[v][0],
                v === "albums" ? "/music" : `/music?view=${v}`,
                v === view,
              ],
          )}
        />
      </div>
      <Current key={view} />
    </>
  );
}
