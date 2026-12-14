// What the Dashboard and Needs attention both ask: the title of what a session or a conversion
// plays, and the target of a conversion.
import { ApiError, ok, type Api, type Schemas } from "@rabbit-ears/core";
import { VERDICT } from "@rabbit-ears/core/format";

/** What a page's polls have already resolved, so a poll asks only about what is new. */
export const known = () => ({
  titles: new Map<string, string>(),
  files: new Map<string, string | undefined>(),
  who: new Map<string, string>(),
  dev: new Map<string, string>(),
});
export type Known = ReturnType<typeof known>;

// Held by the api rather than the page: a page that suspends on its first read is built again.
const byApi = new WeakMap<Api, Known>();
export const knownFor = (api: Api) => {
  let k = byApi.get(api);
  if (!k) byApi.set(api, (k = known()));
  return k;
};

// /items finds movies, shows, seasons and episodes only; a song or a YouTube video has its own endpoint.
export async function playingTitle(api: Api, id?: string, seen?: Known["titles"]) {
  if (id === undefined) return undefined;
  const hit = seen?.get(id);
  if (hit) return hit;
  const lookups = [
    async () => {
      const i = await ok(api.GET("/items/{itemId}", { params: { path: { itemId: id } } }));
      return i.metadata?.title ?? i.parsedTitle;
    },
    async () =>
      (await ok(api.GET("/music/songs/{songId}", { params: { path: { songId: id } } }))).title,
    async () =>
      (await ok(api.GET("/youtube/videos/{videoId}", { params: { path: { videoId: id } } }))).title,
  ];
  for (const look of lookups)
    try {
      const name = await look();
      seen?.set(id, name);
      return name;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) return undefined;
    }
}

// A conversion's target: the converted picture's height, a song's audio bitrate, or how a copied picture is carried.
export const target = (c: Schemas["Conversion"]) =>
  c.height
    ? `${c.height}p`
    : c.container === "m4a"
      ? `${Math.round(c.bitrate / 1000)} kbps`
      : VERDICT[c.verdict];

/** The libraries' scan tasks (kind "scan:<library id>"), by library id. */
export const scansOf = (tasks: Schemas["Task"][]) =>
  new Map(tasks.filter((t) => t.kind.startsWith("scan:")).map((t) => [t.kind.slice(5), t]));
