// Home as the server assembles it, one row after another in its order.
import { useRef } from "react";
import { Link } from "react-router";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { CONTINUE_WATCHING, NEXT_UP } from "@rabbit-ears/core/copy";
import { ok, type Schemas } from "@rabbit-ears/core";
import { artKey, artOf, placeholderKind } from "@rabbit-ears/core/artwork";
import {
  epCode,
  epTitle,
  inProgress,
  resumeFraction,
  title,
  today,
  type WatchState,
} from "@rabbit-ears/core/data";
import { resumeHref } from "@rabbit-ears/core/editions";
import { episodeSubOut, join, left, movieSub, showSub } from "@rabbit-ears/core/format";
import { placeIn, startHref, type Container, type Progress } from "@rabbit-ears/core/progress";
import { showStatus, watchStatus, type WatchStatus } from "@rabbit-ears/core/watched";
import { Art } from "@rabbit-ears/web-ui";
import { PlayMark } from "../components/browse-tiles";
import { StationTile } from "../components/station-tile";
import { VideoTile } from "../components/youtube-parts";
import { Section, Tile, WatchDot, WatchedBar } from "../components/tile";
import { PROGRESSED, touches, useLiveEvents } from "../live";
import { useSession } from "../session";

type Entry = Schemas["HomeEntry"];
type Item = Schemas["Item"];
type RowKind = Schemas["HomeRowKind"];
type Row = Schemas["HomeRow"];

/** A movie, episode or video as the hero and Also in progress draw it. */
interface Card {
  head: string;
  line: string;
  play: string;
  detail: string;
  hero?: string;
  id: string;
  thumb?: string;
  ph: ReturnType<typeof placeholderKind>;
  done?: number;
  status: WatchStatus;
  /** Where the container it plays in has got to, as "4 of 27 in <name>". */
  span?: string;
}

interface In {
  c: Container;
  name: string;
  p: Progress;
}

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

const itemCard = ({ item: i, show, watchState: w }: Entry & { item: Item }): Card => {
  const l = left(i.metadata?.runtimeMinutes, w?.positionMs ?? 0);
  return {
    head: title(show ?? i),
    line: i.kind === "episode" ? join(epCode(i), epTitle(i), l) : l,
    play: resumeHref(i.id, w),
    detail: `/${i.kind}/${i.id}`,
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
  play: `/play/${v.id}`,
  detail: `/video/${v.id}`,
  hero: artOf(v.posterUrl),
  id: v.id,
  thumb: artOf(v.posterUrl),
  ph: "video",
  done: resumeFraction(v, v.durationMs),
  status: watchStatus(v),
});

/** The rows watching changes. */
const WATCHING: RowKind[] = ["continue_watching", "next_up", "on_now"];

/** The rows Home draws under the hero, besides Occasions, which it draws when one is active. */
const SHOWN: RowKind[] = ["next_up", "on_now", "recently_added", "new_videos"];

const progressed = (events: { kind: string }[]) =>
  events.length > 0 && events.every((e) => (PROGRESSED as string[]).includes(e.kind));

/** The ids the watching rows show: their titles and videos, and the containers they play in. */
const watchingIds = (rows: Row[]) =>
  new Set(
    rows
      .filter((r) => WATCHING.includes(r.kind))
      .flatMap((r) => r.entries.flatMap((e) => [e.item, e.show, e.video, e.playlist, e.collection]))
      .flatMap((x) => (x ? [x.id] : [])),
  );

/**
 * Home's rows. A batch of events that only watching can cause, and names something the watching
 * rows show, reads just the rows watching changes into Home as last read; a row that was not
 * there has no known place, so then all of Home is read. A full read in flight may have begun
 * before the change, so it is asked again; one that lands while the rows are read began after
 * it, and its rows stand.
 */
