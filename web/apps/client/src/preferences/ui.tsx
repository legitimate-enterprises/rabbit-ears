// The pieces the Preferences panes share: a labeled row, a switch, the color swatches, a pane's
// heading, and a confirm-style dialog around a form.
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { PALETTE } from "@rabbit-ears/core/data";
import { Dialog, ErrorLine, messageOf } from "@rabbit-ears/web-ui";
import { usePrefs } from "./context";

export function Row({
  title,
  text,
  hidden,
  children,
}: {
  title: string;
  text: ReactNode;
  hidden?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="row" hidden={hidden}>
      <span>
        <b>{title}</b>
        <br />
        <span className="sub">{text}</span>
      </span>
      {children}
    </div>
  );
}

/** A switch that keeps the position it was put in; what it saves is the caller's. */
export function Switch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <input
      type="checkbox"
      role="switch"
      aria-label={label}
      defaultChecked={checked}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}

/** The server's eight profile colors, one picked at a time. */
export function Swatches({ value, onPick }: { value?: string; onPick: (hex: string) => void }) {
  const name = useId();
  return (
    <div className="swatches" role="radiogroup" aria-label="Color">
      {PALETTE.map(([hex, label]) => (
        <input
          key={hex}
          type="radio"
          name={name}
          value={hex}
          aria-label={label}
          title={label}
          defaultChecked={hex === value?.toUpperCase()}
          style={{ background: hex }}
          onChange={() => onPick(hex)}
        />
      ))}
    </div>
  );
}

/**
 * A pane's heading. Choosing a section replaced the link that had focus, so the heading takes
 * it, unless something else in the pane has it already.
 */
export function Heading({ children }: { children: ReactNode }) {
  const { picked } = usePrefs();
  const el = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!picked) return;
    const t = setTimeout(() => {
      const at = document.activeElement;
      if (!at || at === document.body || at.closest("nav[aria-label='Preferences sections']"))
        el.current?.focus();
    });
    return () => clearTimeout(t);
  }, [picked]);
  return (
    <h2 ref={el} tabIndex={-1}>
      {children}
    </h2>
  );
}

export function FormEnd({
  close,
  go,
  disabled,
}: {
  close: () => void;
  go: string;
  disabled?: boolean;
}) {
  return (
    <div className="end">
      <button className="btn s" type="button" onClick={close}>
        Cancel
      </button>
      <button className="btn p" type="submit" disabled={disabled}>
        {go}
      </button>
    </div>
  );
}

/** A dialog around a form: submit runs act and closes; a failure stays in the dialog. */
export function AskDialog({
  title,
  text,
  go,
  onClose,
  act,
  disabled,
  children,
}: {
  title: string;
  text?: ReactNode;
  go: string;
  onClose: () => void;
  act: () => Promise<unknown>;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const [err, setErr] = useState<string>();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await act();
      onClose();
    } catch (x) {
      setErr(messageOf(x));
    }
  };
  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        {text ? <p className="sub">{text}</p> : null}
        {children}
        <ErrorLine message={err} />
        <FormEnd close={onClose} go={go} disabled={disabled} />
      </form>
    </Dialog>
  );
}

/** A day as the viewer's locale writes it, as "Sent Jan 5, 2026". */
export const dayOf = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
