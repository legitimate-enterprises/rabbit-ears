// What the station and YouTube pages need from parts of the client that other pages own: the
// video player, the music engine, Watch together, shuffle runs, and a playlist's contents, rules
// and list. Each is a prop of the page that uses it, defaulting to what is here; wiring one in
// is filling its field of `seams`. A field left out draws nothing, or says what is missing.
import type { ComponentType, ReactNode } from "react";
import type { Api, Schemas } from "@rabbit-ears/core";
import type { OnAir, Station } from "@rabbit-ears/core/stations";

/** A live session the player holds: what the station is doing, and a way to end it. */
export interface LiveSession {
  onAir?: OnAir;
  end(): Promise<unknown>;
}

export interface StationSeams {
  /** Starts a session on a video station's live stream, rejecting with the server's refusal. */
  startLive?: (api: Api, stationId: string) => Promise<LiveSession>;
  /** The player, drawn over a live session of station; it ends the session when it unmounts. */
  LivePlayer?: ComponentType<{ station: Station; session: LiveSession }>;
  /** Tunes the music engine to a music station; the page then moves to Now playing. */
  tuneMusic?: (station: Station) => void;
  /**
   * The station's playlist, listed as a playlist's contents are; editable lets its owner add,
   * remove and reorder entries, and onChange runs after each such edit.
   */
  Contents?: ComponentType<{ playlistId: string; editable: boolean; onChange: () => void }>;
  /**
   * The rules editor of a playlist, open until close: save gets the draft's rules once they pass
   * the client's checks, and the editor stays open until it resolves, showing the field errors
   * of an ApiError it throws.
   */
  RulesDialog?: ComponentType<{
    heading: string;
    kind: Schemas["PlaylistKind"];
    rules?: Schemas["SmartRules"];
    save: (draft: { rules: Schemas["SmartRules"] }) => Promise<unknown>;
    close: () => void;
  }>;
  /** A kind's Playlists view: its tiles and, for an adult, the way to make one. */
  PlaylistsView?: ComponentType<{ kind: Schemas["PlaylistKind"] }>;
  /** Add to playlist for one title, as a button or a row of a More menu; nothing for a kid. */
  AddToPlaylist?: ComponentType<{
    kind: Schemas["PlaylistKind"];
    what: string;
    as?: "button" | "menuitem";
  }>;
  /** Starts a shuffled run over picks in the player, which `go` moves to. */
  shuffle?: (picks: { id: string; title: string }[], go: (to: string) => void) => void;
  /**
   * A hook for the Watch together parts of a page that plays itemId (none before it is known): the
   * note under its title and the row of its More menu.
   */
  useTogether?: (itemId: string | undefined) => { note?: ReactNode; row?: ReactNode };
}

/** The one place the parts below are wired in. */
export const seams: StationSeams = {};