function useHome() {
  const { api, profile } = useSession();
  const qc = useQueryClient();
  const key = ["home", profile.id, today()];
  // Only the latest read of the watching rows lands.
  const reads = useRef(0);
  const read = (only?: RowKind[]) =>
    ok(
      api.GET("/profiles/{profileId}/home", {
        params: { path: { profileId: profile.id }, query: { date: today(), rows: only } },
      }),
    ).then((x) => x.rows);
  useLiveEvents((events) => {
    const s = qc.getQueryState<Row[]>(key);
    const was = s?.data;
    if (!was || !progressed(events)) return;
    const ids = watchingIds(was);
    if (!events.some((e) => touches(e, ids))) return;
    const whole = () => qc.invalidateQueries({ queryKey: key });
    if (s?.fetchStatus === "fetching") return void whole();
    const mine = ++reads.current;
    void read(WATCHING).then((fresh) => {
      if (mine !== reads.current || qc.getQueryData(key) !== was) return;
      if (!fresh.every((f) => was.some((r) => r.kind === f.kind))) return void whole();
      qc.setQueryData(
        key,
        was.flatMap((r) =>
          WATCHING.includes(r.kind) ? fresh.filter((f) => f.kind === r.kind) : [r],
        ),
      );
    }, whole);
  });
  // Watching rows are refreshed above for the titles they show.
  return useSuspenseQuery({
    queryKey: key,
    queryFn: () => read(),
    // A title the watching rows do not show may enter them: Home is read for it as an aggregate list.
    meta: {
      live: ["station", "library"],
      watch: (rows: Row[]) => ({ beyond: [...watchingIds(rows)] }),
    },
  }).data;
}

export default function HomePage() {
  const { me } = useSession();
  const rows = useHome();
  const entries = (kind: RowKind) => rows.find((r) => r.kind === kind)?.entries ?? [];
  const progress = entries("continue_watching").map((e) => {
    const card = e.video ? videoCard(e.video) : itemCard(e as Entry & { item: Item });
    const k = containerOf(e);
    return k
      ? { ...card, play: playIn(k, card.id, e.watchState), span: placeIn(k.p, k.name) }
      : card;
  });
  const shown = rows.filter((r) => (r.kind === "occasion" ? r.occasion : SHOWN.includes(r.kind)));
  return progress.length || shown.length ? (
    <>
      {progress.length ? <Hero cards={progress} /> : null}
      {shown.map((r) => (
        <HomeRow key={r.kind + (r.occasion?.id ?? "")} row={r} />
      ))}
    </>
  ) : (
    <p className="sub">
      {me.account.isAdmin
        ? "Nothing here yet. Add a library in the admin console"
        : "Nothing here yet."}
    </p>
  );
}

function Hero({ cards }: { cards: (Card & { span?: string })[] }) {
  const [featured, ...rest] = cards;
  return (
    <Section label="Pick up where you left off">
      <div className="hero">
        <Art
          id={featured.id}
          src={featured.hero}
          cls="tile hero-tile"
          exposed
          style={{
            background: "linear-gradient(160deg,#2E6B8A,#17304A 60%,#0E1C2C)",
            borderRadius: 14,
          }}
        >
          <div className="copy">
            <span className="kicker">{CONTINUE_WATCHING}</span>
            <h1 className="big">{featured.head}</h1>
            <p className="line">{featured.line}</p>
            {featured.span ? <p className="line">{featured.span}</p> : null}
            <div className="actions">
              <Link className="btn p" to={featured.play}>
                Resume
              </Link>
              <Link className="btn g" to={featured.detail}>
                Details
              </Link>
            </div>
          </div>
          {featured.done === undefined ? null : <WatchedBar fraction={featured.done} />}
        </Art>
        {rest.length ? (
          <div className="also">
            <span className="label">Also in progress</span>
            {rest.slice(0, 3).map((c) => (
              <Link key={c.id} className="row-link" to={c.play}>
                <Art id={c.id} src={c.thumb} kind={c.ph} cls="thumb">
                  <WatchDot status={c.status} />
                </Art>
                <span>
                  <b>{c.head}</b>
                  <span className="sub">{c.line}</span>
                  {c.done === undefined ? null : <WatchedBar fraction={c.done} />}
                </span>
              </Link>
            ))}
          </div>
        ) : null}
      </div>
    </Section>
  );
}

