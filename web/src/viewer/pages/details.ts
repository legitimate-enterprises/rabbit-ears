import { h } from "../../shared/dom";
import { ok } from "../../shared/api";
import { bytes } from "../../admin/format";
import type { Schemas } from "../../api/client";
import { tint } from "../../api/uid";
import {
  epCode,
  inProgress,
  episodesOf,
  itemOf,
  playFraction,
  playTarget,
  resumeFraction,
  seasonsOf,
  title,
  watchState,
  watchStates,
  type Ctx,
  type Item,
  type WatchState,
} from "../data";
import { deviceSnapshot } from "../device";
import { defaultEdition, editionLabel, preselect, resumeHref, resumes } from "../editions";
import {
  airDate,
  episodeSub,
  hms,
  left,
  plural,
  runtime,
  seasonSub,
  since,
  subtitles,
} from "../format";
import { resolutionLabel, mbps } from "../playback";
import {
  allowedRows,
  art,
  actionRow,
  back,
  captionOf,
  castRow,
  crewRow,
  eyebrow,
  forRows,
  formatLine,
  headline,
  icon,
  meta,
  opt,
  playSpan,
  refresh,
  subline,
  tile,
  withWatched,
} from "../ui";
import { more } from "../more";
import { countsOf, marksOf, watchDot, watchStatus, watchToggle } from "../watched";
import { artKey, artOf } from "../artwork";
import { togetherRow as together, watchTogether } from "../together";
import { markWatched } from "../select";
import { shuffleButton } from "../shuffle";
import { star } from "../favorites";
import { occasionRows } from "./occasion";
import { addToPlaylist, addToStation } from "./playlists";
import { videoTile } from "./youtube";

type File = Schemas["MediaFile"];
const kv = (rows: [string, string | Node | undefined][]) =>
  h(
    "dl.kv",
    ...rows.filter(([, v]) => v).flatMap(([k, v]) => [h("dt", k), h("dd", v as string | Node)]),
  );
const seasonName = (se: Item) => (se.seasonNumber === 0 ? "Specials" : `Season ${se.seasonNumber}`);
const synopsis = (i: Item) => (i.metadata?.overview ? h("p.synopsis", i.metadata.overview) : null);

async function put(ctx: Ctx, id: string, watched: boolean) {
  await ok(
    ctx.api.PUT("/profiles/{profileId}/watch-state/{itemId}", {
      params: { path: { profileId: ctx.profile.id, itemId: id } },
      body: { watched, positionMs: 0 },
    }),
  );
}
/** Takes a title out of progress, keeping whether it was watched. */
async function dismiss(ctx: Ctx, id: string) {
  await ok(
    ctx.api.DELETE("/profiles/{profileId}/watch-state/{itemId}/position", {
      params: { path: { profileId: ctx.profile.id, itemId: id } },
    }),
  );
}
async function files(ctx: Ctx, id: string): Promise<File[]> {
  return (await ok(ctx.api.GET("/media-files", { params: { query: { itemId: id } } })))
    .items as File[];
}
const lang = (t: Schemas["Track"]) => t.title || t.language || "Unknown";
const audioLabel = (t: Schemas["Track"]) =>
  `${lang(t)} - ${t.codec.toUpperCase()}${t.channelLayout ? " " + t.channelLayout : ""}`;
const audioList = (audio: Schemas["Track"][]) => audio.map(audioLabel).join(", ");
const credits = (ctx: Ctx, itemId: string) =>
  ok(ctx.api.GET("/items/{itemId}/credits", { params: { path: { itemId } } }));
const genres = (i: Item) => i.genres?.map((g) => g.name).join(", ");
// What relates is extra to the page: a read that fails leaves it out.
type Related = Schemas["ItemRelated"];
const related = (ctx: Ctx, itemId: string): Promise<Related> =>
  ok(ctx.api.GET("/items/{itemId}/related", { params: { path: { itemId } } })).catch(() => ({
    collections: [],
  }));

