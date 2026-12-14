// What a page needs of the music player: start songs. The shell's music bar provides it; a
// page reads it with useMusicPlayer and starts nothing while there is none.
import { createContext, useContext } from "react";
import type { Song } from "@rabbit-ears/core/queue";

export interface MusicPlayer {
  /**
   * Plays songs from index i as a queue named `from`, which `href` returns to; shuffle draws the
   * queue in random order from i. playlistId stamps the playlist as played.
   */
  play(
    songs: Song[],
    i: number,
    from: string,
    href: string,
    opts?: { shuffle?: boolean; playlistId?: string },
  ): void;
}

export const MusicPlayerContext = createContext<MusicPlayer | undefined>(undefined);

export const useMusicPlayer = () => useContext(MusicPlayerContext);
