import { h } from "../../shared/dom";
import { ok } from "../../shared/api";
import type { Schemas } from "../../api/client";
import { tint } from "../../api/uid";
import {
  color,
  epCode,
  epTitle,
  inProgress,
  resumeFraction,
  title,
  today,
  type Ctx,
  type Item,
  type WatchState,
} from "../data";
import { episodeSubOut, join, left, movieSub, runtime, showSub } from "../format";
import { art, empty, playmark, section, watched } from "../ui";
import { resumeHref } from "../editions";
import { showStatus, watchDot, watchStatus, type WatchStatus } from "../watched";
import { artKey, artOf, placeholderKind, type PlaceholderKind } from "../artwork";
import { placeIn, startHref, type Container, type Progress } from "../progress";
import { videoTile } from "./youtube";
import { onNowTile } from "./stations";

type Entry = Schemas["HomeEntry"];

const href = (i: Item) => `#/${i.kind}/${i.id}`;
/** With nothing in progress, whether the hero features the newest movie instead of leaving Home without one. */
const FEATURE_NEWEST = false;

/** A movie, episode or video as the hero and Also in progress draw it. */
type Card = {
  head: string;
  line: string;
  play: string;
  detail: string;
  hero?: string;
  id: string;
  thumb?: string;
  ph: PlaceholderKind;
  done?: number;
  status: WatchStatus;
  /** Where the container it plays in has got to, as "4 of 27 in <name>". */
  span?: string;
};

type In = { c: Container; name: string; p: Progress };

/** The playlist or collection an entry is the current row of, with its progress. */
const containerOf = (e: Entry): In | undefined =>
  e.playlist && e.playlistProgress
    ? { c: { kind: "playlist", id: e.playlist.id }, name: e.playlist.name, p: e.playlistProgress }
    : e.collection && e.collectionProgress
      ? {
          c: { kind: "collection", id: e.collection.id },
          name: e.collection.name,
          p: e.collectionProgress,
        }
      : undefined;

/** Plays itemId as the container's current row; a collection's movie resumes in its saved edition, a playlist's row leaves it to the player. */
const playIn = ({ c, p }: In, itemId: string, w?: WatchState) =>
  startHref(
    c,
    itemId,
    p.index,
    c.kind === "collection" && inProgress(w) ? w!.editionId : undefined,
  );

/** The rows watching changes. */
const WATCHING: Schemas["HomeRowKind"][] = ["continue_watching", "next_up", "on_now"];
/** Home as last read, for a profile on a day. */
let last: { key: string; rows: Schemas["HomeRow"][] } | undefined;

/**
 * Home's rows. watching reads only those watching changes into Home as last read; a row that
 * was not there has no known place, so then all of Home is read.
 */
async function rowsOf(ctx: Ctx, watching: boolean) {
  const key = `${ctx.profile.id} ${today()}`;
  const read = (only?: Schemas["HomeRowKind"][]) =>
    ok(
      ctx.api.GET("/profiles/{profileId}/home", {
        params: { path: { profileId: ctx.profile.id }, query: { date: today(), rows: only } },
      }),
    ).then((x) => x.rows);
  const was = last?.key === key ? last.rows : undefined;
  let rows: Schemas["HomeRow"][] | undefined;
  if (watching && was) {
    const fresh = await read(WATCHING);
    if (fresh.every((f) => was.some((r) => r.kind === f.kind)))
      rows = was.flatMap((r) =>
        WATCHING.includes(r.kind) ? fresh.filter((f) => f.kind === r.kind) : [r],
      );
  }
  rows ??= await read();
  last = { key, rows };
  return rows;
}

