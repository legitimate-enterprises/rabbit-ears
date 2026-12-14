import type { ReactNode } from "react";
import type { Song } from "@rabbit-ears/core/queue";
import { ActionRow } from "../components/action-row";
import { Btn, IconBtn } from "./parts";
import { usePlay } from "./play";

/** Play, an icon-only Shuffle, then the Favorite star and More of an album or artist page. */
export function PlayRow({
  songs,
  from,
  href,
  children,
}: {
  songs: () => Promise<Song[]>;
  from: string;
  href: string;
  children: ReactNode;
}) {
  const play = usePlay();
  return (
    <ActionRow
      play={
        <Btn
          label="Play"
          icon="play"
          cls="p"
          onClick={async () => play(await songs(), 0, from, href)}
        />
      }
      shuffle={
        <IconBtn
          label="Shuffle"
          icon="shuffle"
          onClick={async () => {
            const all = await songs();
            play(all, Math.floor(Math.random() * all.length), from, href, { shuffle: true });
          }}
        />
      }
      more={children}
    />
  );
}
