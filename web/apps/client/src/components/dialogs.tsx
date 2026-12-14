// The small dialogs a list is made and removed with: one name field, and a confirmation that
// names what goes. An action's failure stays in the dialog, on its error line.
import { useState, type FormEvent, type ReactNode } from "react";
import { Dialog, ErrorLine, Field, Input, messageOf } from "@rabbit-ears/web-ui";

/** A dialog form's Cancel and its submit button, labeled. */
export function FormEnd({
  onClose,
  label,
  disabled,
}: {
  onClose: () => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <div className="end">
      <button className="btn s" type="button" onClick={onClose}>
        Cancel
      </button>
      <button className="btn p" type="submit" disabled={disabled}>
        {label}
      </button>
    </div>
  );
}

/**
 * A dialog around one name field; submit runs act and errors stay in the dialog. Given smart, a
 * Smart switch, off at first, hands the name to smart instead, once this dialog is closed.
 */
export function NameDialog({
  heading,
  go,
  value = "",
  act,
  smart,
  onClose,
}: {
  heading: string;
  /** The submit button's label. */
  go: string;
  value?: string;
  act: (name: string) => Promise<unknown>;
  smart?: (name: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(value);
  const [isSmart, setSmart] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (isSmart) {
      onClose();
      smart!(name.trim());
      return;
    }
    try {
      await act(name.trim());
      onClose();
    } catch (x) {
      setError(messageOf(x));
    }
  };
  return (
    <Dialog title={heading} onClose={onClose}>
      <form onSubmit={(ev) => void submit(ev)}>
        <Field label="Name">
          <Input
            type="text"
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        {smart ? (
          <div className="row">
            <span>
              <b>Smart</b>
              <br />
              <span className="sub">Fills itself from rules you set.</span>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label="Smart"
              checked={isSmart}
              onChange={(e) => setSmart(e.target.checked)}
            />
          </div>
        ) : null}
        <ErrorLine message={error} />
        <FormEnd onClose={onClose} label={go} />
      </form>
    </Dialog>
  );
}

/** A confirmation naming what goes; act's error stays in the dialog. */
export function ConfirmDelete({
  heading,
  note,
  act,
  onClose,
}: {
  heading: ReactNode;
  note: ReactNode;
  act: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [error, setError] = useState<string>();
  return (
    <Dialog title={heading} onClose={onClose}>
      <p className="sub">{note}</p>
      <ErrorLine message={error} />
      <div className="end">
        <button className="btn s" type="button" onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn p"
          type="button"
          onClick={() => {
            setError(undefined);
            act().then(onClose, (x: unknown) => setError(messageOf(x)));
          }}
        >
          Delete
        </button>
      </div>
    </Dialog>
  );
}
