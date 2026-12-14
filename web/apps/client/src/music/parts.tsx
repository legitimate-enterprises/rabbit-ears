// Small pieces the Music pages share: buttons that report a failure as a toast.
import { Icon, messageOf, toast } from "@rabbit-ears/web-ui";

/** Runs a click's action, showing its failure as a toast rather than leaving it unsaid. */
export const guard = (run: () => unknown) => async () => {
  try {
    await run();
  } catch (x) {
    toast(messageOf(x));
  }
};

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
