// The custom image the owner of a playlist or a station sets: a file from the device, one of
// its titles' artwork, or a link the server fetches once. The server checks and keeps it.
import type { Schemas } from "./api";
import { title } from "./data";

type Entry = Schemas["PlaylistEntry"];
type ArtKind = Schemas["ArtworkKind"];

export type Target =
  { playlist: { profileId: string; playlistId: string } } | { station: { stationId: string } };

/** One choice of "Pick a title's artwork", url the image it shows. */
export type ArtChoice = { itemId: string; kind: ArtKind; label: string; url?: string };

/**
 * The artwork the entries offer, each title once: a poster, and a backdrop for what has one
 * (movies and TV; music has only covers). Collections offer none.
 */
export function artChoices(entries: Entry[]): ArtChoice[] {
  const seen = new Set<string>();
  return entries.flatMap((e) => {
    if (e.itemId === undefined || seen.has(e.itemId)) return [];
    seen.add(e.itemId);
    const name = e.item
      ? title(e.item)
      : (e.song?.title ??
        e.album?.title ??
        e.artist?.name ??
        e.video?.title ??
        e.channel?.title ??
        "Untitled");
    const kinds: ArtKind[] = e.item ? ["poster", "backdrop"] : ["poster"];
    return kinds.map((kind) => ({
      itemId: e.itemId!,
      kind,
      label: `${name}, ${kind}`,
      url: e.item
        ? kind === "poster"
          ? e.item.posterUrl
          : e.item.backdropUrl
        : (e.song ?? e.album ?? e.artist ?? e.video ?? e.channel)?.posterUrl,
    }));
  });
}
