// A library list's control line: filter check tags that combine, one or two single-value picks
// (Genre, For, Channel) with their own menus, Clear, a Filter menu holding all of them for
// narrow widths, and Sort. Filters ride in the address's query; the sort also persists per
// profile and list on this browser.
import { startTransition, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { useSearchParams } from "react-router";
import { Icon, Menu, MenuRule, messageOf, toast } from "@rabbit-ears/web-ui";

export interface Pick {
  key: string;
  label: string;
  any: string;
  options: [value: string, label: string][];
}
export interface Spec {
  /** Names the list in the remembered sort's storage key. */
  list: string;
  /** Unwatched stays inline down to the narrowest fold; the others fold first. */
  toggles: [key: string, label: string][];
  pick?: Pick;
  /** A second pick beside the first, such as For beside Genre. */
  pick2?: Pick;
  /** Query value and label of each sort, the default first. */
  sorts?: [value: string, label: string][];
}
export interface State {
  on: Set<string>;
  pick?: string;
  pick2?: string;
  sort: string;
}

export const filtered = (s: State) =>
  s.on.size > 0 || s.pick !== undefined || s.pick2 !== undefined;

const storeKey = (profileId: string, list: string) => `rabbit-ears.sort.${profileId}.${list}`;

function storedSort(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage blocked: the default sort
  }
}

/** The state an address's query asks for; a pick or sort the list does not offer is ignored. */
export function parseState(spec: Spec, query: URLSearchParams, stored: string | null): State {
  const isSort = (v: string | null) => (spec.sorts?.some(([o]) => o === v) ? v! : undefined);
  const askedIn = (p?: Pick) => {
    const asked = p && query.get(p.key);
    return p?.options.some(([v]) => v === asked) ? asked! : undefined;
  };
  return {
    on: new Set(spec.toggles.map(([k]) => k).filter((k) => query.get(k) === "1")),
    pick: askedIn(spec.pick),
    pick2: askedIn(spec.pick2),
    sort: isSort(query.get("sort")) ?? isSort(stored) ?? spec.sorts?.[0][0] ?? "",
  };
}

/** query with s written in: a default sort and a cleared filter leave no mark. */
export function writeQuery(spec: Spec, s: State, query: URLSearchParams) {
  const p = new URLSearchParams(query);
  for (const [k] of spec.toggles) {
    if (s.on.has(k)) p.set(k, "1");
    else p.delete(k);
  }
  for (const [def, v] of [
    [spec.pick, s.pick],
    [spec.pick2, s.pick2],
  ] as const) {
    if (!def) continue;
    if (v === undefined) p.delete(def.key);
    else p.set(def.key, v);
  }
  if (spec.sorts) {
    if (s.sort === spec.sorts[0][0]) p.delete("sort");
    else p.set("sort", s.sort);
  }
  // How many rows a paged list showed is stale once what it lists changes.
  p.delete("shown");
  return p;
}

/**
 * The list's filters and sort as the address and this browser hold them, and how to change
 * them. A change replaces the address in place, with no history entry and no new page, as the
 * list is the same one; state is what the controls show at once, and applied follows it as a
 * transition, which holds the list as it was while what the new picks need is loaded. upgrade
 * rewrites a query from an older address before it is read.
 */
export function useControls(
  spec: Spec,
  profileId: string,
  upgrade?: (query: URLSearchParams) => void,
) {
  const [params] = useSearchParams();
  const key = storeKey(profileId, spec.list);
  const [asked, setAsked] = useState(() => {
    const query = new URLSearchParams(params);
    upgrade?.(query);
    return parseState(spec, query, storedSort(key));
  });
  const [applied, setApplied] = useState(asked);
  // A pick the list no longer offers, as when its genre went, is dropped.
  const offered = (s: State) => parseState(spec, writeQuery(spec, s, new URLSearchParams()), null);
  const change = (patch: Partial<State>) => {
    const next = offered({ ...asked, ...patch });
    if (patch.sort !== undefined) {
      try {
        localStorage.setItem(key, patch.sort);
      } catch {
        /* storage blocked: the address alone keeps it */
      }
    }
    const url = new URL(location.href);
    const written = writeQuery(spec, next, url.searchParams);
    // An older address's marks leave with the first change.
    written.delete("kids");
    url.search = written.toString();
    history.replaceState(history.state, "", url);
    setAsked(next);
    startTransition(() => setApplied(next));
  };
  return { state: offered(asked), applied: offered(applied), change };
}