/**
 * The sections that end a title's page, one card each: what is next, then what came before. A card
 * takes the current page's place in history so Back skips it.
 */
function neighbors<T>(
  noun: "film" | "episode" | "video",
  { next, previous }: { next?: T; previous?: T },
  card: (x: T) => HTMLElement,
) {
  return (
    [
      ["Next", next],
      ["Previous", previous],
    ] as const
  ).map(([dir, x]) => {
    if (!x) return null;
    const a = card(x);
    a.addEventListener("click", (e) => {
      e.preventDefault();
      location.replace(a.getAttribute("href")!);
    });
    const name = `${dir} ${noun}`;
    return h(
      "section",
      { "aria-label": name },
      h("h2.sec", name),
      h(noun === "episode" ? "div.eps" : "div.strip", a),
    );
  });
}

const collectionRows = async (ctx: Ctx, r: Related) => {
  const mark = await marksOf(
    ctx,
    r.collections.flatMap((c) => c.items),
  );
  return r.collections.map(({ collection: { name }, items }) =>
    h(
      "section",
      { "aria-label": name },
      h("h2.sec", name),
      h("div.strip", ...items.map((i) => tile(i, captionOf(i), mark(i)))),
    ),
  );
};

// The same snapshot play starts with, so the line names the verdict play would get.
async function videoLine(ctx: Ctx, itemId: string, f?: File) {
  const v = f?.tracks.find((t) => t.kind === "video");
  if (!f || !v) return undefined;
  const verdict = await ok(
    ctx.api.POST("/items/{itemId}/playability", {
      params: { path: { itemId } },
      body: await deviceSnapshot(),
    }),
  ).then(
    (p) => p.verdict,
    () => undefined,
  );
  const direct = verdict === "direct_play";
  return h(
    "span",
    [
      v.width && v.height ? resolutionLabel(v.width, v.height) : "",
      v.hdrFormat?.toUpperCase().replace("_", " "),
      v.codec.toUpperCase(),
      f.bitrate ? mbps(f.bitrate) : "",
    ]
      .filter(Boolean)
      .join(" - ") + " - ",
    h(
      `span.${direct ? "ok" : "warn"}`,
      direct
        ? "Direct play on this device"
        : verdict
          ? "Converted for this device"
          : "No way to play this on this device",
    ),
  );
}

/** A radio group for More, filling into. A pick runs on and leaves the menu open, the pick checked. */
function radioRows(
  cap: string,
  choices: [id: string, label: string][],
  current: string,
  on: (id: string) => void,
  into = h("div", { role: "presentation" }),
) {
  const rows = choices.map(([id, label]) => {
    const r = opt(
      label,
      () => {
        on(id);
        rows.forEach((x, n) => {
          x.setAttribute("aria-checked", String(choices[n][0] === id));
          x.querySelector(".chk")!.replaceChildren(
            ...(choices[n][0] === id ? [icon("check", 14)] : []),
          );
        });
      },
      id === current,
    );
    r.setAttribute("role", "menuitemradio");
    r.setAttribute("data-keep", "");
    return r;
  });
  into.replaceChildren(h("div.cap", { role: "presentation" }, cap), ...rows);
  return into;
}

const editionRows = (
  eds: NonNullable<Item["editions"]>,
  current: string,
  on: (id: string) => void,
) =>
  radioRows(
    "Edition",
    eds.map((e) => [e.id, editionLabel(e)]),
    current,
    on,
  );

/**
 * The For rows for an adult, setting the audience of the movie or show `i`: the four choices, By
 * rating checked while it has no mark, and choosing it clears the mark.
 */
function audienceOf(ctx: Ctx, i: Item) {
  const path = { params: { path: { itemId: i.id } } };
  return forRows(
    i.audience,
    async (audience) => {
      await ok(ctx.api.PUT("/items/{itemId}/audience", { ...path, body: { audience } }));
      refresh();
    },
    async () => {
      if (i.audience !== undefined) await ok(ctx.api.DELETE("/items/{itemId}/audience", path));
      refresh();
    },
  );
}

