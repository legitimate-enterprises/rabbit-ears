import { useSession } from "../session";
import { musicFor } from "./engine";
import type { Song } from "@rabbit-ears/core/queue";

/** Starts songs from index i on the profile's engine; from names where they came from, and href leads back. */
export function usePlay() {
  const { api, profile } = useSession();
  return (songs: Song[], i: number, from: string, href: string, shuffle = false) =>
    void musicFor(api, profile.id).play(songs, i, from, href, { shuffle });
}
