// The YouTube section: Videos, Channels, Playlists and Stations behind view tabs, and a
// Channel page. A kid sees the channels the server lets them.
import "../youtube.css";
import { artOf } from "../artwork";
import { h } from "../../shared/dom";
import { ok, paged } from "../../shared/api";
import type { Schemas } from "../../api/client";
import { color, resumeFraction, type Ctx } from "../data";
import { watchDot, watchStatus, watchToggle } from "../watched";
import { plural, since, videoSub } from "../format";
import {
  actionRow,
  allowedRows,
  back,
  empty,
  forRows,
  icon,
  refresh,
  section,
  sel,
  viewTabs,
  withWatched,
} from "../ui";
import { more } from "../more";
import { shuffleOf } from "../shuffle";
import { togetherRow as together, watchTogether } from "../together";
import { addToPlaylist, addToStation, hasPlaylists, playlistTiles } from "./playlists";
import { stationTiles } from "./stations";
import { selection } from "../select";
import { controls, type State } from "../controls";
import { favoriteIds, star } from "../favorites";

type Video = Schemas["YouTubeVideo"];
type Channel = Schemas["YouTubeChannel"];
type Sort = Schemas["YouTubeVideoSort"];
type VideoQuery = {
  channelId?: string;
  unwatched?: boolean;
  inProgress?: boolean;
  sort?: Sort;
};

const PAGE = 60;
const SORTS: Record<string, Sort> = {
  Newest: "newest",
  Oldest: "oldest",
  Title: "title",
  Channel: "channel",
  Length: "length",
};
const sortIn = (q: URLSearchParams) =>
  (Object.values(SORTS).includes(q.get("sort") as Sort) ? q.get("sort") : "newest") as Sort;
const sortName = (s: Sort) => Object.keys(SORTS).find((k) => SORTS[k] === s) ?? "Newest";

const art = (c: Channel, cls: string) =>
  h(`div.art.${cls}`, {
    "aria-hidden": "true",
    style: `background:${color(c.id)}`,
    "data-art": artOf(c.posterUrl),
    "data-ph": "channel",
  });

/** A video's thumbnail with the unwatched dot and the progress of one in progress. */
export const videoTile = (v: Video, withChannel: boolean) =>
  h(
    "a.poster.vid",
    { href: `#/video/${v.id}`, "data-id": v.id },
    withWatched(
      h(
        "div.art.v",
        {
          "aria-hidden": "true",
          style: `background:${color(v.id)}`,
          "data-art": artOf(v.posterUrl),
          "data-ph": "video",
        },
        watchDot(watchStatus(v)),
      ),
      resumeFraction(v, v.durationMs),
    ),
    h("b", v.title),
    h("span.sub", videoSub(v, withChannel)),
  );

/** A grid of videos that reads a page at a time; Show more reads the next. A redraw reads on until the `shown` videos it was showing are back. */
async function videoGrid(ctx: Ctx, query: VideoQuery, withChannel: boolean, shown = 0) {
  const grid = h("div.grid.vids");
  const more = h(
    "button.btn.s.more",
    { type: "button", hidden: true },
    "Show more",
  ) as HTMLButtonElement;
  let offset: number | undefined = 0;
  // Disabled while a page is read, so a second click cannot ask for the same offset.
  const load = async () => {
    more.disabled = true;
    try {
      const p = await ok(
        ctx.api.GET("/youtube/videos", { params: { query: { ...query, limit: PAGE, offset } } }),
      );
      grid.append(...p.items.map((v) => videoTile(v, withChannel)));
      offset = p.nextOffset;
      more.hidden = offset === undefined;
      if (!grid.children.length) grid.replaceChildren(h("p.sub", "No videos match."));
    } finally {
      more.disabled = false;
    }
  };
  // The count rides in the hash without a history entry, so Back leaves the page as it would have.
  const keep = () => {
    if (!grid.isConnected) return;
    const [path, q] = location.hash.split("?");
    const p = new URLSearchParams(q);
    p.set("shown", String(grid.children.length));
    history.replaceState(null, "", `${path}?${p}`);
  };
  more.addEventListener(
    "click",
    () =>
      void load()
        .then(keep)
        .catch(() => {}),
  );
  await load();
  while (offset !== undefined && grid.children.length < shown) await load();
  return h("div", grid, more);
}

