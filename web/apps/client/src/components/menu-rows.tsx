// Rows of a menu the web-ui Menu does not draw: radio rows, and rows that carry more than a
// label. A kept row leaves its menu open; a failed pick shows as a toast.
import type { ReactNode } from "react";
import type { Schemas } from "@rabbit-ears/core";
import { Icon, messageOf, toast } from "@rabbit-ears/web-ui";

export function MenuRow({
  k,
  radio,
  checked,
  keep,
  indent,
  onSelect,
  after,
  children,
}: {
  /** Names the row, for the focus that follows a pick. */
  k?: string;
  radio?: boolean;
  checked?: boolean;
  keep?: boolean;
  indent?: boolean;
  onSelect: () => unknown;
  after?: ReactNode;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={indent ? "opt ind" : "opt"}
      role={radio ? "menuitemradio" : checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={checked}
      data-k={k}
      data-keep={keep ? "" : undefined}
      onClick={async () => {
        try {
          await onSelect();
        } catch (x) {
          toast(messageOf(x));
        }
      }}
    >
      {checked === undefined ? null : (
        <span className="chk">{checked ? <Icon name="check" size={14} /> : null}</span>
      )}
      <span className="grow">{children}</span>
      {after}
    </button>
  );
}

export const AUDIENCES = [
  ["adults", "Adults"],
  ["everyone", "Everyone"],
  ["kids", "Kids"],
] as const satisfies [Schemas["Audience"], string][];

/** A radio row per audience, current checked; a pick runs onPick with it. */
export function AudienceRows({
  current,
  onPick,
  indent,
}: {
  current?: Schemas["Audience"];
  onPick: (audience: Schemas["Audience"]) => unknown;
  indent?: boolean;
}) {
  return AUDIENCES.map(([a, label]) => (
    <MenuRow key={a} radio checked={a === current} indent={indent} onSelect={() => onPick(a)}>
      {label}
    </MenuRow>
  ));
}
