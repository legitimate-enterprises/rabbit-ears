// Form building blocks: a labeled field, an input with the field look, and the line a form
// shows its error on.
import { cloneElement, useId, type InputHTMLAttributes, type ReactElement } from "react";

/** A label, its control (given an id here), and an optional hint beneath. */
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactElement<{ id?: string }>;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, { id })}
      {hint ? <span className="sub hint">{hint}</span> : null}
    </div>
  );
}

/** An input; a checkbox keeps its own size, every other type takes the field's look. */
export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  const look = props.type === "checkbox" ? undefined : "in";
  return <input className={[look, className].filter(Boolean).join(" ") || undefined} {...props} />;
}

/** A form's error, announced as it appears; hidden while there is none. */
export function ErrorLine({ message }: { message?: string }) {
  return (
    <p className="err" role="alert" hidden={!message}>
      {message}
    </p>
  );
}

/** The message of whatever a failed action threw. */
export const messageOf = (x: unknown) => (x instanceof Error ? x.message : String(x));