const goTo = (label: string, href: string) => opt(label, href);

export async function movie(ctx: Ctx, [id]: string[]): Promise<HTMLElement[]> {
  const [m, fs, w, cr, rel, seasonal] = await Promise.all([
    ok(ctx.api.GET("/items/{itemId}", { params: { path: { itemId: id } } })),
    files(ctx, id),
    watchState(ctx, id),
    credits(ctx, id),
    related(ctx, id),
    occasionRows(ctx, id),
  ]);
  const eds = m.editions ?? [];
  let editionId = eds.length > 1 ? preselect(eds, w)?.id : undefined;
  // Track lines and file come from the copy the selected edition plays.
  const fileOf = () => {
    const e = eds.find((x) => x.id === editionId) ?? defaultEdition(eds);
    return e ? fs.find((x) => x.id === e.copies.find((c) => !c.unavailable)?.mediaFileId) : fs[0];
  };
  const play = h("a.btn.p", icon("play", 16), "Play");
  const label = play.lastChild as Text;
  const startOver = inProgress(w) ? opt("Start over", "#") : null;
  const poster = withWatched(
    art(m, "poster220"),
    resumeFraction(w, (m.metadata?.runtimeMinutes ?? 0) * 60000),
  );
  const update = () => {
    const q = new URLSearchParams();
    if (editionId) q.set("edition", editionId);
    play.setAttribute("href", `#/play/${m.id}${q.size ? `?${q}` : ""}`);
    q.set("pos", "0");
    startOver?.setAttribute("href", `#/play/${m.id}?${q}`);
    label.data = resumes(eds, w, editionId) ? "Resume" : "Play";
    poster.querySelector(".bar")?.toggleAttribute("hidden", !resumes(eds, w, editionId));
  };
  update();
  const collections = m.collections?.length
    ? h(
        "span",
        ...m.collections.flatMap((c, n) => [
          n ? ", " : "",
          h("a", { href: `#/collection/${c.id}` }, c.name),
        ]),
      )
    : undefined;
  const rows = async (): Promise<HTMLElement> => {
    const f = fileOf();
    const audio = f?.tracks.filter((t) => t.kind === "audio") ?? [];
    return kv([
      ["Audio", audioList(audio)],
      ["Subtitles", subtitles(f?.tracks ?? [])],
      ["Collections", collections],
      ["Video", await videoLine(ctx, m.id, f)],
      ["File", f ? `${f.path.split("/").pop()} - ${bytes(f.sizeBytes)}` : undefined],
    ]);
  };
  const mark = await marksOf(
    ctx,
    [rel.next, rel.previous].filter((i): i is Item => !!i),
  );
  let list = await rows();
  let fmt = formatLine(fileOf()?.tracks ?? []);
  const choose = async (id: string) => {
    editionId = id;
    update();
    const next = await rows();
    // A later pick has already moved on.
    if (editionId !== id) return;
    list.replaceWith(next);
    list = next;
    const line = formatLine(fileOf()?.tracks ?? []);
    fmt.replaceWith(line);
    fmt = line;
  };
  const edition = editionId ? editionRows(eds, editionId, (id) => void choose(id)) : undefined;
  // A Watch together plays the default edition, so the choice goes while inside one.
  const tg = await watchTogether(ctx, { id: m.id }, play, (yes) => {
    if (startOver) startOver.hidden = yes;
    if (!edition || edition.hidden === yes) return;
    edition.hidden = yes;
    if (yes) {
      const rows = edition.querySelectorAll<HTMLElement>("[role=menuitemradio]");
      rows[eds.findIndex((e) => e.id === defaultEdition(eds).id)]?.click();
    }
  });
  return [
    back("Movies", "#/movies"),
    h(
      "div.detail",
      poster,
      h(
        "div.info",
        headline(title(m), m.parsedYear, m.metadata?.contentRating),
        meta(
          runtime(m.metadata?.runtimeMinutes),
          genres(m),
          inProgress(w) && h("span.amber", left(m.metadata?.runtimeMinutes, w!.positionMs)),
        ),
        fmt,
        tg.note,
        actionRow({
          play,
          watch: watchToggle(watchStatus(w), (watched) => put(ctx, m.id, watched)),
          fav: star(ctx, "movie", m.id),
          more: more(
            "movie",
            { adult: ctx.profile.kind === "adult", started: inProgress(w) },
            {
              startOver: () => startOver,
              edition: () => edition,
              dismiss: () => opt("Dismiss", async () => (await dismiss(ctx, m.id), refresh())),
              together: () => together(tg),
              addPlaylist: () => addToPlaylist(ctx, m.id, "movies", () => editionId),
              addStation: () => addToStation(ctx, m.id, "movies", () => editionId),
              for: () => audienceOf(ctx, m),
            },
            await allowedRows(ctx, m.id),
          ),
        }),
        synopsis(m),
      ),
    ),
    ...(await collectionRows(ctx, rel)),
    ...seasonal,
    castRow(cr.cast),
    crewRow(cr.crew),
    h("section", { "aria-label": "Details" }, h("h2.sec", "Details"), list),
    ...neighbors("film", rel, (i) => tile(i, captionOf(i), mark(i))),
  ].filter((e): e is HTMLElement => !!e);
}

