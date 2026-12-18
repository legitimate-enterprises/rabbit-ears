// A stand-in for TMDB's API, which the e2e server reaches through RABBIT_EARS_TMDB_URL. The
// specs that use it start it themselves; the config only needs its address.
import { createServer, type Server } from "node:http";

export const tmdbStubPort = 18480 + Number(process.env.E2E_PORT_OFFSET ?? 0);

export const MOVIE = {
  id: 9001,
  title: "Lantern Harbor",
  overview: "A lighthouse keeper learns the sea keeps its own books.",
  release_date: "2024-05-01",
  genres: [{ id: 18, name: "Drama" }],
  runtime: 101,
};
export const SHOW = {
  id: 9002,
  name: "Orbit Row",
  overview: "Neighbors on a space station share one corridor.",
  first_air_date: "2023-09-12",
  genres: [{ id: 10765, name: "Sci-Fi" }],
  episode_run_time: [42],
  seasons: [{ season_number: 1, name: "Season 1", episode_count: 8, air_date: "2023-09-12" }],
};

/** Starts the stub on tmdbStubPort; its feeds and search answer with MOVIE and SHOW. */
export function startTmdbStub(): Promise<Server> {
  const movie = { ...MOVIE, media_type: "movie" };
  const show = { ...SHOW, media_type: "tv" };
  const page = (results: object[], q: URLSearchParams) => ({
    // One page of results; a second page is empty.
    results: q.get("page") === "2" ? [] : results,
    total_pages: 1,
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://stub");
    const q = url.searchParams;
    const reply = (body: object) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(body));
    };
    const path = url.pathname;
    if (path === "/authentication") return reply({ success: true });
    if (path === "/trending/all/week") return reply(page([movie, show], q));
    if (path === "/discover/movie") return reply(page([MOVIE], q));
    if (path === "/discover/tv") return reply(page([SHOW], q));
    if (path === "/search/multi") {
      const text = (q.get("query") ?? "").toLowerCase();
      const hits = [movie, show].filter((t) =>
        ("title" in t ? t.title : t.name).toLowerCase().includes(text),
      );
      return reply(page(hits, q));
    }
    if (path === `/movie/${MOVIE.id}`) return reply(MOVIE);
    if (path === `/tv/${SHOW.id}`) return reply({ ...SHOW, external_ids: { tvdb_id: 0 } });
    res.statusCode = 404;
    reply({ success: false });
  });
  return new Promise((resolve) => server.listen(tmdbStubPort, "127.0.0.1", () => resolve(server)));
}
