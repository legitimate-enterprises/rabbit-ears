// The More menu of a song, album or artist: Go to the artist and the album, then Add to
// playlist and Add to station for an adult. No menu when no row remains.
import { Icon, Menu, MenuItem } from "@rabbit-ears/web-ui";
import { useSession } from "../session";
import { AddToPlaylist, AddToStation } from "./seams";

/** Goes to the pages named, except the one the menu is on; what is the id the Add rows add. */
export function MoreMenu({
  what,
  goArtist,
  goAlbum,
}: {
  what: string;
  goArtist?: string;
  goAlbum?: string;
}) {
  const adult = useSession().profile.kind === "adult";
  if (!goArtist && !goAlbum && !adult) return null;
  return (
    <Menu
      label="More"
      trigger={(p) => (
        <button {...p} type="button" className="btn s ico" aria-label="More" title="More">
          <Icon name="more" size={16} />
        </button>
      )}
    >
      {goArtist ? <MenuItem to={`/artist/${goArtist}`}>Go to artist</MenuItem> : null}
      {goAlbum ? <MenuItem to={`/album/${goAlbum}`}>Go to album</MenuItem> : null}
      {adult ? <AddToPlaylist what={what} kind="music" row /> : null}
      {adult ? <AddToStation what={what} kind="music" row /> : null}
    </Menu>
  );
}