export async function show(ctx: Ctx, [id]: string[]): Promise<HTMLElement[]> {
  const [s, t, ws, cr, seasonal] = await Promise.all([
    itemOf(ctx, id, "show"),
    seasonsOf(ctx, id),
    watchStates(ctx, id),
    credits(ctx, id),
    occasionRows(ctx, id),
  ]);
  const eps = [...t.episodes.values()].flat();
  const target = playTarget(eps, ws);
  const next = target?.episode;
  const w = next && ws.get(next.id);
  const play = next
    ? h(
        "a.btn.p",
        { href: resumeHref(next.id, w) },
        icon("play", 16),
        target.resume ? "Resume" : "Play",
      )
    : null;
  const tg = play && next ? await watchTogether(ctx, { id: next.id }, play) : undefined;
  return [
    back("TV", "#/tv"),
    h(
      "div.detail",
      art(s, "poster220"),
      h(
        "div.info",
        headline(title(s), s.parsedYear, s.metadata?.contentRating),
        meta(
          runtime(s.metadata?.runtimeMinutes),
          t.seasons.length ? plural(t.seasons.length, "season") : undefined,
          genres(s),
          next &&
            inProgress(w) &&
            h(
              "span.amber",
              `${left(next.metadata?.runtimeMinutes, w!.positionMs)} in ${epCode(next)}`,
            ),
        ),
        tg?.note,
        actionRow({
          play,
          span: next && playSpan(epCode(next), title(next)),
          shuffle: shuffleButton(ctx, eps, s),
          watch: watchToggle(watchStatus(countsOf(eps, ws)), (watched) =>
            markWatched(ctx, [s.id], watched),
          ),
          fav: star(ctx, "show", s.id),
          more: more(
            "show",
            { adult: ctx.profile.kind === "adult", started: false },
            {
              together: () => tg && together(tg),
              addPlaylist: () => addToPlaylist(ctx, s.id, "tv"),
              addStation: () => addToStation(ctx, s.id, "tv"),
              for: () => audienceOf(ctx, s),
            },
            await allowedRows(ctx, s.id),
          ),
        }),
        synopsis(s),
      ),
    ),
    ...seasonal,
    castRow(cr.cast),
    crewRow(cr.crew),
    h(
      "section",
      { "aria-label": "Seasons" },
      h("h2.sec", "Seasons"),
      h(
        "div.strip",
        ...t.seasons.map((se) => {
          const es = t.episodes.get(se.id) ?? [];
          return h(
            "a.poster.season",
            { href: `#/season/${se.id}` },
            h(
              "div.art.p",
              {
                style: `background:var(--c${tint(se.id, 10)})`,
                "data-art": artKey(se),
                "data-ph": "show",
              },
              watchDot(watchStatus(countsOf(es, ws))),
            ),
            h("b", seasonName(se)),
            h("span.sub", seasonSub(se, es.length, s.metadata?.runtimeMinutes, es[0])),
          );
        }),
      ),
    ),
  ].filter((e): e is HTMLElement => !!e);
}