/** Home as the server assembles it, one row after another in its order. */
export async function home(ctx: Ctx, watching = false): Promise<HTMLElement[]> {
  const rows = await rowsOf(ctx, watching);
  const entries = (kind: Schemas["HomeRowKind"]) =>
    rows.find((r) => r.kind === kind)?.entries ?? [];

  const itemCard = ({ item: i, show, watchState: w }: Entry & { item: Item }): Card => {
    const l = left(i.metadata?.runtimeMinutes, w?.positionMs ?? 0);
    return {
      head: title(show ?? i),
      line: i.kind === "episode" ? join(epCode(i), epTitle(i), l) : l,
      play: resumeHref(i.id, w),
      detail: href(i),
      hero: artKey(show ?? i, true),
      id: i.id,
      thumb: artKey(i, true),
      ph: placeholderKind(i.kind),
      done: resumeFraction(w, (i.metadata?.runtimeMinutes ?? 0) * 60000),
      status: watchStatus(w),
    };
  };
  const videoCard = (v: Schemas["YouTubeVideo"]): Card => ({
    head: v.title,
    line: join(v.channelTitle, left(v.durationMs && v.durationMs / 60000, v.positionMs)),
    play: `#/play/${v.id}`,
    detail: `#/video/${v.id}`,
    hero: artOf(v.posterUrl),
    id: v.id,
    thumb: artOf(v.posterUrl),
    ph: "video",
    done: resumeFraction(v, v.durationMs),
    status: watchStatus(v),
  });

  const progress = entries("continue_watching").map((e) => {
    const card = e.video ? videoCard(e.video) : itemCard(e as Entry & { item: Item });
    const k = containerOf(e);
    return k
      ? { ...card, play: playIn(k, card.id, e.watchState), span: placeIn(k.p, k.name) }
      : card;
  });

  const sections: HTMLElement[] = [];
  const latest = entries("recently_added").find((e) => e.item?.kind === "movie");
  const resuming = progress.length > 0;
  const featured =
    progress[0] ??
    (FEATURE_NEWEST &&
      latest && {
        ...itemCard(latest as Entry & { item: Item }),
        line: runtime(latest.item!.metadata?.runtimeMinutes),
      });
  if (featured) {
    sections.push(
      section(
        "Pick up where you left off",
        h(
          "div.hero",
          h(
            "div.tile.hero-tile",
            {
              style: "background:linear-gradient(160deg,#2E6B8A,#17304A 60%,#0E1C2C)",
              "data-art": featured.hero,
            },
            h(
              "div.copy",
              h("span.kicker", resuming ? "Continue watching" : "Featured"),
              h("h1.big", featured.head),
              h("p.line", featured.line),
              featured.span ? h("p.line", featured.span) : null,
              h(
                "div.actions",
                h("a.btn.p", { href: featured.play }, resuming ? "Resume" : "Play"),
                h("a.btn.g", { href: featured.detail }, "Details"),
              ),
            ),
            watched(featured.done),
          ),
          progress.length > 1
            ? h(
                "div.also",
                h("span.label", "Also in progress"),
                ...progress.slice(1, 4).map((c) =>
                  h(
                    "a.row-link",
                    { href: c.play },
                    h(
                      "div.art.thumb",
                      {
                        "aria-hidden": "true",
                        style: `background:${color(c.id)}`,
                        "data-art": c.thumb,
                        "data-ph": c.ph,
                      },
                      watchDot(c.status),
                    ),
                    h("span", h("b", c.head), h("span.sub", c.line), watched(c.done)),
                  ),
                ),
              )
            : null,
        ),
      ),
    );
  }

  const poster = ({ item: i, showProgress, watchState }: Entry) =>
    h(
      "a.poster",
      { href: href(i!) },
      h(
        "div.art.p",
        {
          style: `background:var(--c${tint(i!.id, 10)})`,
          "data-art": artKey(i!),
          "data-ph": placeholderKind(i!.kind),
        },
        watchDot(i!.kind === "show" ? showStatus(showProgress) : watchStatus(watchState)),
      ),
      h("b", title(i!)),
      h("span.sub", i!.kind === "movie" ? movieSub(i!) : showSub(i!, showProgress?.seasons)),
    );
  const containerTile = ({ item: i, video: v, watchState: w }: Entry, k: In) => {
    const name = v ? v.title : title(i!);
    const span = placeIn(k.p, k.name);
    const dot = watchDot(watchStatus(v ?? w));
    return h(
      "a.wide",
      { href: playIn(k, (v ?? i)!.id, w), "aria-label": `Play ${name}, ${span}` },
      withPlaymark(
        v
          ? h(
              "div.art.w",
              {
                "aria-hidden": "true",
                style: `background:${color(v.id)}`,
                "data-art": artOf(v.posterUrl),
                "data-ph": "video",
              },
              dot,
            )
          : art(i!, "w", dot),
      ),
      h("b", name),
      h("span.sub", span),
    );
  };
  const nextUp = (entry: Entry) => {
    const k = containerOf(entry);
    return k ? containerTile(entry, k) : showTile(entry);
  };
  const showTile = ({ item: e, show, watchState }: Entry) =>
    h(
      "a.wide",
      {
        href: resumeHref(e!.id, watchState),
        "aria-label": `Play ${title(show ?? e!)}, ${epCode(e!)} ${epTitle(e!)}`.trim(),
      },
      withPlaymark(art(e!, "w", watchDot(watchStatus(watchState)))),
      h("b", title(e!)),
      h("span.sub", episodeSubOut(e!, show ? title(show) : e!.showTitle)),
    );

  for (const r of rows) {
    if (r.kind === "next_up") sections.push(row("Next up", r.entries.map(nextUp)));
    if (r.kind === "on_now")
      sections.push(
        row(
          "On now",
          r.entries.map((e) => onNowTile(e.station!)),
        ),
      );
    if (r.kind === "occasion" && r.occasion)
      sections.push(
        row(
          r.occasion.headline ?? r.occasion.name,
          r.entries.map(poster),
          `#/occasion/${r.occasion.id}`,
        ),
      );
    if (r.kind === "recently_added") sections.push(row("Recently added", r.entries.map(poster)));
    if (r.kind === "new_videos")
      sections.push(
        row(
          "New from your channels",
          r.entries.map((e) => videoTile(e.video!, true)),
        ),
      );
  }
  return sections.length ? sections : [empty(ctx)];
}

const withPlaymark = (a: HTMLElement) => (a.append(playmark()), a);

function row(name: string, tiles: HTMLElement[], seeAll?: string) {
  return section(
    name,
    h("div.rowhead", h("h2", name), seeAll ? h("a.sub", { href: seeAll }, "See all") : null),
    h("div.strip", ...tiles),
  );
}
