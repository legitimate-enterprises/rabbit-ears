// A list's control line: filter check tags that combine, one single-value pick (Channel) with its
// own menu, Clear, a Filter menu holding all of them for narrow widths, and Sort. Filters ride in
// the address without a history entry; the sort also persists per profile and list on this
// browser. The page reads its list from the state.
import { useState } from "react";
import { Icon, Menu, MenuRule } from "@rabbit-ears/web-ui";
import { useSession } from "../session";
import { MenuRow } from "./menu-rows";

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
  /** Value and label of each sort, the default first. */
  sorts?: [value: string, label: string][];
}
export interface ControlState {
  on: ReadonlySet<string>;
  pick?: string;
  sort: string;
}

export const filtered = (s: ControlState) => s.on.size > 0 || s.pick !== undefined;

/** Puts the picks in the address, without a history entry, so Back leaves the page as it would have. */
export function keepInAddress(change: (p: URLSearchParams) => void) {
  const p = new URLSearchParams(location.search);
  change(p);
  history.replaceState(history.state, "", `${location.pathname}${p.size ? `?${p}` : ""}`);
}

/** The state a list starts in: its address, else the sort this profile last chose, else the defaults. */
export function useControlState(spec: Spec, query: URLSearchParams) {
  const { profile } = useSession();
  const storeKey = `rabbit-ears.sort.${profile.id}.${spec.list}`;
  const [state, setState] = useState<ControlState>(() => {
    const isSort = (v: string | null) => (spec.sorts?.some(([o]) => o === v) ? v! : undefined);
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(storeKey);
    } catch {
      /* storage blocked: the default sort */
    }
    const asked = spec.pick && query.get(spec.pick.key);
    return {
      on: new Set(spec.toggles.map(([k]) => k).filter((k) => query.get(k) === "1")),
      pick: spec.pick?.options.some(([v]) => v === asked) ? asked! : undefined,
      sort: isSort(query.get("sort")) ?? isSort(stored) ?? spec.sorts?.[0][0] ?? "",
    };
  });
  const set = (next: ControlState, sorted = false) => {
    setState(next);
    if (sorted)
      try {
        localStorage.setItem(storeKey, next.sort);
      } catch {
        /* storage blocked: the address alone keeps it */
      }
    keepInAddress((p) => {
      for (const [k] of spec.toggles) {
        if (next.on.has(k)) p.set(k, "1");
        else p.delete(k);
      }
      if (spec.pick) {
        if (next.pick === undefined) p.delete(spec.pick.key);
        else p.set(spec.pick.key, next.pick);
      }
      if (spec.sorts) {
        if (next.sort === spec.sorts[0][0]) p.delete("sort");
        else p.set("sort", next.sort);
      }
      // How many rows a paged list showed is stale once what it lists changes.
      p.delete("shown");
    });
  };
  return [state, set] as const;
}

export function Controls({
  spec,
  state: s,
  onChange,
}: {
  spec: Spec;
  state: ControlState;
  onChange: (next: ControlState, sorted?: boolean) => void;
}) {
  const [sub, setSub] = useState(false);
  const pick = spec.pick;
  const name = pick?.options.find(([v]) => v === s.pick)?.[1];
  const flip = (k: string) => {
    const on = new Set(s.on);
    if (!on.delete(k)) on.add(k);
    onChange({ ...s, on });
  };
  const reset = () => onChange({ ...s, on: new Set(), pick: undefined });
  const n = s.on.size + (s.pick === undefined ? 0 : 1);
  // There is one control line to a page.
  const focus = (sel: string) =>
    queueMicrotask(() => document.querySelector<HTMLElement>(`.ctl ${sel}`)?.focus());
  const pickRows = (inFilter: boolean) =>
    pick
      ? [[undefined, pick.any] as const, ...pick.options].map(([v, label]) => (
          <MenuRow
            key={v ?? ""}
            k={`p:${v ?? ""}`}
            radio
            checked={s.pick === v}
            keep={inFilter}
            onSelect={() => {
              setSub(false);
              onChange({ ...s, pick: v });
              focus(inFilter ? `[data-k="pick:${pick.key}"]` : "button.pk");
            }}
          >
            {label}
          </MenuRow>
        ))
      : [];
  const sortLabel = spec.sorts?.find(([v]) => v === s.sort)?.[1];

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
          {pick ? (
            <Menu
              label={pick.label}
              trigger={(p) => (
                <button
                  type="button"
                  className={`tag pk${s.pick === undefined ? "" : " on"}`}
                  {...p}
                >
                  <span className="box" aria-hidden="true" />
                  <span>{s.pick === undefined ? pick.label : `${pick.label}: ${name}`}</span>
                  <Icon name="down" size={14} />
                </button>
              )}
            >
              {pickRows(false)}
            </Menu>
          ) : null}
        </div>
        <Menu
          label="Filter"
          className="fbw"
          trigger={(p) => (
            <button
              type="button"
              className="qb fbtn"
              aria-label={n ? `Filter, ${n} on` : "Filter"}
              {...p}
            >
              <Icon name="filter" size={16} />
              Filter
              <span className="n">{n ? String(n) : ""}</span>
            </button>
          )}
        >
          {sub && pick ? (
            <>
              <MenuRow
                k="back"
                keep
                onSelect={() => {
                  setSub(false);
                  focus(`[data-k="pick:${pick.key}"]`);
                }}
                after={null}
              >
                <Icon name="back" size={14} />
                {pick.label}
              </MenuRow>
              {pickRows(true)}
            </>
          ) : (
            <>
              <div className="cap" role="presentation">
                Show
              </div>
              {spec.toggles.map(([k, label]) => (
                <MenuRow key={k} k={`t:${k}`} checked={s.on.has(k)} keep onSelect={() => flip(k)}>
                  {label}
                </MenuRow>
              ))}
              {pick ? <MenuRule /> : null}
              {pick ? (
                <MenuRow
                  k={`pick:${pick.key}`}
                  keep
                  onSelect={() => {
                    setSub(true);
                    focus('[role^="menuitem"]');
                  }}
                  after={
                    <>
                      <span className="sub">{name ?? "Any"}</span>
                      <Icon name="ahead" size={14} />
                    </>
                  }
                >
                  {pick.label}
                </MenuRow>
              ) : null}
              {filtered(s) ? <MenuRule /> : null}
              {filtered(s) ? (
                <MenuRow k="clear" keep onSelect={reset}>
                  Clear all
                </MenuRow>
              ) : null}
            </>
          )}
        </Menu>
        <button
          type="button"
          className="clr"
          hidden={!filtered(s)}
          onClick={() => {
            reset();
            // Clear hides itself; focus moves to the first control still shown.
            focus(".tag, .fbtn");
          }}
        >
          Clear
        </button>
        <span className="grow" />
        {spec.sorts ? (
          <Menu
            label="Sort"
            className="sortw"
            trigger={(p) => (
              <button type="button" className="qb sortb" aria-label={`Sort: ${sortLabel}`} {...p}>
                <Icon name="order" size={16} />
                <span className="sl">Sort:</span>
                <span className="sv">{sortLabel}</span>
                <span className="cv">
                  <Icon name="down" size={14} />
                </span>
              </button>
            )}
          >
            {spec.sorts.map(([v, l]) => (
              <MenuRow
                key={v}
                k={`s:${v}`}
                radio
                checked={s.sort === v}
                onSelect={() => {
                  onChange({ ...s, sort: v }, true);
                  focus("button.sortb");
                }}
              >
                {l}
              </MenuRow>
            ))}
          </Menu>
        ) : null}
      </div>
    </div>
  );
}
