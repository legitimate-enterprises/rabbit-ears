// A song-like row of a track list, and the reordering of rows by drag or by Alt and an arrow.
import { useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { clock } from "@rabbit-ears/core/format";
import { Icon } from "@rabbit-ears/web-ui";

export const time = (ms?: number) => (ms ? clock(ms / 1000) : "");

export interface RowProps {
  /** Marks the row for selection, and keys it to the song. */
  id?: string;
  n?: string;
  art?: ReactNode;
  title: string;
  sub?: string;
  ms?: number;
  /** The row the engine is on. */
  playing?: boolean;
  onPlay: () => void;
  onRemove?: () => void;
  /** Controls after the time, beside the play button so a click on them plays nothing. */
  end?: ReactNode;
  /** Drag and key handlers from useReorder. */
  reorder?: ReturnType<ReturnType<typeof useReorder>["props"]>;
  selection?: Record<string, unknown>;
}

/** One song-like row: a button that plays it, an optional remove, and end controls. */
export function SongRow({
  id,
  n,
  art,
  title,
  sub,
  ms,
  playing,
  onPlay,
  onRemove,
  end,
  reorder,
  selection,
}: RowProps) {
  return (
    <li
      className={`qrow${reorder?.over ? " over" : ""}`}
      data-id={id}
      aria-current={playing === undefined ? undefined : playing ? "true" : "false"}
      {...reorder?.li}
      {...selection}
    >
      <button
        type="button"
        className="tr"
        onClick={onPlay}
        aria-keyshortcuts={reorder ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
      >
        {n !== undefined ? <span className="n">{n}</span> : null}
        {art}
        <b>
          {title}
          {sub ? <span className="sub">{sub}</span> : null}
        </b>
        <span className="t">{time(ms)}</span>
      </button>
      {onRemove ? (
        <button
          type="button"
          className="pb"
          aria-label={`Remove ${title}`}
          title="Remove"
          onClick={onRemove}
        >
          <Icon name="x" size={16} />
        </button>
      ) : null}
      {end}
    </li>
  );
}

/** Rows that move by drag, or by Alt+Up and Alt+Down; move gets indexes into the rows. */
export function useReorder(count: number, move: (from: number, to: number) => void) {
  const [from, setFrom] = useState(-1);
  const [over, setOver] = useState(-1);
  const props = (i: number) => ({
    over: over === i,
    li: {
      draggable: true,
      onDragStart: (e: DragEvent) => {
        setFrom(i);
        // Firefox starts a drag only with data set.
        e.dataTransfer?.setData("text/plain", "");
      },
      onDragOver: (e: DragEvent) => (e.preventDefault(), setOver(i)),
      onDragLeave: () => setOver((o) => (o === i ? -1 : o)),
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        setOver(-1);
        if (from >= 0 && from !== i) move(from, i);
        setFrom(-1);
      },
      onKeyDown: (e: KeyboardEvent) => {
        const to = !e.altKey
          ? -1
          : e.key === "ArrowUp"
            ? i - 1
            : e.key === "ArrowDown"
              ? i + 1
              : -1;
        if (to < 0 || to >= count) return;
        e.preventDefault();
        move(i, to);
      },
    },
  });
  return { props };
}