function Strip({
  name,
  seeAll,
  children,
}: {
  name: string;
  seeAll?: string;
  children: React.ReactNode;
}) {
  return (
    <Section label={name}>
      <div className="rowhead">
        <h2>{name}</h2>
        {seeAll ? (
          <Link className="sub" to={seeAll}>
            See all
          </Link>
        ) : null}
      </div>
      <div className="strip">{children}</div>
    </Section>
  );
}

const poster = ({ item: i, showProgress, watchState }: Entry) => (
  <Tile
    key={i!.id}
    item={i!}
    caption={i!.kind === "movie" ? movieSub(i!) : showSub(i!, showProgress?.seasons)}
    mark={
      <WatchDot status={i!.kind === "show" ? showStatus(showProgress) : watchStatus(watchState)} />
    }
  />
);

/** A tile that plays inside the container its entry is the current row of. */
function ContainerTile({ entry, k }: { entry: Entry; k: In }) {
  const { item: i, video: v, watchState: w } = entry;
  const name = v ? v.title : title(i!);
  const span = placeIn(k.p, k.name);
  const id = (v ?? i)!.id;
  return (
    <Link className="wide" to={playIn(k, id, w)} aria-label={`Play ${name}, ${span}`}>
      <Art
        id={id}
        src={v ? artOf(v.posterUrl) : artKey(i!, true)}
        kind={v ? "video" : placeholderKind(i!.kind)}
        cls="w"
      >
        <WatchDot status={watchStatus(v ?? w)} />
        <PlayMark />
      </Art>
      <b>{name}</b>
      <span className="sub">{span}</span>
    </Link>
  );
}

function EpisodeTile({ entry }: { entry: Entry }) {
  const { item: e, show, watchState } = entry;
  return (
    <Link
      className="wide"
      to={resumeHref(e!.id, watchState)}
      aria-label={`Play ${title(show ?? e!)}, ${epCode(e!)} ${epTitle(e!)}`.trim()}
    >
      <Art id={e!.id} src={artKey(e!, true)} kind={placeholderKind(e!.kind)} cls="w">
        <WatchDot status={watchStatus(watchState)} />
        <PlayMark />
      </Art>
      <b>{title(e!)}</b>
      <span className="sub">{episodeSubOut(e!, show ? title(show) : e!.showTitle)}</span>
    </Link>
  );
}

function HomeRow({ row: r }: { row: Row }) {
  switch (r.kind) {
    case "next_up":
      return (
        <Strip name={NEXT_UP}>
          {r.entries.map((e, n) => {
            const k = containerOf(e);
            return k ? (
              <ContainerTile key={n} entry={e} k={k} />
            ) : (
              <EpisodeTile key={n} entry={e} />
            );
          })}
        </Strip>
      );
    case "on_now":
      return (
        <Strip name="On now">
          {r.entries.map((e) => (
            <StationTile key={e.station!.id} s={e.station!} home />
          ))}
        </Strip>
      );
    case "occasion":
      return r.occasion ? (
        <Strip name={r.occasion.headline ?? r.occasion.name} seeAll={`/occasion/${r.occasion.id}`}>
          {r.entries.map(poster)}
        </Strip>
      ) : null;
    case "recently_added":
      return <Strip name="Recently added">{r.entries.map(poster)}</Strip>;
    case "new_videos":
      return (
        <Strip name="New from your channels">
          {r.entries.map((e) => (
            <VideoTile key={e.video!.id} v={e.video!} withChannel />
          ))}
        </Strip>
      );
    default:
      return null;
  }
}
