// Small pieces the Music pages share: the meta line, the Play row, buttons that report a
// failure as a toast.
import { Children, Fragment, type ReactNode } from "react";
import { Icon, messageOf, toast } from "@rabbit-ears/web-ui";

/** Runs a click's action, showing its failure as a toast rather than leaving it unsaid. */
export const guard = (run: () => unknown) => async () => {
  try {
    await run();
  } catch (x) {
    toast(messageOf(x));
  }
};

/** Facts about a page's subject, separated by dots; empty ones are left out. */
export function Meta({ children }: { children: ReactNode }) {
  const bits = Children.toArray(children).filter(Boolean);
  return (
    <div className="meta">
      {bits.map((b, i) => (
        <Fragment key={i}>
          {i ? (
            <span className="sep" aria-hidden="true">
              ·
            </span>
          ) : null}
          {typeof b === "string" ? <span>{b}</span> : b}
        </Fragment>
      ))}
    </div>
  );
}

/** A button of an icon and a label. */
export function Btn({
  label,
  icon,
  cls,
  onClick,
}: {
  label: string;
  icon: string;
  cls: string;
  onClick: () => unknown;
}) {
  return (
    <button type="button" className={`btn ${cls}`} onClick={guard(onClick)}>
      <Icon name={icon} size={16} />
      {label}
    </button>
  );
}

/** A secondary button that is only an icon, named by its label. */
export function IconBtn({
  label,
  icon,
  pressed,
  onClick,
}: {
  label: string;
  icon: string;
  pressed?: boolean;
  onClick: () => unknown;
}) {
  return (
    <button
      type="button"
      className="btn s ico"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={guard(onClick)}
    >
      <Icon name={icon} size={16} />
    </button>
  );
}

/** The controls of an album or artist page: Play, then Shuffle, Favorite and More as a group. */
export function ActionRow({ play, icons }: { play: ReactNode; icons: ReactNode }) {
  return (
    <div className="actions crow">
      <div className="lead">{play}</div>
      <div className="icons">{icons}</div>
    </div>
  );
}
