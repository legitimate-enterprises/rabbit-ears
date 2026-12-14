// Selection mode over a library grid or list: Select or a tile's checkbox enters it, a click
// toggles an item, Shift-click a range, Cmd/Ctrl-A every loaded item, and Escape or the bar's
// Done leaves. The bar applies each action to what is picked.
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Icon } from "@rabbit-ears/web-ui";
import { InBar } from "../shell/in-bar";
import { AddAllToPlaylist, AddAllToStation } from "./seams";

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

/** Selection over the items of order, the ids as the page lists them. */
export function useSelection(order: string[]) {
  const [on, setOn] = useState(false);
  const [state, setState] = useState<{ picked: ReadonlySet<string>; anchor?: string }>({
    picked: new Set(),
  });
  const latest = useRef(order);
  useEffect(() => void (latest.current = order));
  const leave = () => {
    setOn(false);
    setState({ picked: new Set() });
  };
  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => {
      const el = e.target as Element;
      // A dialog or menu the bar opened handles its own keys.
      if (el.closest?.("[role=dialog], [role=menu]")) return;
      if (e.key === "Escape") return leave();
      if (
        !el.closest?.("input, textarea, select") &&
        e.key.toLowerCase() === "a" &&
        (e.metaKey || e.ctrlKey)
      ) {
        e.preventDefault();
        setState((s) => ({ ...s, picked: new Set([...s.picked, ...latest.current]) }));
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [on]);

  const click = (id: string, shift: boolean) =>
    setState((s) => clickPick(latest.current, s.picked, s.anchor, id, shift));
  return {
    on,
    picked: state.picked,
    /** The picked ids in the order listed. */
    ids: order.filter((id) => state.picked.has(id)),
    enter: (id?: string) => {
      setOn(true);
      if (id !== undefined) setState({ picked: new Set([id]), anchor: id });
    },
    leave,
    /** What a list holds while selecting. */
    listProps: on ? { role: "listbox", "aria-multiselectable": true } : {},
    /** What an item holds: it toggles instead of acting, and says whether it is picked. */
    itemProps: (id: string) =>
      on
        ? {
            role: "option",
            "aria-selected": state.picked.has(id),
            // Cmd/Ctrl- and Shift-click would open a tab or window, Shift-press extend the text.
            onClickCapture: (e: MouseEvent) => {
              e.preventDefault();
              e.stopPropagation();
              click(id, e.shiftKey);
            },
            onMouseDownCapture: (e: MouseEvent) => e.shiftKey && e.preventDefault(),
          }
        : {},
  };
}

export type Selection = ReturnType<typeof useSelection>;

/** The Select button, in the top bar beside search. */
export function SelectButton({ sel }: { sel: Selection }) {
  return (
    <InBar>
      <button
        type="button"
        className="pb inbar"
        aria-label="Select"
        title="Select"
        hidden={sel.on}
        onClick={() => sel.enter()}
      >
        <Icon name="select" size={22} />
      </button>
    </InBar>
  );
}

/** A tile with its checkbox beside its link, which a link may not hold. */
export function Pickable({
  sel,
  id,
  label,
  children,
}: {
  sel: Selection;
  id: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="seltile" {...sel.itemProps(id)}>
      {children}
      <button
        type="button"
        className="selbox"
        aria-label={`Select ${label}`}
        onClick={() => sel.enter(id)}
      >
        <span aria-hidden="true" />
      </button>
    </div>
  );
}

/** What the picked items are added to. */
export function SelectBar({ sel }: { sel: Selection }) {
  const none = !sel.picked.size;
  return (
    <div className="selbar" role="toolbar" aria-label="Selection" hidden={!sel.on}>
      <span className="grow" role="status">
        {sel.picked.size} selected
      </span>
      <AddAllToPlaylist ids={sel.ids} kind="music" className="act" disabled={none} />
      <AddAllToStation ids={sel.ids} kind="music" className="act" disabled={none} />
      <button type="button" className="btn p" onClick={sel.leave}>
        Done
      </button>
    </div>
  );
}
