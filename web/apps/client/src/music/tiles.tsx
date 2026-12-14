// The tiles Music draws: albums, artists, playlists and music stations, square on the grid.
import { Link } from "react-router";
import type { Schemas } from "@rabbit-ears/core";
import { artOf } from "@rabbit-ears/core/artwork";
import { plural } from "@rabbit-ears/core/format";
import { Art } from "@rabbit-ears/web-ui";

type Album = Schemas["MusicAlbum"];
type Artist = Schemas["MusicArtist"];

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
