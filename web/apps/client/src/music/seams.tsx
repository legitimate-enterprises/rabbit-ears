// Where Music reaches what other features own. Each is a component Music draws and the
// feature behind it fills in.
//
// shortcut: Add to playlist, Add to station, and New playlist belong to the playlists batch's
// components/add-to-playlist.tsx; these render nothing until it replaces their bodies.
import type { ReactNode } from "react";

export interface AddProps {
  /** The song, album or artist to add. */
  what: string;
  kind: "music";
  /** Drawn as a More menu row, not as a button of its own. */
  row?: boolean;
}
export interface AddAllProps {
  ids: string[];
  kind: "music";
  className?: string;
  disabled?: boolean;
}

export const AddToPlaylist: (props: AddProps) => ReactNode = () => null;
export const AddToStation: (props: AddProps) => ReactNode = () => null;
export const AddAllToPlaylist: (props: AddAllProps) => ReactNode = () => null;
export const AddAllToStation: (props: AddAllProps) => ReactNode = () => null;
/** The New playlist button of the Playlists view; an adult only. */
export const NewPlaylist: (props: { kind: "music" }) => ReactNode = () => null;