function episodeRow(e: Item, ws: Map<string, WatchState>, current?: boolean, numbered = false) {
  const w = ws.get(e.id);
  const rt = e.metadata?.runtimeMinutes;
  return h(
    "a.ep",
    { href: `#/episode/${e.id}`, "aria-current": current ? "true" : undefined },
    withWatched(
      h(
        "div.art.thumb200",
        {
          style: `background:var(--c${tint(e.id, 10)})`,
          "data-art": artKey(e),
          "data-ph": "show",
        },
        watchDot(watchStatus(w)),
      ),
      playFraction(e, ws),
    ),
    h(
      "span",
      h("b", numbered ? `${e.episodeNumber}. ${title(e)}` : title(e)),
      subline(episodeSub(e), inProgress(w) ? left(rt, w!.positionMs) : undefined),
      e.metadata?.overview ? h("span.desc", e.metadata.overview) : null,
    ),
  );
}

export async function season(ctx: Ctx, [id]: string[]): Promise<HTMLElement[]> {
  const [se, eps, ws] = await Promise.all([
    itemOf(ctx, id, "season"),
    episodesOf(ctx, id),
    watchStates(ctx, id),
  ]);
  const sh = await itemOf(ctx, se.parentId!, "show");
  const target = playTarget(eps, ws);
  const next = target?.episode;
  const year = (se.metadata?.releaseDate ?? eps[0]?.metadata?.releaseDate)?.slice(0, 4);
  const play = next
    ? h(
        "a.btn.p",
        { href: resumeHref(next.id, ws.get(next.id)) },
        icon("play", 16),
        target.resume ? "Resume" : "Play",
      )
    : null;
  const tg = play && next ? await watchTogether(ctx, { id: next.id }, play) : undefined;
  return [
    back(title(sh), `#/show/${sh.id}`),
    h(
      "div.detail",
      art(se, "poster160"),
      h(
        "div.info",
        eyebrow([title(sh), `#/show/${sh.id}`]),
        headline(seasonName(se), year, sh.metadata?.contentRating),
        meta(
          runtime(se.metadata?.runtimeMinutes ?? sh.metadata?.runtimeMinutes),
          eps.length ? plural(eps.length, "episode") : undefined,
        ),
        tg?.note,
        actionRow({
          play,
          span: next && playSpan(epCode(next), title(next)),
          shuffle: shuffleButton(ctx, eps, sh),
          watch: watchToggle(watchStatus(countsOf(eps, ws)), (watched) =>
            markWatched(ctx, [se.id], watched),
          ),
          fav: star(ctx, "season", se.id),
          more: more(
            "season",
            { adult: ctx.profile.kind === "adult", started: false },
            {
              together: () => tg && together(tg),
              goShow: () => goTo("Go to show", `#/show/${sh.id}`),
              addPlaylist: () => addToPlaylist(ctx, se.id, "tv"),
              addStation: () => addToStation(ctx, se.id, "tv"),
              for: () => audienceOf(ctx, sh),
            },
          ),
        }),
        synopsis(se),
      ),
    ),
    h(
      "section",
      { "aria-label": "Episodes" },
      h("h2.sec", "Episodes"),
      h("div.eps", ...eps.map((e) => episodeRow(e, ws, e.id === next?.id, true))),
    ),
  ];
}

