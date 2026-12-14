// The More menu of a song, album or artist: Go to the artist and the album, then Add to
// playlist and Add to station for an adult. No menu when no row remains.
import { MenuItem } from "@rabbit-ears/web-ui";
import { AddToPlaylist, AddToStation } from "../components/add-to-playlist";
import { MoreMenu } from "../components/more-menu";

/** Goes to the pages named, except the one the menu is on; what is the id the Add rows add. */
export function MusicMore({
  what,
  goArtist,
  goAlbum,
}: {
  what: string;
  goArtist?: string;
  goAlbum?: string;
}) {
  return (
    <MoreMenu
      kind="song"
      started={false}
      rows={{
        goArtist: goArtist && <MenuItem to={`/artist/${goArtist}`}>Go to artist</MenuItem>,
        goAlbum: goAlbum && <MenuItem to={`/album/${goAlbum}`}>Go to album</MenuItem>,
        addPlaylist: <AddToPlaylist what={what} kind="music" as="menu" />,
        addStation: <AddToStation what={what} kind="music" as="menu" />,
      }}
    />
  );
}
