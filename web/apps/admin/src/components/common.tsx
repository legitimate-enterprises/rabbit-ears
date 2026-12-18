// The building blocks of admin pages: the page header, titled cards, sortable grids, settings
// rows, switches that save, confirmations, side sheets and dates.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { agoShort, local } from "@rabbit-ears/core/admin-format";
import type { Schemas } from "@rabbit-ears/core";
import { Dialog, ErrorLine, messageOf } from "@rabbit-ears/web-ui";

export const Sub = ({ children }: { children: ReactNode }) => (
  <span className="sub">{children}</span>
);

export const Tag = ({ kind, children }: { kind?: string; children: ReactNode }) => (
  <span className={kind ? `tag ${kind}` : "tag"}>{children}</span>
);

/** Marks what an extension owns, which only that extension changes. */
export const ManagedTag = ({
  by,
  extensions,
}: {
  by: string;
  extensions: Schemas["Extension"][];
}) => <Tag>Managed by {extensions.find((x) => x.id === by)?.name ?? "an extension"}</Tag>;

/** The page's title, a caption under it, and its actions on the right. */
export function Header({
  title,
  caption,
  children,
}: {
  title: string;
  caption: string;
  children?: ReactNode;
}) {
  return (
    <div className="head">
      <h1>{title}</h1>
      <Sub>{caption}</Sub>
      <div className="actions">{children}</div>
    </div>
  );
}

/**
 * A titled section: its title on the page, above a card holding the rest. A card holding a
 * Table or Grid shows beside its title how many rows it lists, kept current. action sits on the
 * title's line; className is added to the section, as "danger" for a danger zone.
 */
