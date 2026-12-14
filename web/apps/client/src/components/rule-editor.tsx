// The rule editor of smart playlists and station content: and/or groups of conditions over the
// fields the server's catalog gives each kind, and how the matches are ordered and cut.
import { useId, useState, type ReactNode } from "react";
import { MOVIE_RATINGS, TV_RATINGS } from "@rabbit-ears/core";
import {
  AGO,
  CATALOG,
  FIELDS,
  KINDS,
  MAX_CONDITIONS,
  MAX_GROUPS,
  OPERATORS,
  blankRow,
  changeField,
  changeKind,
  conditionCount,
  newState,
  placeErrors,
  stateOf,
  toRules,
  usesPersonal,
  validate,
  type Draft,
  type Match,
  type Operator,
  type RuleField,
  type RuleGroup,
  type RuleRow,
  type RuleState,
  type Rules,
  type RulesKind,
} from "@rabbit-ears/core/rules";
import { Dialog, ErrorLine, Field, Input, messageOf } from "@rabbit-ears/web-ui";
import { FormEnd } from "./dialogs";

export type { Draft };

function Choose({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: [string, string][];
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <select
      className="in"
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    >
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
}

const MatchPick = ({ value, onChange }: { value: Match; onChange: (m: Match) => void }) => (
  <Choose
    label="Match"
    options={[
      ["all", "all"],
      ["any", "any"],
    ]}
    value={value}
    onChange={(v) => onChange(v as Match)}
  />
);

function Row({
  kind,
  row,
  position,
  removable,
  ratings,
  onChange,
  onRemove,
}: {
  kind: RulesKind;
  row: RuleRow;
  position: number;
  removable: boolean;
  ratings: string;
  onChange: (r: RuleRow) => void;
  onRemove: () => void;
}) {
  const t = FIELDS[row.field].type;
  const unit = FIELDS[row.field].unit;
  return (
    <div className="rulerow">
      <div className="conds" role="group" aria-label={`Condition ${position}`}>
        <Choose
          label="Field"
          options={CATALOG[kind].map((f) => [f, FIELDS[f].label])}
          value={row.field}
          onChange={(v) => onChange(changeField(row, v as RuleField))}
        />
        <Choose
          label="Operator"
          options={OPERATORS[t]}
          value={row.operator}
          onChange={(v) => onChange({ ...row, operator: v as Operator })}
        />
        {t === "bool" ? null : (
          <Input
            type="text"
            aria-label="Value"
            value={row.value}
            inputMode={t === "number" ? "numeric" : undefined}
            maxLength={t === "text" ? 200 : undefined}
            list={row.field === "contentRating" ? ratings : undefined}
            onChange={(e) => onChange({ ...row, value: e.target.value })}
          />
        )}
        {unit ? <span className="unit sub">{unit}</span> : null}
        <button
          className="pb"
          type="button"
          aria-label="Remove condition"
          title="Remove condition"
          hidden={!removable}
          onClick={onRemove}
        >
          −
        </button>
      </div>
      <ErrorLine message={row.error} />
    </div>
  );
}

/**
 * The editor sheet. save gets the draft once every row passes the client checks; an ApiError it
 * throws with fields such as groups.0.conditions.2.text shows under that row, and the sheet
 * stays open until save resolves.
 */
export function RuleEditor({
  heading,
  kind: initialKind,
  name: initialName,
  kindChoice = "none",
  rules,
  save,
  onClose,
}: {
  heading: string;
  kind: RulesKind;
  /** The list's name; undefined leaves the field out, as for a station's own playlist. */
  name?: string;
  /** choose: a new playlist picks its kind; locked: shown, fixed; none: not shown. */
  kindChoice?: "choose" | "locked" | "none";
  rules?: Rules;
  save: (d: Draft) => Promise<unknown>;
  onClose: () => void;
}) {
  const [kind, setKind] = useState(initialKind);
  const [name, setName] = useState(initialName);
  const [s, setS] = useState<RuleState>(() => (rules ? stateOf(rules) : newState(initialKind)));
  const [nameError, setNameError] = useState<string>();
  const [orderError, setOrderError] = useState<string>();
  const [general, setGeneral] = useState<string>();
  const ratings = useId();
  const total = conditionCount(s);
  const one = s.groups.length === 1;

  const setGroup = (gi: number, change: (g: RuleGroup) => RuleGroup | undefined) =>
    setS((cur) => ({
      ...cur,
      groups: cur.groups.flatMap((g, i) => (i === gi ? (change(g) ?? []) : [g])),
    }));
  const order = s.order;
  const recent = order.field !== undefined && FIELDS[order.field].unit === AGO;

  const submit = (ev: React.FormEvent) => {
    ev.preventDefault();
    setGeneral(undefined);
    const v = validate(s, name);
    setNameError(v.nameError);
    setOrderError(v.orderError);
    setS(v.state);
    if (!v.ok) return;
    save({ name: name?.trim() ?? "", kind, rules: toRules(v.state) }).then(
      onClose,
      (x: unknown) => {
        const p = placeErrors(v.state, x instanceof Error ? x : new Error(messageOf(x)));
        setS(p.state);
        setOrderError(p.orderError);
        setGeneral(p.general);
      },
    );
  };

  let note: ReactNode = null;
  if (usesPersonal(s)) note = "Watched, plays and favorites are yours, the owner's.";

  return (
    <Dialog title={heading} onClose={onClose}>
      <form className="rules" onSubmit={submit}>
        {name === undefined ? null : (
          <>
            <Field label="Name">
              <Input
                type="text"
                name="name"
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <ErrorLine message={nameError} />
          </>
        )}
        {kindChoice === "none" ? null : (
          <label className="sel">
            Kind
            <Choose
              label="Kind"
              options={KINDS}
              value={kind}
              disabled={kindChoice === "locked"}
              onChange={(v) => {
                const k = v as RulesKind;
                setKind(k);
                setS((cur) => changeKind(cur, k));
              }}
            />
          </label>
        )}
        <p className="matchline">
          Match{" "}
          {one ? (
            <MatchPick
              value={s.groups[0].match}
              onChange={(m) => setGroup(0, (g) => ({ ...g, match: m }))}
            />
          ) : (
            <MatchPick value={s.match} onChange={(m) => setS((cur) => ({ ...cur, match: m }))} />
          )}
          {one ? " of these conditions" : " of these groups"}
        </p>
        <div className="rulecards">
          {s.groups.map((g, gi) => (
            <div className="rulecard" role="group" aria-label={`Group ${gi + 1}`} key={gi}>
              {one ? null : (
                <p className="cardline">
                  <MatchPick
                    value={g.match}
                    onChange={(m) => setGroup(gi, (x) => ({ ...x, match: m }))}
                  />{" "}
                  of:
                </p>
              )}
              {g.rows.map((r, ri) => (
                <Row
                  key={ri}
                  kind={kind}
                  row={r}
                  position={ri + 1}
                  removable={total > 1}
                  ratings={ratings}
                  onChange={(next) =>
                    setGroup(gi, (x) => ({
                      ...x,
                      rows: x.rows.map((y, i) => (i === ri ? next : y)),
                    }))
                  }
                  onRemove={() =>
                    setGroup(gi, (x) => {
                      const rows = x.rows.filter((_, i) => i !== ri);
                      return rows.length ? { ...x, rows } : undefined;
                    })
                  }
                />
              ))}
              {total < MAX_CONDITIONS ? (
                <button
                  className="btn s"
                  type="button"
                  onClick={() => setGroup(gi, (x) => ({ ...x, rows: [...x.rows, blankRow(kind)] }))}
                >
                  + Condition
                </button>
              ) : null}
            </div>
          ))}
        </div>
        <button
          className="btn s"
          type="button"
          hidden={s.groups.length >= MAX_GROUPS || total >= MAX_CONDITIONS}
          onClick={() =>
            setS((cur) => ({
              ...cur,
              groups: [...cur.groups, { match: "all", rows: [blankRow(kind)] }],
            }))
          }
        >
          + Group
        </button>
        <div className="ordercard" role="group" aria-label="Order">
          <div className="conds">
            Order by{" "}
            <Choose
              label="Order by"
              options={[
                ["", "the usual order"],
                ...CATALOG[kind]
                  .filter((c) => FIELDS[c].type === "number")
                  .map((c): [string, string] => [c, FIELDS[c].label]),
              ]}
              value={order.field ?? ""}
              onChange={(v) =>
                setS((cur) => ({
                  ...cur,
                  order: { ...cur.order, field: (v || undefined) as RuleField | undefined },
                }))
              }
            />
            {order.field === undefined ? null : (
              <Choose
                label="Direction"
                options={
                  recent
                    ? [
                        ["asc", "most recent first"],
                        ["desc", "least recent first"],
                      ]
                    : [
                        ["asc", "lowest first"],
                        ["desc", "highest first"],
                      ]
                }
                value={order.descending ? "desc" : "asc"}
                onChange={(v) =>
                  setS((cur) => ({ ...cur, order: { ...cur.order, descending: v === "desc" } }))
                }
              />
            )}
          </div>
          <div className="conds">
            Keep the first{" "}
            <Input
              type="text"
              aria-label="Limit"
              inputMode="numeric"
              value={s.limit}
              onChange={(e) => setS((cur) => ({ ...cur, limit: e.target.value }))}
            />{" "}
            titles
          </div>
          <div className="conds">
            Count plays from the last{" "}
            <Input
              type="text"
              aria-label="Plays from the last days"
              inputMode="numeric"
              value={s.playDays}
              onChange={(e) => setS((cur) => ({ ...cur, playDays: e.target.value }))}
            />{" "}
            days
          </div>
          <ErrorLine message={orderError} />
        </div>
        <p className="sub" hidden={!note}>
          {note}
        </p>
        <datalist id={ratings}>
          {[...MOVIE_RATINGS, ...TV_RATINGS].map((r) => (
            <option key={r} value={r} />
          ))}
        </datalist>
        <ErrorLine message={general} />
        {/* The rules are written online only. */}
        <FormEnd onClose={onClose} label="Save" disabled={!navigator.onLine} />
      </form>
    </Dialog>
  );
}
