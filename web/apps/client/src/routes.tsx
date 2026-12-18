// Every client route, by its path's first segment. Each page is its own file under pages/ and
// loads on demand; porting a page edits that file only, never this table.
import { lazy, type ReactElement } from "react";
import type { SectionKey } from "./sections";

const Home = lazy(() => import("./pages/home"));
const Grid = lazy(() => import("./pages/grid"));
const Movie = lazy(() => import("./pages/movie"));
const Show = lazy(() => import("./pages/show"));
const Season = lazy(() => import("./pages/season"));
const Episode = lazy(() => import("./pages/episode"));
const Video = lazy(() => import("./pages/video"));
const Collection = lazy(() => import("./pages/collection"));
const Occasion = lazy(() => import("./pages/occasion"));
const Station = lazy(() => import("./pages/station"));
const Stations = lazy(() => import("./pages/stations"));
const StationNew = lazy(() => import("./pages/station-new"));
const StationEdit = lazy(() => import("./pages/station-edit"));
const Tune = lazy(() => import("./pages/tune"));
const Preferences = lazy(() => import("./pages/preferences"));
const Search = lazy(() => import("./pages/search"));
const Person = lazy(() => import("./pages/person"));
const Music = lazy(() => import("./pages/music"));
const Artist = lazy(() => import("./pages/artist"));
const Album = lazy(() => import("./pages/album"));
const NowPlaying = lazy(() => import("./pages/now-playing"));
const Playlist = lazy(() => import("./pages/playlist"));
const YouTube = lazy(() => import("./pages/youtube"));
const Channel = lazy(() => import("./pages/channel"));
const Who = lazy(() => import("./pages/who"));
const Play = lazy(() => import("./pages/play"));
const Link = lazy(() => import("./pages/link"));
const Discover = lazy(() => import("./discover/discover"));
const DiscoverTitle = lazy(() => import("./discover/title"));
const MyRequests = lazy(() => import("./discover/my-requests"));

export interface RouteDef {
  /** The path's first segment; "home" for /. */
  key: string;
  /** A react-router path pattern. */
  path: string;
  element?: ReactElement;
  /** Drawn without the top bar: the player and the forms. */
  bare?: true;
  /** A form only an adult may open; a kid who types one lands on Home. */
  adult?: true;
  /** A page of the requests feature; Home takes whoever the server does not offer it to. */
  requests?: true;
  /** The top bar's section it belongs to, when it is not a section itself. */
  section?: SectionKey;
  /** Where a page that moved now is; the rest of its old path is appended to it. */
  moved?: string;
}

export const ROUTES: RouteDef[] = [
  { key: "home", path: "/", element: <Home /> },
  { key: "tv", path: "/tv", element: <Grid kind="tv" /> },
  { key: "movies", path: "/movies", element: <Grid kind="movies" /> },
  { key: "movie", path: "/movie/:id", element: <Movie />, section: "movies" },
  { key: "collection", path: "/collection/:id", element: <Collection />, section: "movies" },
  { key: "occasion", path: "/occasion/:id", element: <Occasion /> },
  { key: "station", path: "/station/:id", element: <Station />, section: "stations" },
  { key: "stations", path: "/stations", element: <Stations /> },
  { key: "station-new", path: "/station-new", element: <StationNew />, bare: true, adult: true },
  {
    key: "station-edit",
    path: "/station-edit/:id",
    element: <StationEdit />,
    bare: true,
    adult: true,
  },
  { key: "tune", path: "/tune/:id", element: <Tune />, bare: true },
  { key: "preferences", path: "/preferences/*", element: <Preferences /> },
  { key: "friends", path: "/friends/*", moved: "/preferences/friends" },
  { key: "household", path: "/household/*", moved: "/preferences/household" },
  { key: "add-kid", path: "/add-kid/*", moved: "/preferences/household/add-kid" },
  { key: "add-adult", path: "/add-adult/*", moved: "/preferences/household/add-adult" },
  { key: "password", path: "/password/*", moved: "/preferences/account/password" },
  { key: "kid", path: "/kid/*", moved: "/preferences/household/kid" },
  { key: "favorites", path: "/favorites/*", moved: "/" },
  { key: "show", path: "/show/:id", element: <Show />, section: "tv" },
  { key: "season", path: "/season/:id", element: <Season />, section: "tv" },
  { key: "episode", path: "/episode/:id", element: <Episode />, section: "tv" },
  { key: "search", path: "/search", element: <Search /> },
  { key: "person", path: "/person/:id", element: <Person /> },
  { key: "music", path: "/music", element: <Music /> },
  { key: "artist", path: "/artist/:id", element: <Artist />, section: "music" },
  { key: "album", path: "/album/:id", element: <Album />, section: "music" },
  { key: "now-playing", path: "/now-playing", element: <NowPlaying />, section: "music" },
  { key: "playlist", path: "/playlist/:id", element: <Playlist /> },
  { key: "youtube", path: "/youtube", element: <YouTube /> },
  { key: "channel", path: "/channel/:id", element: <Channel />, section: "youtube" },
  { key: "video", path: "/video/:id", element: <Video />, section: "youtube" },
  { key: "discover", path: "/discover", element: <Discover />, adult: true, requests: true },
  {
    key: "discover-movie",
    path: "/discover/movie/:tmdbId",
    element: <DiscoverTitle kind="movie" />,
    adult: true,
    requests: true,
  },
  {
    key: "discover-show",
    path: "/discover/show/:tmdbId",
    element: <DiscoverTitle kind="show" />,
    adult: true,
    requests: true,
  },
  {
    key: "discover-requests",
    path: "/discover/requests",
    element: <MyRequests />,
    adult: true,
    requests: true,
  },
  { key: "who", path: "/who", element: <Who />, bare: true },
  { key: "play", path: "/play/:id", element: <Play />, bare: true },
  { key: "link", path: "/link", element: <Link />, bare: true },
];

const byKey = new Map(ROUTES.map((r) => [r.key, r]));

/** The top bar's section a route belongs to: its own, or the one it names. */
export const sectionOf = (key: string): string | undefined => byKey.get(key)?.section;
