// Selection mode over a library grid or list: Select or a tile's checkbox enters it, a click
// toggles an item, Shift-click a range, Cmd/Ctrl-A every item listed, and Escape or the bar's
// Done leaves. The bar applies one bulk request per action.
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useLocation } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { MARK_UNWATCHED, MARK_WATCHED } from "@rabbit-ears/core/copy";
import { ok } from "@rabbit-ears/core";
import { markWatched } from "@rabbit-ears/core/watched";
import { Icon, Menu, messageOf, toast } from "@rabbit-ears/web-ui";
import { InBar } from "../shell/in-bar";
import { useSession } from "../session";
import { AddToPlaylist, AddToStation } from "./add-to-playlist";
import { AudienceRows } from "./menu-rows";

export type SelectKind = "movie" | "show" | "channel" | "video" | "album" | "artist" | "song";
type List = "movies" | "tv" | "music";

const WATCHED: SelectKind[] = ["movie", "show", "channel", "video"];
const KIDS: SelectKind[] = ["movie", "show", "channel"];
const LIST: Partial<Record<SelectKind, List>> = {
  movie: "movies",
  show: "tv",
  album: "music",
  artist: "music",
  song: "music",
};

/**
 * A click's effect in the displayed order: Shift adds the run from a listed anchor through id and
 * keeps the anchor; any other click toggles id and anchors there.
 */