/** A menu row; a kept row leaves its menu open. A failed pick shows as a toast. */
export function Row({
  k,
  radio,
  checked,
  keep,
  onSelect,
  children,
}: {
  k: string;
  radio?: boolean;
  checked?: boolean;
  keep?: boolean;
  onSelect: () => unknown;
  children: ReactNode;
}) {
  const role = radio ? "menuitemradio" : checked === undefined ? "menuitem" : "menuitemcheckbox";
  return (
    <button
      type="button"
      className="opt"
      role={role}
      aria-checked={checked === undefined ? undefined : checked}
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
    </button>
  );
}

/** Gives el to a ref the menu's trigger props carry, beside the one this file keeps. */
function hand(ref: Ref<HTMLButtonElement>, el: HTMLButtonElement | null) {
  if (typeof ref === "function") ref(el);
  else if (ref) (ref as { current: HTMLButtonElement | null }).current = el;
}

const focusRow = (menu: string, k: string) =>
  setTimeout(() => document.querySelector<HTMLElement>(`${menu} [data-k="${k}"]`)?.focus());

const nameOf = (p: Pick, v: string | undefined) => p.options.find(([o]) => o === v)?.[1];

export function Controls({
  spec,
  state: s,
  change,
}: {
  spec: Spec;
  state: State;
  change: (patch: Partial<State>) => void;
}) {
  const picks = [
    spec.pick && { def: spec.pick, field: "pick" as const },
    spec.pick2 && { def: spec.pick2, field: "pick2" as const },
  ].filter((x) => !!x);
  const valueOf = (field: "pick" | "pick2") => s[field];
  const [sub, setSub] = useState<(typeof picks)[number]>();
  const buttons = useRef<Record<string, HTMLButtonElement | null>>({});
  const filterButton = useRef<HTMLButtonElement | null>(null);
  const sortButton = useRef<HTMLButtonElement | null>(null);

  const flip = (k: string) => {
    const on = new Set(s.on);
    if (!on.delete(k)) on.add(k);
    change({ on });
  };
  const n = s.on.size + picks.filter((p) => valueOf(p.field) !== undefined).length;
  const choices = (p: (typeof picks)[number], inFilter: boolean) =>
    [[undefined, p.def.any] as const, ...p.def.options].map(([v, label]) => (
      <Row
        key={v ?? ""}
        k={`p:${v ?? ""}`}
        radio
        checked={valueOf(p.field) === v}
        keep={inFilter}
        onSelect={() => {
          change({ [p.field]: v });
          setSub(undefined);
          if (inFilter) focusRow(".fbw", `pick:${p.def.key}`);
          else buttons.current[p.def.key]?.focus();
        }}
      >
        {label}
      </Row>
    ));
  const toFocus = (el: HTMLElement | null | undefined) => el?.focus();

  return (
    <div className="ctl">
      <div className="tb">
        <div className="fcs" role="group" aria-label="Filter">
          {spec.toggles.map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={k === "unwatched" ? "tag" : "tag lesser"}
              data-k={k}
              aria-pressed={s.on.has(k)}
              onClick={() => flip(k)}
            >
              <span className="box" aria-hidden="true" />
              {label}
            </button>
          ))}
          {picks.map((p) => (
            <Menu
              key={p.def.key}
              label={p.def.label}
              trigger={(t) => (
                <button
                  type="button"
                  className={`tag pk${valueOf(p.field) === undefined ? "" : " on"}`}
                  aria-haspopup={t["aria-haspopup"]}
                  aria-expanded={t["aria-expanded"]}
                  onClick={t.onClick}
                  ref={(el) => {
                    buttons.current[p.def.key] = el;
                    hand(t.ref, el);
                  }}
                >
                  <span className="box" aria-hidden="true" />
                  <span>
                    {valueOf(p.field) === undefined
                      ? p.def.label
                      : `${p.def.label}: ${nameOf(p.def, valueOf(p.field))}`}
                  </span>
                  <Icon name="down" size={14} />
                </button>
              )}
            >
              {choices(p, false)}
            </Menu>
          ))}
        </div>
        <Menu
          label="Filter"
          className="fbw"
          trigger={(t) => (
            <button
              type="button"
              className="qb fbtn"
              aria-label={n ? `Filter, ${n} on` : "Filter"}
              aria-haspopup={t["aria-haspopup"]}
              aria-expanded={t["aria-expanded"]}
              onClick={t.onClick}
              ref={(el) => {
                filterButton.current = el;
                hand(t.ref, el);
              }}
            >
              <Icon name="filter" size={16} />
              Filter
              <span className="n">{n ? String(n) : ""}</span>
            </button>
          )}
        >
          {sub ? (
            <>
              <Row
                k="back"
                keep
                onSelect={() => {
                  setSub(undefined);
                  focusRow(".fbw", `pick:${sub.def.key}`);
                }}
              >
                <Icon name="back" size={14} />
                {sub.def.label}
              </Row>
              {choices(sub, true)}
            </>
          ) : (
            <>
              <div className="cap" role="presentation">
                Show
              </div>
              {spec.toggles.map(([k, label]) => (
                <Row key={k} k={`t:${k}`} checked={s.on.has(k)} keep onSelect={() => flip(k)}>
                  {label}
                </Row>
              ))}
              {picks.length > 0 && <MenuRule />}
              {picks.map((p) => (
                <Row
                  key={p.def.key}
                  k={`pick:${p.def.key}`}
                  keep
                  onSelect={() => {
                    setSub(p);
                    focusRow(".fbw", "back");
                  }}
                >
                  {p.def.label}
                  <span className="sub">{nameOf(p.def, valueOf(p.field)) ?? "Any"}</span>
                  <Icon name="ahead" size={14} />
                </Row>
              ))}
              {filtered(s) && <MenuRule />}
              {filtered(s) && (
                <Row
                  k="clear"
                  keep
                  onSelect={() => change({ on: new Set(), pick: undefined, pick2: undefined })}
                >
                  Clear all
                </Row>
              )}
            </>
          )}
        </Menu>
        <button
          type="button"
          className="clr"
          hidden={!filtered(s)}
          onClick={() => {
            change({ on: new Set(), pick: undefined, pick2: undefined });
            // Clear hides itself; focus moves to the first control still shown.
            const shown = [...document.querySelectorAll<HTMLElement>(".ctl .tag, .ctl .fbtn")].find(
              (e) => e.offsetParent,
            );
            toFocus(shown);
          }}
        >
          Clear
        </button>
        <span className="grow" />
        {spec.sorts ? (
          <SortMenu
            sorts={spec.sorts}
            sort={s.sort}
            button={sortButton}
            onPick={(v) => {
              change({ sort: v });
              sortButton.current?.focus();
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

function SortMenu({
  sorts,
  sort,
  button,
  onPick,
}: {
  sorts: [string, string][];
  sort: string;
  button: RefObject<HTMLButtonElement | null>;
  onPick: (v: string) => void;
}) {
  const label = sorts.find(([v]) => v === sort)![1];
  return (
    <Menu
      label="Sort"
      className="sortw"
      trigger={(t) => (
        <button
          type="button"
          className="qb sortb"
          aria-label={`Sort: ${label}`}
          aria-haspopup={t["aria-haspopup"]}
          aria-expanded={t["aria-expanded"]}
          onClick={t.onClick}
          ref={(el: HTMLButtonElement | null) => {
            button.current = el;
            hand(t.ref, el);
          }}
        >
          <Icon name="order" size={16} />
          <span className="sl">Sort:</span>
          <span className="sv">{label}</span>
          <span className="cv">
            <Icon name="down" size={14} />
          </span>
        </button>
      )}
    >
      {sorts.map(([v, l]) => (
        <Row key={v} k={`s:${v}`} radio checked={sort === v} onSelect={() => onPick(v)}>
          {l}
        </Row>
      ))}
    </Menu>
  );
}