const allChannels = (ctx: Ctx, sort: Schemas["YouTubeChannelSort"] = "title") =>
  paged((offset) =>
    ok(
      ctx.api.GET("/youtube/channels", {
        params: { query: { sort, limit: 200, offset } },
      }),
    ),
  );

/** Ids of the channels with a video in progress; the channel API has no such count. */
export const startedChannels = async (ctx: Ctx) =>
  new Set(
    (
      await paged((offset) =>
        ok(
          ctx.api.GET("/youtube/videos", {
            params: { query: { inProgress: true, limit: 200, offset } },
          }),
        ),
      )
    ).map((v) => v.channelId),
  );

const channelStatus = (c: Channel, started: boolean) =>
  watchStatus({ total: c.videoCount, watched: c.videoCount - c.unwatchedCount, started });

export const channelTile = (c: Channel, started: boolean) => {
  const a = art(c, "sq.round");
  const dot = watchDot(channelStatus(c, started));
  if (dot) a.append(dot);
  return h(
    "a.poster",
    { href: `#/channel/${c.id}`, "data-id": c.id },
    a,
    h("b", c.title),
    h("span.sub", plural(c.videoCount, "video")),
  );
};

const VIEWS = {
  videos: "Videos",
  channels: "Channels",
  playlists: "Playlists",
  stations: "Stations",
};
type View = keyof typeof VIEWS;

/** The YouTube section. Its lists filter and sort on the server, but for Favorites; the picks ride in the hash. */
export async function youtube(ctx: Ctx, _a: string[], query: URLSearchParams) {
  const hasLists = await hasPlaylists(ctx, "youtube");
  const asked = query.get("view") as View;
  const view = VIEWS[asked] && (hasLists || asked !== "playlists") ? asked : "videos";
  const videos = view === "videos";
  const views = viewTabs(
    Object.entries(VIEWS).map(([v, label]) =>
      !hasLists && v === "playlists"
        ? false
        : [label, `#/youtube${v === "videos" ? "" : `?view=${v}`}`, v === view],
    ),
  );
  const head = h("div.titlerow", h("h1.hidden", "YouTube"), ...views);
  if (view === "playlists") {
    const { tiles, create } = await playlistTiles(ctx, "youtube");
    return [
      head,
      h("div.filters", h("span.grow"), create),
      section(
        "Playlists",
        tiles.length ? h("div.grid.sq", ...tiles) : h("p.sub", "No playlists yet."),
      ),
    ];
  }
  if (view === "stations") {
    const { grid, create } = await stationTiles(ctx, "youtube");
    return [head, h("div.filters", h("span.grow"), create), section("Stations", grid)];
  }
  const channels = await allChannels(ctx);
  if (!channels.length) return [head, empty(ctx)];
  const body = h("div");
  const pick = selection(ctx, videos ? "video" : "channel", body);
  let fills = 0;
  // Only the first fill restores the rows a redraw was showing.
  let shown = Number(query.get("shown"));
  const fill = async (s: State) => {
    const mine = ++fills;
    const unwatched = s.on.has("unwatched");
    let next: HTMLElement;
    if (!videos) {
      const started = await startedChannels(ctx);
      const list = (s.sort === "title" ? channels : await allChannels(ctx, "latest")).filter(
        (c) => !unwatched || c.unwatchedCount > 0,
      );
      next = list.length
        ? h("div.grid.sq", ...list.map((c) => channelTile(c, started.has(c.id))))
        : h("p.sub", "No channels match.");
    } else {
      const q: VideoQuery = {
        channelId: s.pick,
        unwatched: unwatched || undefined,
        inProgress: s.on.has("inProgress") || undefined,
        sort: s.sort as Sort,
      };
      if (s.on.has("favorites") || q.inProgress) {
        // Few videos are in progress or favorites, so all of them load.
        const [all, starred] = await Promise.all([
          paged((offset) =>
            ok(ctx.api.GET("/youtube/videos", { params: { query: { ...q, limit: 200, offset } } })),
          ),
          s.on.has("favorites") ? favoriteIds(ctx, "video") : undefined,
        ]);
        const list = all.filter((v) => !starred || starred.has(v.id));
        next = h(
          "div",
          list.length
            ? h("div.grid.vids", ...list.map((v) => videoTile(v, true)))
            : h("p.sub", "No videos match."),
        );
      } else {
        next = await videoGrid(ctx, q, true, shown);
      }
    }
    shown = 0;
    if (mine !== fills) return;
    body.replaceChildren(next);
  };
  const { state, line } = controls(
    ctx,
    videos
      ? {
          list: "videos",
          toggles: [
            ["unwatched", "Unwatched"],
            ["inProgress", "In progress"],
            ["favorites", "Favorites"],
          ],
          pick: {
            key: "channel",
            label: "Channel",
            any: "Any channel",
            options: channels.map((c) => [c.id, c.title]),
          },
          sorts: [
            ...Object.entries(SORTS).map(([l, v]) => [v, l] as [string, string]),
            ["played", "Recently played"],
          ],
        }
      : {
          list: "channels",
          toggles: [["unwatched", "Unwatched"]],
          sorts: [
            ["title", "Title"],
            ["latest", "Latest video"],
          ],
        },
    query,
    fill,
  );
  await fill(state);
  return [head, line, body, pick.bar, pick.toggle];
}

