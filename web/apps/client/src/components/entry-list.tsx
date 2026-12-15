// A playlist's entries as rows that open, reorder and go. Every write renumbers the playlist on
// the server, so the entries and the play order are read back after it.
//
//   const edits = useEntryEdits(playlistId);          // its .error belongs near the page's controls
//   <EntryList playlistId={id} canEdit edits={edits} on={(e, href, order) => ...} />
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient, useSuspenseQuery, type QueryClient } from "@tanstack/react-query";
import { ok, paged } from "@rabbit-ears/core";
import { clock } from "@rabbit-ears/core/format";
import { describe, type PlayRow, type PlaylistEntry } from "@rabbit-ears/core/playlists";
import type { Song } from "@rabbit-ears/core/queue";
import { Art, Icon, Menu, MenuItem, messageOf } from "@rabbit-ears/web-ui";
import { useSession } from "../session";
import { AddToPlaylist, AddToStation } from "./add-to-playlist";
import { FavoriteStar } from "./favorite-star";
import type { WatchScope } from "../live";

/** What a watch change touches in the playlist: itself, its entries and the rows they play; all of it until read. */
export function playlistWatch(qc: QueryClient, playlistId: string): WatchScope {
  const read = qc.getQueryData<{ entries: PlaylistEntry[]; order: PlayRow[] }>([
    "playlist",
    playlistId,
    "entries",
  ]);
  return read
    ? [
        playlistId,
        ...read.entries.flatMap((e) => [e.itemId, e.collectionId]),
        ...read.order.map((r) => r.itemId),
      ].filter((x): x is string => !!x)
    : "aggregate";
}

/** Every entry of the playlist, and its play order. */
export function usePlaylistEntries(playlistId: string) {
  const { api, profile } = useSession();
  const qc = useQueryClient();
  const path = { profileId: profile.id, playlistId };
  return useSuspenseQuery({
    queryKey: ["playlist", playlistId, "entries"],
    queryFn: async () => {
      const [entries, order] = await Promise.all([
        paged((offset) =>
          ok(
            api.GET("/profiles/{profileId}/playlists/{playlistId}/entries", {
              params: { path, query: { limit: 200, offset } },
            }),
          ),
        ),
        paged((offset) =>
          ok(
            api.GET("/profiles/{profileId}/playlists/{playlistId}/play-order", {
              params: { path, query: { limit: 200, offset } },
            }),
          ),
        ),
      ]);
      return { entries, order };
    },
    // Rules choose a smart playlist's rows from what is watched.
    meta: {
      live: ["playlist"],
      watch: () =>
        qc.getQueryData<{ pl: { smart?: boolean } }>(["playlist", playlistId])?.pl.smart
          ? "aggregate"
          : undefined,
    },
  }).data;
}

export interface EntryEdits {
  /** The last write's failure, for the page to show. */
  error?: string;
  /** The row to give focus once a move has been read back. */
  focus?: { at: number };
  remove(e: PlaylistEntry): Promise<void>;
  move(entries: PlaylistEntry[], from: number, to: number): Promise<void>;
}

/** The writes that change a playlist's entries; onChanged runs after each one is read back. */
export function useEntryEdits(playlistId: string, onChanged?: () => void): EntryEdits {
  const { api, profile } = useSession();
  const qc = useQueryClient();
  const [error, setError] = useState<string>();
  const [focus, setFocus] = useState<{ at: number }>();
  const entryPath = (e: PlaylistEntry) => ({
    params: { path: { profileId: profile.id, playlistId, entryId: e.id } },
  });
  const change = async (write: () => Promise<unknown>, focusAt = -1) => {
    try {
      await write();
      await qc.invalidateQueries({ queryKey: ["playlist", playlistId] });
      setError(undefined);
      if (focusAt >= 0) setFocus({ at: focusAt });
      onChanged?.();
    } catch (x) {
      setError(messageOf(x));
    }
  };
  return {
    error,
    focus,
    remove: (e) =>
      change(() =>
        ok(
          api.DELETE(
            "/profiles/{profileId}/playlists/{playlistId}/entries/{entryId}",
            entryPath(e),
          ),
        ),
      ),
    move: (entries, from, to) => {
      const e = entries[from];
      return change(
        () =>
          ok(
            api.PUT("/profiles/{profileId}/playlists/{playlistId}/entries/{entryId}", {
              ...entryPath(e),
              // Exactly one of the two is set; JSON leaves the other out.
              body: { itemId: e.itemId, collectionId: e.collectionId, position: to },
            }),
          ),
        to,
      );
    },
  };
}