export function clickPick(
  order: string[],
  picked: ReadonlySet<string>,
  anchor: string | undefined,
  id: string,
  shift: boolean,
) {
  const next = new Set(picked);
  const a = anchor === undefined ? -1 : order.indexOf(anchor);
  if (shift && a >= 0) {
    const b = order.indexOf(id);
    for (const x of order.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(x);
    return { picked: next, anchor };
  }
  if (!next.delete(id)) next.add(id);
  return { picked: next, anchor: id };
}

/**
 * Selection over the items listed in order, which is the displayed order; what is picked but no
 * longer listed, as a filter hid it, is left out of ids. Leaves when the page changes.
 */
export function useSelection(order: string[]) {
  const [on, setOn] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [anchor, setAnchor] = useState<string>();
  const focus = useRef<string | true | null>(null);
  const toggleFocus = useRef(false);
  const { pathname } = useLocation();

  const leave = () => {
    toggleFocus.current = !!document.activeElement?.closest(".selbar");
    setOn(false);
    setPicked(new Set());
    setAnchor(undefined);
  };
  /** Enters with item id picked, if given; the control that entered hands focus to a tile. */
  const enter = (id?: string) => {
    focus.current = id ?? true;
    setOn(true);
    if (id !== undefined) {
      setAnchor(id);
      setPicked(new Set([id]));
    }
  };
  const pick = (id: string, shift: boolean) => {
    const next = clickPick(order, picked, anchor, id, shift);
    setPicked(next.picked);
    setAnchor(next.anchor);
  };

  useEffect(() => leave, [pathname]);
  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as Element;
      // A dialog or menu the bar opened handles its own keys.
      if (el.closest?.("[role=dialog], [role=menu]")) return;
      if (e.key === "Escape") return leave();
      const typing = el.closest?.("input, textarea, select");
      if (!typing && e.key.toLowerCase() === "a" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setPicked(new Set([...picked, ...order]));
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [on, order, picked]);
  useEffect(() => {
    if (on && focus.current !== null) {
      const f = focus.current;
      focus.current = null;
      const tile =
        f === true
          ? document.querySelector<HTMLElement>("a[data-id], [data-id] button")
          : document.querySelector<HTMLElement>(`a[data-id="${f}"]`);
      (tile ?? document.querySelector<HTMLElement>(".selbar .btn.p"))?.focus();
    }
    if (!on && toggleFocus.current) {
      toggleFocus.current = false;
      document.querySelector<HTMLElement>(".inbar")?.focus();
    }
  }, [on]);

  const ids = order.filter((id) => picked.has(id));
  return {
    on,
    picked,
    ids,
    enter,
    leave,
    /** What a tile's link takes while selecting: a click picks instead of opening. */
    link: (id: string) =>
      on
        ? {
            role: "option",
            "aria-selected": picked.has(id),
            onClick: (e: MouseEvent) => {
              // Cmd/Ctrl- and Shift-click would open a tab or window.
              e.preventDefault();
              pick(id, e.shiftKey);
            },
            // Shift-press would extend the text selection.
            onMouseDown: (e: MouseEvent) => e.shiftKey && e.preventDefault(),
          }
        : undefined,
    /** What the list holding the tiles takes. */
    list: on ? { role: "listbox", "aria-multiselectable": true } : undefined,
  };
}

export type Selection = ReturnType<typeof useSelection>;

/** The Select button, in the top bar before search; none while selecting. */
export function SelectToggle({ sel }: { sel: Selection }) {
  return sel.on ? null : (
    <InBar>
      <button
        type="button"
        className="pb inbar"
        aria-label="Select"
        title="Select"
        onClick={() => sel.enter()}
      >
        <Icon name="select" size={22} />
      </button>
    </InBar>
  );
}

/** A poster's checkbox, placed over it, beside its link since a link may not hold a button. */
export function PickBox({
  sel,
  id,
  name,
  children,
}: {
  sel: Selection;
  id: string;
  name: string;
  children: ReactNode;
}) {
  return (
    <div className="seltile">
      {children}
      <button
        type="button"
        className="selbox"
        aria-label={`Select ${name}`}
        onClick={() => sel.enter(id)}
      >
        <span aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * The bar of what applies to the picks: mark watched or unwatched, a For audience (an adult's,
 * of kinds that have one), and Add to playlist and Add to station for kinds a playlist holds.
 */
export function SelectBar({
  sel,
  kind,
  ids = () => sel.ids ?? [],
}: {
  sel: Pick<Selection, "on" | "picked" | "leave"> & { ids?: string[] };
  kind: SelectKind;
  /** The picks in the order listed, when sel does not hold them. */
  ids?: () => string[];
}) {
  const session = useSession();
  const qc = useQueryClient();
  const adult = session.profile.kind === "adult";
  const list = LIST[kind];
  const none = sel.picked.size === 0;
  const done = async (run: () => Promise<unknown>) => {
    try {
      await run();
      sel.leave();
      await qc.invalidateQueries();
    } catch (x) {
      toast(messageOf(x));
    }
  };
  const watched = (value: boolean) => done(() => markWatched(session, ids(), value));
  return (
    <div className="selbar" role="toolbar" aria-label="Selection" hidden={!sel.on}>
      <span className="grow" role="status">
        {sel.picked.size} selected
      </span>
      {WATCHED.includes(kind) && (
        <>
          <button
            type="button"
            className="btn s act"
            disabled={none}
            onClick={() => void watched(true)}
          >
            <Icon name="ring" size={16} />
            {MARK_WATCHED}
          </button>
          <button
            type="button"
            className="btn s act"
            disabled={none}
            onClick={() => void watched(false)}
          >
            <Icon name="ring" size={16} fill="currentColor" />
            {MARK_UNWATCHED}
          </button>
        </>
      )}
      {adult && KIDS.includes(kind) && (
        <Menu
          label="For"
          trigger={(t) => (
            <button
              type="button"
              className="btn s act"
              disabled={none}
              aria-haspopup={t["aria-haspopup"]}
              aria-expanded={t["aria-expanded"]}
              onClick={t.onClick}
              ref={t.ref}
            >
              For
              <Icon name="down" size={14} />
            </button>
          )}
        >
          <AudienceRows
            onPick={(audience) =>
              done(() =>
                ok(
                  session.api.PUT("/items/audience/batch", { body: { itemIds: ids(), audience } }),
                ),
              )
            }
          />
        </Menu>
      )}
      {list ? (
        <>
          <AddToPlaylist kind={list} ids={ids} className="act" disabled={none} />
          <AddToStation kind={list} ids={ids} className="act" disabled={none} />
        </>
      ) : null}
      <button type="button" className="btn p" onClick={() => sel.leave()}>
        Done
      </button>
    </div>
  );
}