export async function channel(ctx: Ctx, [id]: string[], query: URLSearchParams) {
  const channelId = id;
  const c = await ok(
    ctx.api.GET("/youtube/channels/{channelId}", { params: { path: { channelId } } }),
  );
  const [started, newest] = await Promise.all([
    ok(
      ctx.api.GET("/youtube/videos", {
        params: { query: { channelId, inProgress: true, limit: 1 } },
      }),
    ).then((p) => p.items.length > 0),
    ok(
      ctx.api.GET("/youtube/videos", {
        params: { query: { channelId, sort: "newest", limit: 1 } },
      }),
    ).then((p) => p.items[0]),
  ]);
  const play = newest
    ? h("a.btn.p", { href: `#/play/${newest.id}` }, icon("play", 16), "Play")
    : null;
  const tg = play && newest ? await watchTogether(ctx, { id: newest.id }, play) : undefined;
  const adult = ctx.profile.kind === "adult";
  const allowed = await allowedRows(ctx, channelId);
  const holder = h("div");
  const show = async (sort: Sort, shown?: number) =>
    holder.replaceChildren(await videoGrid(ctx, { channelId, sort }, false, shown));
  const sort = sortIn(query);
  await show(sort, Number(query.get("shown")));
  return [
    back("YouTube", "#/youtube"),
    h(
      "div.detail",
      art(c, "avatar160"),
      h(
        "div.info",
        h("h1.big", c.title),
        h(
          "div.meta",
          h("span", plural(c.videoCount, "video")),
          h("span", `${c.unwatchedCount} unwatched`),
          c.lastVideoOn ? h("span", `Last video ${since(c.lastVideoOn)}`) : null,
        ),
        tg?.note,
        actionRow({
          play,
          shuffle: shuffleOf(ctx, async () =>
            (
              await paged((offset) =>
                ok(
                  ctx.api.GET("/youtube/videos", {
                    params: { query: { channelId, limit: 200, offset } },
                  }),
                ),
              )
            )
              .filter((v) => !v.unavailable)
              .map((v) => ({ id: v.id, title: `${c.title} · ${v.title}` })),
          ),
          watch: watchToggle(channelStatus(c, started), async (watched) => {
            await ok(
              ctx.api.PUT("/profiles/{profileId}/youtube/channels/{channelId}/watch-state", {
                params: { path: { profileId: ctx.profile.id, channelId } },
                body: { watched },
              }),
            );
          }),
          fav: star(ctx, "channel", channelId),
          more: more(
            "channel",
            { adult, started: false },
            {
              together: () => tg && together(tg),
              addPlaylist: () => addToPlaylist(ctx, channelId, "youtube"),
              addStation: () => addToStation(ctx, channelId, "youtube"),
              for: () =>
                forRows(c.shownAudience, async (audience) => {
                  await ok(
                    ctx.api.PUT("/items/{itemId}/audience", {
                      params: { path: { itemId: channelId } },
                      body: { audience },
                    }),
                  );
                  refresh();
                }),
            },
            allowed,
          ),
        }),
        c.overview ? h("p.synopsis", c.overview) : null,
      ),
    ),
    h(
      "section",
      { "aria-label": "Videos" },
      h(
        "div.rowhead",
        h("h2", "Videos"),
        h("span.grow"),
        sel("Sort", Object.keys(SORTS), sortName(sort), (v) => {
          // The pick rides in the hash without a history entry, so a redraw keeps it.
          const path = location.hash.split("?")[0];
          history.replaceState(null, "", SORTS[v] === "newest" ? path : `${path}?sort=${SORTS[v]}`);
          void show(SORTS[v]);
        }),
      ),
      holder,
    ),
  ];
}
