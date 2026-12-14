// Selection mode over a list of videos or channels: Select or a tile's checkbox enters it, a
// click toggles a tile, Shift-click a range, Cmd/Ctrl-A every loaded one, and Escape or the bar's
// Done leaves. The bar applies one bulk request per action.
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { Icon } from "@rabbit-ears/web-ui";
import { InBar } from "../shell/in-bar";
import { clickPick, SelectBar } from "./select-bar";

interface Selecting {
  on: boolean;
  picked: ReadonlySet<string>;
  enter(id?: string): void;
  click(id: string, shift: boolean): void;
}

const Ctx = createContext<Selecting | undefined>(undefined);

/** What a tile spreads on its link to take part in selection. */
export interface SelectProps {
  "data-id": string;
  role?: "option";
  "aria-selected"?: boolean;
  onClick?: (e: MouseEvent) => void;
  onMouseDown?: (e: MouseEvent) => void;
}

/**
 * A tile that can be picked: its link gets what it needs and a checkbox sits beside it. Outside
 * a SelectionScope it is the link alone.
 */
export function SelectTile({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: (props: SelectProps) => ReactElement;
}) {
  const sel = useContext(Ctx);
  if (!sel) return children({ "data-id": id });
  const props: SelectProps = { "data-id": id };
  if (sel.on) {
    props.role = "option";
    props["aria-selected"] = sel.picked.has(id);
    // Cmd/Ctrl- and Shift-click would open a tab or window, and Shift-press extend the text selection.
    props.onClick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      sel.click(id, e.shiftKey);
    };
    props.onMouseDown = (e) => e.shiftKey && e.preventDefault();
  }
  return (
    <div className="seltile">
      {children(props)}
      <button
        className="selbox"
        type="button"
        aria-label={`Select ${title}`}
        onClick={() => sel.enter(id)}
      >
        <span aria-hidden="true" />
      </button>
    </div>
  );
}

/** A grid or list of SelectTiles, a listbox while selecting. */
export function SelectList({ className, children }: { className: string; children: ReactNode }) {
  const sel = useContext(Ctx);
  return (
    <div
      className={className}
      role={sel?.on ? "listbox" : undefined}
      aria-multiselectable={sel?.on ? true : undefined}
    >
      {children}
    </div>
  );
}

/**
 * Selection over the SelectTiles drawn in children, in the order they are shown: the Select
 * button rides in the top bar, and the action bar follows.
 */
export function SelectionScope({
  kind,
  children,
}: {
  kind: "video" | "channel";
  children: ReactNode;
}) {
  const [on, setOn] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string | undefined>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const first = useRef<string | undefined>(undefined);
  const order = () =>
    [...(root.current?.querySelectorAll<HTMLElement>("[data-id]") ?? [])].map((t) => t.dataset.id!);

  const enter = (id?: string) => {
    first.current = id;
    if (id) {
      anchor.current = id;
      setPicked(new Set([id]));
    }
    setOn(true);
  };
  const leave = () => {
    const fromBar = !!document.activeElement?.closest(".selbar");
    setOn(false);
    setPicked(new Set());
    anchor.current = undefined;
    if (fromBar) queueMicrotask(() => toggle.current?.focus());
  };
  const click = (id: string, shift: boolean) => {
    const r = clickPick(order(), picked, anchor.current, id, shift);
    anchor.current = r.anchor;
    setPicked(r.picked);
  };

  // The hidden control that entered hands focus to a tile.
  useEffect(() => {
    if (!on) return;
    const tiles = [...(root.current?.querySelectorAll<HTMLElement>("[data-id]") ?? [])];
    (
      tiles.find((t) => t.dataset.id === first.current) ??
      tiles[0] ??
      document.querySelector<HTMLElement>(".selbar .btn.p")
    )?.focus();
  }, [on]);

  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => {
      const el = e.target as Element;
      // A dialog or menu the bar opened handles its own keys.
      if (el.closest?.("[role=dialog], [role=menu]")) return;
      if (e.key === "Escape") return leave();
      const typing = el.closest?.("input, textarea, select");
      if (!typing && e.key.toLowerCase() === "a" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setPicked((p) => new Set([...p, ...order()]));
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [on]);

  return (
    <Ctx.Provider value={{ on, picked, enter, click }}>
      <div ref={root} className={on ? "selecting" : undefined}>
        {children}
      </div>
      <InBar>
        <button
          ref={toggle}
          className="pb inbar"
          type="button"
          aria-label="Select"
          title="Select"
          hidden={on}
          onClick={() => enter()}
        >
          <Icon name="select" size={22} />
        </button>
      </InBar>
      <SelectBar
        sel={{ on, picked, leave }}
        ids={() => order().filter((id) => picked.has(id))}
        kind={kind}
      />
    </Ctx.Provider>
  );
}