/** What a row shows besides its title: its watch dot, its number, and whether it is where progress is. */
export interface RowMarks {
  dot?: ReactNode;
  n?: string;
  current?: boolean;
}

const time = (ms?: number) => (ms ? clock(ms / 1000) : "");

/** A song row's star, after its length, and its More menu. */
function SongEnd({ song }: { song: Song }) {
  const { profile } = useSession();
  return (
    <>
      <FavoriteStar kind="song" id={song.id} open />
      <Menu
        label="More"
        trigger={(p) => (
          <button className="btn s ico" type="button" aria-label="More" title="More" {...p}>
            <Icon name="more" size={16} />
          </button>
        )}
      >
        <MenuItem to={`/artist/${song.artistId}`}>Go to artist</MenuItem>
        <MenuItem to={`/album/${song.albumId}`}>Go to album</MenuItem>
        {profile.kind === "adult" ? (
          <>
            <AddToPlaylist kind="music" what={song.id} as="menu" />
            <AddToStation kind="music" what={song.id} as="menu" />
          </>
        ) : null}
      </Menu>
    </>
  );
}

export function EntryList({
  playlistId,
  canEdit = true,
  edits,
  on,
  marks,
}: {
  playlistId: string;
  canEdit?: boolean;
  edits: EntryEdits;
  /** Opens a row: where it goes, and the play order it is in. */
  on: (e: PlaylistEntry, href: string, order: PlayRow[]) => void;
  marks?: (e: PlaylistEntry, order: PlayRow[], at: number, all: PlaylistEntry[]) => RowMarks;
}) {
  const { entries, order } = usePlaylistEntries(playlistId);
  const list = useRef<HTMLOListElement>(null);
  const [over, setOver] = useState(-1);
  const from = useRef(-1);
  const at = edits.focus;
  useEffect(() => {
    if (at) list.current?.children[at.at]?.querySelector<HTMLElement>(".tr")?.focus();
  }, [at]);
  return (
    <section aria-label="Entries">
      {entries.length ? (
        <ol className="tracks" ref={list}>
          {entries.map((e, i) => {
            const d = describe(e);
            const m = marks?.(e, order, i, entries);
            return (
              <li
                key={e.id}
                className={`qrow${m?.current ? " cur" : ""}${over === i ? " over" : ""}`}
                data-id={e.itemId}
                aria-current={m?.current ? "true" : undefined}
                draggable={canEdit || undefined}
                onDragStart={(ev) => {
                  from.current = i;
                  // Firefox starts a drag only with data set.
                  ev.dataTransfer.setData("text/plain", "");
                }}
                onDragOver={(ev) => {
                  if (!canEdit) return;
                  ev.preventDefault();
                  setOver(i);
                }}
                onDragLeave={() => setOver((o) => (o === i ? -1 : o))}
                onDrop={(ev) => {
                  if (!canEdit) return;
                  ev.preventDefault();
                  setOver(-1);
                  if (from.current >= 0 && from.current !== i)
                    void edits.move(entries, from.current, i);
                  from.current = -1;
                }}
                onKeyDown={(ev) => {
                  if (!canEdit || !ev.altKey) return;
                  const to = ev.key === "ArrowUp" ? i - 1 : ev.key === "ArrowDown" ? i + 1 : -1;
                  if (to < 0 || to >= entries.length) return;
                  ev.preventDefault();
                  void edits.move(entries, i, to);
                }}
              >
                <button
                  className="tr"
                  type="button"
                  aria-keyshortcuts={canEdit ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
                  onClick={() => on(e, d.href, order)}
                >
                  {m?.n !== undefined ? <span className="n">{m.n}</span> : null}
                  <Art id={d.art.id} src={d.art.url} kind={d.art.kind} cls="sq36">
                    {m?.dot}
                  </Art>
                  <b>
                    {d.title}
                    {d.sub ? <span className="sub">{d.sub}</span> : null}
                  </b>
                  <span className="t">{time(e.durationMs)}</span>
                </button>
                {canEdit ? (
                  <button
                    className="pb"
                    type="button"
                    aria-label={`Remove ${d.title}`}
                    title="Remove"
                    onClick={() => void edits.remove(e)}
                  >
                    <Icon name="x" size={16} />
                  </button>
                ) : null}
                {e.song ? <SongEnd song={e.song} /> : null}
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="sub">Nothing here yet.</p>
      )}
      {canEdit && entries.length > 1 ? <p className="sub">Drag a row to reorder.</p> : ""}
    </section>
  );
}
