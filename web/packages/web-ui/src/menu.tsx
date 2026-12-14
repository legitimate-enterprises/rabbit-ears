// Drop-down menus. The trigger opens the rows beneath it; a pick, Escape or a click elsewhere
// closes them. Escape returns focus to the trigger, a pick leaves it to whatever the pick opens.
// A row marked keep leaves the menu open.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { toast } from "./dialog";
import { messageOf } from "./form";
import { Icon } from "./icon";

export interface TriggerProps {
  "aria-haspopup": "menu";
  "aria-expanded": boolean;
  onClick: () => void;
  ref: React.Ref<HTMLButtonElement>;
}

export function Menu({
  label,
  trigger,
  className,
  children,
}: {
  label: string;
  /** The button that opens the menu, given the props that make it one. */
  trigger: (props: TriggerProps) => ReactNode;
  /** Added to the wrapper's dropwrap class. */
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const rows = () =>
    [...(menu.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? [])].filter(
      (e) => !e.closest("[hidden]"),
    );
  const close = (refocus = false) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    rows()[0]?.focus();
    const outside = (e: MouseEvent) => {
      if (!e.composedPath().includes(wrap.current!)) setOpen(false);
    };
    document.addEventListener("click", outside);
    return () => document.removeEventListener("click", outside);
  }, [open]);
  return (
    <div className={["dropwrap", className].filter(Boolean).join(" ")} ref={wrap}>
      {trigger({
        "aria-haspopup": "menu",
        "aria-expanded": open,
        onClick: () => (open ? close(true) : setOpen(true)),
        ref: button,
      })}
      <div
        ref={menu}
        className="menu drop"
        role="menu"
        aria-label={label}
        hidden={!open}
        onClick={(e) => {
          const r = (e.target as Element).closest("[role^=menuitem]");
          if (r && !r.hasAttribute("data-keep")) close();
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") return close(true);
          const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
          if (!by) return;
          e.preventDefault();
          const all = rows();
          const at = all.indexOf(document.activeElement as HTMLElement);
          all[(at + by + all.length) % all.length]?.focus();
        }}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * A menu row that goes to `to` or runs onSelect; checked makes it a checkbox row. A failed
 * onSelect shows as a toast. reload leaves this app for `to`, as the admin console is.
 */
export function MenuItem({
  to,
  reload,
  onSelect,
  checked,
  keep,
  children,
}: {
  to?: string;
  reload?: boolean;
  onSelect?: () => unknown;
  checked?: boolean;
  keep?: boolean;
  children: ReactNode;
}) {
  const role = checked === undefined ? "menuitem" : "menuitemcheckbox";
  const inner = (
    <>
      {checked === undefined ? null : (
        <span className="chk">{checked ? <Icon name="check" size={14} /> : null}</span>
      )}
      <span className="grow">{children}</span>
    </>
  );
  const common = {
    className: "opt",
    role,
    "aria-checked": checked === undefined ? undefined : checked,
    "data-keep": keep ? "" : undefined,
  };
  if (to !== undefined)
    return reload ? (
      <a href={to} {...common}>
        {inner}
      </a>
    ) : (
      <Link to={to} {...common}>
        {inner}
      </Link>
    );
  return (
    <button
      type="button"
      {...common}
      onClick={async () => {
        try {
          await onSelect?.();
        } catch (x) {
          toast(messageOf(x));
        }
      }}
    >
      {inner}
    </button>
  );
}

export const MenuRule = () => <div className="rule" role="separator" />;
