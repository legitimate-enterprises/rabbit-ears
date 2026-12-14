// The tiles the browsing pages share beyond title posters: the grid's views (collections,
// playlists, stations), Home's wide tiles, and what Search lists (videos, channels, albums,
// artists, people).
import type { ComponentProps, ReactNode } from "react";
import { Link } from "react-router";
import type { Schemas } from "@rabbit-ears/core";
import { artOf } from "@rabbit-ears/core/artwork";
import { plural, videoSub } from "@rabbit-ears/core/format";
import { caption, onNowFraction, onNowName, stationKey } from "@rabbit-ears/core/stations";
import { resumeFraction } from "@rabbit-ears/core/data";
import { watchStatus } from "@rabbit-ears/core/watched";
import { Art, Icon, Logo } from "@rabbit-ears/web-ui";
import { WatchDot, WatchedBar } from "./tile";

type Link = Omit<ComponentProps<typeof Link>, "to" | "className">;

/** A page's views as a row of links, each its own route; none for a single view. */
export function ViewTabs({
  views,
}: {
  views: ([label: string, to: string, current: boolean] | false)[];
}) {
  const tabs = views.filter((v) => v !== false);
  if (tabs.length < 2) return null;
  return (
    <nav className="vt" aria-label="View">
      {tabs.map(([label, to, current]) => (
        <Link key={label} to={to} aria-current={current ? "page" : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  );
}

const BADGES = { Shared: "users", Smart: "sparkle" } as const;
const BADGE_NAMES = { Shared: "Shared", Smart: "Smart Playlist" } as const;

/**
 * The marks over a tile's artwork, stacking leftward from its bottom-right corner in order:
 * Shared, then Smart. None when there are none.
 */
export function StatusMarks({ shared, smart }: { shared?: boolean; smart?: boolean }) {
  const labels = [...(shared ? (["Shared"] as const) : []), ...(smart ? (["Smart"] as const) : [])];
  if (!labels.length) return null;
  return (
    <div className="marks">
      {labels.map((l) => (
        <span key={l} role="img" aria-label={BADGE_NAMES[l]} title={BADGE_NAMES[l]}>
          <Icon name={BADGES[l]} size={14} />
        </span>
      ))}
    </div>
  );
}

function Poster({
  to,
  link,
  name,
  lines,
  children,
}: {
  to: string;
  link?: Link;
  name: string;
  lines: string[];
  children: ReactNode;
}) {
  return (
    <Link className="poster" to={to} {...link}>
      {children}
      <b>{name}</b>
      {lines.map((l) => (
        <span key={l} className="sub">
          {l}
        </span>
      ))}
    </Link>
  );
}

export function CollectionTile({ c }: { c: Schemas["Collection"] }) {
  const status = watchStatus({
    total: c.movieCount,
    watched: c.movieCount - c.unwatchedCount,
    started: c.inProgress,
  });
  return (
    <Poster to={`/collection/${c.id}`} name={c.name} lines={[plural(c.movieCount, "movie")]}>
      <Art id={c.id} src={artOf(c.posterUrl)} kind="collection" cls="p">
        <WatchDot status={status} />
      </Art>
    </Poster>
  );
}

const NOUN: Record<Schemas["PlaylistKind"], string> = {
  movies: "movie",
  tv: "episode",
  music: "song",
  youtube: "video",
};

export function PlaylistTile({ p }: { p: Schemas["Playlist"] }) {
  const marked = !!p.shared || !!p.smart;
  return (
    <Poster
      to={`/playlist/${p.id}`}
      name={p.name}
      lines={[
        plural(p.itemCount, NOUN[p.kind]),
        ...(p.ownerName ? [`Shared by ${p.ownerName}`] : []),
      ]}
    >
      {/* A marked playlist's artwork carries its badges, so only then is it exposed. */}
      <Art
        id={p.id}
        src={artOf(p.imageUrl ?? p.posterUrl)}
        kind="playlist"
        cls="sq"
        exposed={marked}
      >
        <StatusMarks shared={p.shared} smart={p.smart} />
      </Art>
    </Poster>
  );
}

/** A play arrow in a translucent circle, centered over a tile's art; the tile plays when activated. */
export const PlayMark = () => (
  <span className="playmark">
    <Icon name="play" size={20} />
  </span>
);

/**
 * 16:9, square for music, captioned with what is on; on Home, named with its kind, barred, and
 * playing when activated.
 */
export function StationTile({ s, home = false }: { s: Schemas["Station"]; home?: boolean }) {
  const done = home ? onNowFraction(s.onAir) : undefined;
  const music = s.kind === "music";
  const key = stationKey(s);
  const cls = music ? "sq" : "st";
  const marks = <StatusMarks smart={s.smart} />;
  const over = (
    <>
      {marks}
      {home ? <PlayMark /> : null}
      {done === undefined ? null : <ProgramBar fraction={done} />}
    </>
  );
  return (
    <Link
      className={music ? "poster" : "wide"}
      to={home ? `/tune/${s.id}` : `/station/${s.id}`}
      aria-label={home ? `${music ? "Listen to" : "Watch"} ${onNowName(s)}` : undefined}
    >
      {key ? (
        <Art id={s.id} src={key} kind="station" cls={cls}>
          {over}
        </Art>
      ) : (
        <div className={`art ${cls} ident`} aria-hidden="true">
          <Logo size={28} />
          <span>{s.name}</span>
          {over}
        </div>
      )}
      <b>{home ? onNowName(s) : s.name}</b>
      {caption(s).map((l) => (
        <span key={l} className="sub">
          {l}
        </span>
      ))}
    </Link>
  );
}

/** How far through the program on a station is; a program's progress is no resume, so it names nothing. */
const ProgramBar = ({ fraction }: { fraction: number }) => (
  <div className="bar">
    <div style={{ width: `${fraction * 100}%` }} />
  </div>
);

/** A video's thumbnail with the unwatched dot and the progress of one in progress. */
export function VideoTile({
  v,
  withChannel,
}: {
  v: Schemas["YouTubeVideo"];
  withChannel: boolean;
}) {
  const f = resumeFraction(v, v.durationMs);
  return (
    <Link className="poster vid" to={`/video/${v.id}`} data-id={v.id}>
      <Art id={v.id} src={artOf(v.posterUrl)} kind="video" cls="v" exposed={f !== undefined}>
        <WatchDot status={watchStatus(v)} />
        {f === undefined ? null : <WatchedBar fraction={f} />}
      </Art>
      <b>{v.title}</b>
      <span className="sub">{videoSub(v, withChannel)}</span>
    </Link>
  );
}

export function ChannelTile({ c, started }: { c: Schemas["YouTubeChannel"]; started: boolean }) {
  const status = watchStatus({
    total: c.videoCount,
    watched: c.videoCount - c.unwatchedCount,
    started,
  });
  return (
    <Poster
      to={`/channel/${c.id}`}
      link={{ "data-id": c.id } as Link}
      name={c.title}
      lines={[plural(c.videoCount, "video")]}
    >
      <Art id={c.id} src={artOf(c.posterUrl)} kind="channel" cls="sq round">
        <WatchDot status={status} />
      </Art>
    </Poster>
  );
}

export function AlbumTile({ a, caption: line }: { a: Schemas["MusicAlbum"]; caption: string }) {
  return (
    <Poster to={`/album/${a.id}`} link={{ "data-id": a.id } as Link} name={a.title} lines={[line]}>
      <Art id={a.id} src={artOf(a.posterUrl)} kind="album" cls="sq" />
    </Poster>
  );
}

export function ArtistTile({ a }: { a: Schemas["MusicArtist"] }) {
  return (
    <Poster
      to={`/artist/${a.id}`}
      link={{ "data-id": a.id } as Link}
      name={a.name}
      lines={[plural(a.albumCount, "album")]}
    >
      <Art id={a.id} src={artOf(a.posterUrl)} kind="artist" cls="sq round" />
    </Poster>
  );
}

/** A colored circle, painted with the headshot when the provider has one, name and role below. */
export function PersonTile({ p, role }: { p: Schemas["Person"]; role?: string }) {
  return (
    <Link className="person" to={`/person/${p.id}`}>
      <Art id={p.id} src={p.headshotUrl} kind="person" cls="face" />
      <b>{p.name}</b>
      {role ? <span className="sub">{role}</span> : null}
    </Link>
  );
}
