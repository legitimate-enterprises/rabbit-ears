// The tiles Music draws: albums, artists, playlists and music stations, square on the grid.
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { Schemas } from "@rabbit-ears/core";
import { artOf } from "@rabbit-ears/core/artwork";
import { plural } from "@rabbit-ears/core/format";
import { caption, stationKey } from "@rabbit-ears/core/stations";
import { Art, Icon, Logo } from "@rabbit-ears/web-ui";

type Album = Schemas["MusicAlbum"];
type Artist = Schemas["MusicArtist"];
type Playlist = Schemas["Playlist"];
type Station = Schemas["Station"];

/** The cover of an album, in the size class cls. */
export const AlbumArt = ({
  id,
  src,
  cls,
}: {
  id: string;
  src: string | undefined;
  cls: string;
}) => <Art id={id} src={artOf(src)} kind="album" cls={cls} />;

export const AlbumTile = ({ album: a, caption }: { album: Album; caption: string }) => (
  <Link className="poster" to={`/album/${a.id}`} data-id={a.id}>
    <AlbumArt id={a.id} src={a.posterUrl} cls="sq" />
    <b>{a.title}</b>
    <span className="sub">{caption}</span>
  </Link>
);

export const ArtistTile = ({ artist: a }: { artist: Artist }) => (
  <Link className="poster" to={`/artist/${a.id}`} data-id={a.id}>
    <Art id={a.id} src={artOf(a.posterUrl)} kind="artist" cls="sq round" />
    <b>{a.name}</b>
    <span className="sub">{plural(a.albumCount, "album")}</span>
  </Link>
);

const BADGES = { Shared: "users", Smart: "sparkle" } as const;
const BADGE_NAMES = { Shared: "Shared", Smart: "Smart Playlist" } as const;

/** The marks over a tile's artwork: Shared, then Smart. */
export function Marks({ shared, smart }: { shared?: boolean; smart?: boolean }) {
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

export function PlaylistTile({ playlist: p }: { playlist: Playlist }) {
  // The marks are exposed, so the art that holds them is not what hides them.
  return (
    <Link className="poster" to={`/playlist/${p.id}`}>
      <div style={{ position: "relative" }}>
        <Art id={p.id} src={artOf(p.imageUrl ?? p.posterUrl)} kind="playlist" cls="sq" />
        <Marks shared={p.shared} smart={p.smart} />
      </div>
      <b>{p.name}</b>
      <span className="sub">{plural(p.itemCount, "song")}</span>
      {p.ownerName ? <span className="sub">Shared by {p.ownerName}</span> : null}
    </Link>
  );
}

/** A music station: its image, else the art of what is on, else its name on the logo. */
export function StationTile({ station: s }: { station: Station }): ReactNode {
  const key = stationKey(s);
  return (
    <Link className="poster" to={`/station/${s.id}`}>
      {key ? (
        <Art id={s.id} src={key} kind="station" cls="sq" />
      ) : (
        <div className="art sq ident" aria-hidden="true">
          <Logo size={28} />
          <span>{s.name}</span>
        </div>
      )}
      <b>{s.name}</b>
      {caption(s).map((l) => (
        <span key={l} className="sub">
          {l}
        </span>
      ))}
    </Link>
  );
}