export async function episode(ctx: Ctx, [id]: string[]): Promise<HTMLElement[]> {
  const [e, fs, rel, cr] = await Promise.all([
    itemOf(ctx, id, "episode"),
    files(ctx, id),
    related(ctx, id),
    credits(ctx, id).catch(() => ({ cast: [], crew: [] })),
  ]);
  const se = await itemOf(ctx, e.parentId!, "season");
  const sh = await itemOf(ctx, se.parentId!, "show");
  const f = fs[0];
  const ws = new Map<string, WatchState>();
  await Promise.all(
    [e, rel.next, rel.previous].map(async (x) => {
      if (!x) return;
      const s = await watchState(ctx, x.id);
      if (s) ws.set(x.id, s);
    }),
  );
  const w = ws.get(e.id);
  const a = f?.tracks
    .filter((x) => x.kind === "audio")
    .map((x) => `${lang(x)} - ${x.channelLayout ?? x.codec}`)
    .join(", ");
  const subs = subtitles(f?.tracks ?? []);
  const rt = e.metadata?.runtimeMinutes;
  const play = h(
    "a.btn.p",
    { href: resumeHref(e.id, w) },
    icon("play", 16),
    inProgress(w) ? "Resume" : "Play",
  );
  const startOver = inProgress(w) && opt("Start over", `#/play/${e.id}?pos=0`);
  const tg = await watchTogether(ctx, { id: e.id }, play);
  return [
    back(seasonName(se), `#/season/${se.id}`),
    h(
      "div.detail",
      withWatched(
        h("div.art.still", {
          style: `background:var(--c${tint(e.id, 10)})`,
          "aria-hidden": "true",
          "data-art": artKey(e),
          "data-ph": "show",
        }),
        playFraction(e, ws),
      ),
      h(
        "div.info",
        eyebrow([title(sh), `#/show/${sh.id}`], [seasonName(se), `#/season/${se.id}`]),
        headline(
          `${e.episodeNumber}. ${title(e)}`,
          undefined,
          sh.metadata?.contentRating,
          "big.ep",
        ),
        meta(
          runtime(rt),
          airDate(e.metadata?.releaseDate),
          inProgress(w) && h("span.amber", left(rt, w!.positionMs)),
        ),
        formatLine(f?.tracks ?? []),
        tg.note,
        actionRow({
          play,
          watch: watchToggle(watchStatus(w), (watched) => put(ctx, e.id, watched)),
          fav: star(ctx, "episode", e.id),
          more: more(
            "episode",
            { adult: ctx.profile.kind === "adult", started: inProgress(w) },
            {
              startOver: () => startOver,
              dismiss: () => opt("Dismiss", async () => (await dismiss(ctx, e.id), refresh())),
              together: () => together(tg),
              goShow: () => goTo("Go to show", `#/show/${sh.id}`),
              goSeason: () => goTo("Go to season", `#/season/${se.id}`),
              addPlaylist: () => addToPlaylist(ctx, e.id, "tv"),
              addStation: () => addToStation(ctx, e.id, "tv"),
              for: () => audienceOf(ctx, sh),
            },
          ),
        }),
        synopsis(e),
      ),
    ),
    h(
      "section",
      { "aria-label": "Details" },
      h("h2.sec", "Details"),
      kv([
        ["Audio", a],
        ["Subtitles", subs],
        ["Video", await videoLine(ctx, e.id, f)],
      ]),
    ),
    castRow(cr.cast),
    crewRow(cr.crew),
    ...neighbors("episode", rel, (x) => episodeRow(x, ws)),
  ].filter((e): e is HTMLElement => !!e);
}