export function Card({
  title,
  action,
  className,
  children,
}: {
  title: string;
  action?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState("");
  useEffect(() => {
    const el = body.current!;
    const recount = () =>
      setCount(
        el.querySelector("table.counted")
          ? String(el.querySelectorAll("table.counted > tbody > tr:not(.none)").length)
          : "",
      );
    recount();
    const watch = new MutationObserver(recount);
    watch.observe(el, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, []);
  return (
    <section className={className ? `group ${className}` : "group"} aria-label={title}>
      <h2>
        {title}
        <span className="count">{count}</span>
        {action}
      </h2>
      <div className="card" ref={body}>
        {children}
      </div>
    </section>
  );
}

/** Rounded down, so a bar reads 100% only once its work is done. */
export function Bar({ fraction }: { fraction: number }) {
  const pct = Math.floor(Math.min(1, Math.max(0, fraction)) * 100);
  return (
    <div
      className="bar"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
    >
      <i style={{ width: `${pct}%` }} />
    </div>
  );
}

/** A plain table; a last column named "" holds actions. */
export function Table({
  cols,
  rows,
  empty,
}: {
  cols: string[];
  rows: ReactNode[][];
  empty: string;
}) {
  if (!rows.length) return <p className="sub">{empty}</p>;
  return (
    <table className="counted">
      <thead>
        <tr>
          {cols.map((c, i) => (
            <th key={i}>{c}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, j) => (
          <tr key={j}>
            {r.map((c, i) => (
              <td key={i} className={i === r.length - 1 && cols[i] === "" ? "act" : undefined}>
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A grid column: its cell, and the value it sorts by, else the cell's text. Named "" it holds actions. */
export type Col<T> = {
  name: string;
  cell: (r: T) => ReactNode;
  sort?: (r: T) => string | number;
};

const compare = (a: string | number, b: string | number) =>
  typeof a === "number" && typeof b === "number"
    ? a - b
    : String(a).localeCompare(String(b), undefined, { numeric: true });

const textOf = (n: ReactNode): string =>
  typeof n === "string" || typeof n === "number"
    ? String(n)
    : Array.isArray(n)
      ? n.map(textOf).join("")
      : n && typeof n === "object" && "props" in n
        ? textOf((n.props as { children?: ReactNode }).children)
        : "";

/**
 * A table sorted by a click on a column's header, again to reverse. only narrows its rows; key
 * names each row; rowClass classes a row. The sort chosen stays while the grid's data is read
 * again.
 */
export function Grid<T>({
  cols,
  items,
  empty,
  rowKey,
  rowClass,
  only,
}: {
  cols: Col<T>[];
  items: T[];
  empty: string;
  rowKey: (r: T) => string;
  rowClass?: (r: T) => string | undefined;
  only?: (r: T) => boolean;
}) {
  const [order, setOrder] = useState({ by: -1, dir: 1 });
  if (!items.length) return <p className="sub">{empty}</p>;
  const key = (r: T, i: number) => cols[i].sort?.(r) ?? textOf(cols[i].cell(r));
  const shown = items.filter((r) => !only || only(r));
  if (order.by >= 0) shown.sort((a, b) => order.dir * compare(key(a, order.by), key(b, order.by)));
  return (
    <div className="scroll">
      <table className="grid counted">
        <thead>
          <tr>
            {cols.map((c, i) => (
              <th
                key={i}
                aria-sort={
                  !c.name
                    ? undefined
                    : i !== order.by
                      ? "none"
                      : order.dir > 0
                        ? "ascending"
                        : "descending"
                }
              >
                {c.name ? (
                  <button
                    type="button"
                    className="sort"
                    onClick={() => setOrder((o) => ({ by: i, dir: o.by === i ? -o.dir : 1 }))}
                  >
                    {c.name}
                  </button>
                ) : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={rowKey(r)} className={rowClass?.(r)}>
              {cols.map((c, i) => (
                <td key={i} className={c.name ? undefined : "act"}>
                  {c.cell(r)}
                </td>
              ))}
            </tr>
          ))}
          {shown.length ? null : (
            <tr className="none">
              <td className="sub" colSpan={cols.length}>
                None in this household.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** A date, with the full local time on hover. */
export const Day = ({ iso }: { iso?: string }) =>
  iso ? (
    <time className="sub" dateTime={iso} title={local(iso)}>
      {new Date(iso).toLocaleDateString()}
    </time>
  ) : (
    <Sub>-</Sub>
  );

/** "4d ago", with the full local time on hover. */
export const When = ({ iso }: { iso?: string }) => (
  <time className="sub" dateTime={iso} title={iso ? local(iso) : undefined}>
    {agoShort(iso)}
  </time>
);

export const copy = (text: string) => navigator.clipboard?.writeText(text);

export function Gauge({
  name,
  value,
  unit,
  fraction,
  caption,
}: {
  name: string;
  value: string;
  unit: string;
  fraction: number;
  caption?: string;
}) {
  return (
    <section className="card gauge" aria-label={name}>
      <h2>{name}</h2>
      <div className="num">
        {value}
        <small>{unit}</small>
      </div>
      <Bar fraction={fraction} />
      {caption ? <Sub>{caption}</Sub> : null}
    </section>
  );
}

/** A setting's label and caption, and its controls beside them. */
export function Setting({
  label,
  caption,
  children,
}: {
  label: string;
  caption?: string;
  children?: ReactNode;
}) {
  return (
    <div className="set">
      <div className="l">
        <b>{label}</b>
        {caption ? <Sub>{caption}</Sub> : null}
      </div>
      {children}
    </div>
  );
}

/** A dialog form's Cancel and its submit button, labeled. */
export const FormEnd = ({ close, label }: { close: () => void; label: string }) => (
  <div className="end">
    <button type="button" className="ib" onClick={close}>
      Cancel
    </button>
    <button type="submit" className="ib p">
      {label}
    </button>
  </div>
);

/** A switch that saves each flip, and on a refusal flips back and passes why to failed. */
export function SaveSwitch({
  label,
  checked,
  save,
  failed,
  disabled,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  save: (on: boolean) => Promise<unknown>;
  /** Called with the refusal's message, and with none as a flip begins. */
  failed: (message?: string) => void;
}) {
  const [on, setOn] = useState(checked);
  // A new value from the data, as a reread brings, replaces the one shown.
  const [was, setWas] = useState(checked);
  if (checked !== was) {
    setWas(checked);
    setOn(checked);
  }
  return (
    <input
      type="checkbox"
      role="switch"
      aria-label={label}
      checked={on}
      disabled={disabled}
      onChange={async (e) => {
        const next = e.currentTarget.checked;
        failed();
        setOn(next);
        try {
          await save(next);
        } catch (x) {
          setOn(!next);
          failed(messageOf(x));
        }
      }}
    />
  );
}

/**
 * A button, destructive unless danger is false, that asks in a dialog before acting, never with
 * window.confirm. run's message, if any, shows beside the button afterwards.
 */
export function Confirming({
  label,
  question,
  run,
  danger = true,
}: {
  label: string;
  question: ReactNode;
  run: () => Promise<string | void>;
  danger?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string>();
  const yes = async () => {
    setAsking(false);
    try {
      setNote((await run()) ?? "");
    } catch (x) {
      setErr(messageOf(x));
    }
  };
  return (
    <span className="confirm">
      <Sub>{note}</Sub>
      <button
        type="button"
        className={danger ? "ib danger" : "ib"}
        onClick={() => (setErr(undefined), setAsking(true))}
      >
        {label}
      </button>
      <ErrorLine message={err} />
      {asking ? (
        <Dialog title="Are you sure?" onClose={() => setAsking(false)}>
          {typeof question === "string" ? <p className="sub">{question}</p> : question}
          <div className="end">
            <button type="button" className="ib p" onClick={() => setAsking(false)}>
              No
            </button>
            <button type="button" className="ib" onClick={yes}>
              Yes
            </button>
          </div>
        </Dialog>
      ) : null}
    </span>
  );
}

/** A side sheet: a dialog along the window's right edge. */
export const Sheet = (props: Parameters<typeof Dialog>[0]) => (
  <Dialog {...props} className={["sheet", props.className].filter(Boolean).join(" ")} />
);

/** A side sheet's destructive controls, pinned last, each beside what it does. */
export const Dangers = ({ children }: { children: ReactNode }) => (
  <div className="dangers">{children}</div>
);

/**
 * The page-level household picker, "All households" first; pick runs with the chosen id, ""
 * for all. Nothing on a server with one household, where there is nothing to pick.
 */
export function HouseholdPicker({
  households,
  value,
  pick,
}: {
  households: { id: string; name: string }[];
  value: string;
  pick: (id: string) => void;
}) {
  if (households.length < 2) return null;
  return (
    <label className="visible">
      <Sub>Visible:</Sub>
      <select
        className="in"
        aria-label="Household"
        value={value}
        onChange={(e) => pick(e.currentTarget.value)}
      >
        <option value="">All households</option>
        {households.map((h) => (
          <option key={h.id} value={h.id}>
            {h.name}
          </option>
        ))}
      </select>
    </label>
  );
}
