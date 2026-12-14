// Modal dialogs, drawn over everything on the body. One closes, without saving, on Escape wherever
// focus is or on a click on its overlay, never on one that began inside it, as a text selection
// dragged out of a field does. Only the topmost answers Escape, so one press closes one, and a
// menu open in it takes its own.
import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Closes the overlay scrim on Escape and on a click that began and ended on it. */
export function useDismiss(scrim: React.RefObject<HTMLElement | null>, close: () => void) {
  const down = useRef<EventTarget | null>(null);
  const latest = useRef(close);
  useEffect(() => void (latest.current = close));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = scrim.current;
      if (!el || e.key !== "Escape" || [...document.querySelectorAll(".scrim")].at(-1) !== el)
        return;
      if ((e.target as Element).closest?.(".menu")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      latest.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [scrim]);
  return {
    onPointerDown: (e: React.PointerEvent) => void (down.current = e.target),
    onClick: (e: React.MouseEvent) => {
      if (e.target === scrim.current && down.current === scrim.current) latest.current();
    },
  };
}

export function Dialog({
  title,
  onClose,
  className,
  children,
}: {
  title: ReactNode;
  onClose: () => void;
  /** Added to the box's dialog class, as "sheet" for a side sheet. */
  className?: string;
  children?: ReactNode;
}) {
  const id = useId();
  const scrim = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const dismiss = useDismiss(scrim, onClose);
  useEffect(() => box.current?.querySelector<HTMLElement>("input, button")?.focus(), []);
  return createPortal(
    <div className="scrim" ref={scrim} {...dismiss}>
      <div
        ref={box}
        className={["dialog", className].filter(Boolean).join(" ")}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
      >
        <h1 id={id}>{title}</h1>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** A transient line at the bottom of the window, as a failed action shows. */
export function toast(text: string) {
  const t = document.createElement("div");
  t.className = "toast";
  t.setAttribute("role", "status");
  t.textContent = text;
  document.body.append(t);
  setTimeout(() => t.remove(), 4000);
}