export async function video(ctx: Ctx, [id]: string[]): Promise<HTMLElement[]> {
  const videoId = id;
  const v = await ok(ctx.api.GET("/youtube/videos/{videoId}", { params: { path: { videoId } } }));
  const [fs, rel, channel] = await Promise.all([
    files(ctx, videoId).catch(() => [] as File[]),
    ok(ctx.api.GET("/youtube/videos/{videoId}/related", { params: { path: { videoId } } })).catch(
      (): Schemas["YouTubeVideoRelated"] => ({}),
    ),
    ctx.profile.kind === "adult"
      ? ok(
          ctx.api.GET("/youtube/channels/{channelId}", {
            params: { path: { channelId: v.channelId } },
          }),
        )
      : undefined,
  ]);
  const others = (
    await ok(
      ctx.api.GET("/youtube/videos", {
        params: { query: { channelId: v.channelId, sort: "newest", limit: 13 } },
      }),
    )
  ).items
    .filter((x) => x.id !== v.id)
    .slice(0, 12);
  const f = fs[0];
  const subs = subtitles(f?.tracks ?? []);
  const resumed = v.positionMs > 0;
  const rt = v.durationMs ? Math.round(v.durationMs / 60000) : undefined;
  const play = h(
    "a.btn.p",
    { href: `#/play/${v.id}` },
    icon("play", 16),
    resumed ? "Resume" : "Play",
  );
  const startOver = resumed && opt("Start over", `#/play/${v.id}?pos=0`);
  const tg = await watchTogether(ctx, { id: v.id }, play);
  const audience = channel
    ? forRows(channel.shownAudience, async (audience) => {
        await ok(
          ctx.api.PUT("/items/{itemId}/audience", {
            params: { path: { itemId: v.channelId } },
            body: { audience },
          }),
        );
        refresh();
      })
    : [];
  return [
    back(v.channelTitle, `#/channel/${v.channelId}`),
    h(
      "div.detail",
      withWatched(
        h("div.art.v480", {
          "aria-hidden": "true",
          style: `background:var(--c${tint(v.id, 10)})`,
          "data-art": artOf(v.posterUrl),
          "data-ph": "video",
        }),
        resumeFraction(v, v.durationMs),
      ),
      h(
        "div.info",
        headline(v.title),
        meta(
          hms(v.durationMs),
          v.publishedOn && since(v.publishedOn),
          h("a", { href: `#/channel/${v.channelId}` }, v.channelTitle),
          !!rt && resumed && h("span.amber", left(rt, v.positionMs)),
        ),
        formatLine(f?.tracks ?? (v.height ? [{ kind: "video", height: v.height }] : [])),
        tg.note,
        actionRow({
          play,
          watch: watchToggle(watchStatus(v), (watched) => put(ctx, v.id, watched)),
          fav: star(ctx, "video", v.id),
          more: more(
            "video",
            { adult: ctx.profile.kind === "adult", started: resumed },
            {
              startOver: () => startOver,
              dismiss: () => opt("Dismiss", async () => (await dismiss(ctx, v.id), refresh())),
              together: () => together(tg),
              goChannel: () => goTo("Go to channel", `#/channel/${v.channelId}`),
              addPlaylist: () => addToPlaylist(ctx, v.id, "youtube"),
              addStation: () => addToStation(ctx, v.id, "youtube"),
              for: () => audience,
            },
          ),
        }),
        v.overview ? h("p.synopsis", v.overview) : null,
      ),
    ),
    h(
      "section",
      { "aria-label": "Details" },
      h("h2.sec", "Details"),
      kv([
        ["Chapters", f?.chapters.length ? String(f.chapters.length) : undefined],
        ["Subtitles", subs],
        ["Video", await videoLine(ctx, v.id, f)],
        [
          "Added",
          new Date(v.addedAt).toLocaleString(undefined, {
            dateStyle: "medium",
            timeStyle: "short",
          }),
        ],
        [
          "Source",
          /^https?:\/\//i.test(v.sourceUrl ?? "")
            ? h("a", { href: v.sourceUrl, target: "_blank", rel: "noopener" }, "Open on YouTube")
            : undefined,
        ],
      ]),
    ),
    others.length
      ? h(
          "section",
          { "aria-label": `More from ${v.channelTitle}` },
          h("h2.sec", `More from ${v.channelTitle}`),
          h("div.strip", ...others.map((x) => videoTile(x, false))),
        )
      : null,
    ...neighbors("video", rel, (x) => videoTile(x, false)),
  ].filter((e): e is HTMLElement => !!e);
}
