// A library list's control line: filter check tags that combine, single-value picks (Genre)
// with their own menus, Clear, a Filter menu holding all of them for narrow widths, and Sort.
// Filters ride in the address; the sort also persists per profile and list on this browser.
import { useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { Icon, Menu, MenuRule } from "@rabbit-ears/web-ui";
import { useSession } from "../session";

export interface Pick {
  key: string;
  label: string;
  any: string;
  options: [value: string, label: string][];
}
export interface Spec {
  /** Names the list in the remembered sort's storage key. */
  list: string;
  toggles: [key: string, label: string][];
  pick?: Pick;
  /** Hash value and label of each sort, the default first. */
  sorts?: [value: string, label: string][];
}
export interface State {
  on: Set<string>;
  pick?: string;
  sort: string;
}

export const filtered = (s: State) => s.on.size > 0 || s.pick !== undefined;

/** The state of the list's controls, read from the address and written back to it. */
export function useFilters(spec: Spec) {
  const { profile } = useSession();
  const [params, setParams] = useSearchParams();
  const storeKey = `rabbit-ears.sort.${profile.id}.${spec.list}`;
  const isSort = (v: string | null) => (spec.sorts?.some(([o]) => o === v) ? v! : undefined);
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(storeKey);
  } catch {
    /* storage blocked: the default sort */
  }
  const asked = spec.pick && params.get(spec.pick.key);
  const state: State = {
    on: new Set(spec.toggles.map(([k]) => k).filter((k) => params.get(k) === "1")),
    pick: spec.pick?.options.some(([v]) => v === asked) ? asked! : undefined,
    sort: isSort(params.get("sort")) ?? isSort(stored) ?? spec.sorts?.[0][0] ?? "",
  };
  const write = (change: (p: URLSearchParams) => void) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        change(next);
        return next;
      },
      { replace: true },
    );
  const setPick = (v?: string) =>
    write((p) => (v === undefined ? p.delete(spec.pick!.key) : p.set(spec.pick!.key, v)));
  return {
    state,
    flip: (k: string) => write((p) => (state.on.has(k) ? p.delete(k) : p.set(k, "1"))),
    setPick,
    setSort: (v: string) => {
      try {
        localStorage.setItem(storeKey, v);
      } catch {
        /* storage blocked: the address alone keeps it */
      }
      write((p) => (v === spec.sorts![0][0] ? p.delete("sort") : p.set("sort", v)));
    },
    reset: () =>
      write((p) => {
        for (const [k] of spec.toggles) p.delete(k);
        if (spec.pick) p.delete(spec.pick.key);
      }),
  };
}

type Filters = ReturnType<typeof useFilters>;

const Row = ({
  k,
  checked,
  radio,
  keep,
  onSelect,
  children,
}: {
  k: string;
  checked?: boolean;
  radio?: boolean;
  keep?: boolean;
  onSelect: () => void;
  children: ReactNode;
}) => (
  <button
    type="button"
    className="opt"
    data-k={k}
    data-keep={keep ? "" : undefined}
    role={checked === undefined ? "menuitem" : radio ? "menuitemradio" : "menuitemcheckbox"}
    aria-checked={checked}
    onClick={onSelect}
  >
    {checked === undefined ? null : (
      <span className="chk">{checked ? <Icon name="check" size={14} /> : null}</span>
    )}
    <span className="grow">{children}</span>
  </button>
);

/** The control line of a list; the page reads the state to redraw. */
export function FilterLine({ spec, filters }: { spec: Spec; filters: Filters }) {
  const { state: s, flip, setPick, setSort, reset } = filters;
  const focus = (selector: string) =>
    queueMicrotask(() => document.querySelector<HTMLElement>(`.ctl ${selector}`)?.focus());
  // Inside the Filter menu, the pick whose options replace its rows.
  const [sub, setSub] = useState(false);
  const pick = spec.pick;
  const nameOf = pick?.options.find(([v]) => v === s.pick)?.[1];
  const n = s.on.size + (s.pick !== undefined ? 1 : 0);
  const focusKey = (k: string) => focus(`.fbw [data-k="${k}"]`);

  const pickRows = (inFilter: boolean) =>
    [[undefined, pick!.any] as const, ...pick!.options].map(([v, label]) => (
      <Row
        key={v ?? ""}
        k={`p:${v ?? ""}`}
        radio
        keep={inFilter}
        checked={s.pick === v}
        onSelect={() => {
          setPick(v);
          if (inFilter) {
            setSub(false);
            focusKey(`pick:${pick!.key}`);
          } else focus(".pk");
        }}
      >
        {label}
      </Row>
    ));

  return (
    <div className="ctl">
      <div className="tb">
        <div className="fcs" role="group" aria-label="Filter">
          {spec.toggles.map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={`tag${k === "unwatched" ? "" : " lesser"}`}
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
                  {...p}
                  type="button"
                  className={`tag pk${s.pick !== undefined ? " on" : ""}`}
                >
                  <span className="box" aria-hidden="true" />
                  <span>{s.pick === undefined ? pick.label : `${pick.label}: ${nameOf}`}</span>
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
              {...p}
              type="button"
              className="qb fbtn"
              aria-label={n ? `Filter, ${n} on` : "Filter"}
              onClick={() => {
                setSub(false);
                p.onClick();
              }}
            >
              <Icon name="filter" size={16} />
              Filter
              <span className="n">{n ? String(n) : ""}</span>
            </button>
          )}
        >
          {sub && pick ? (
            <>
              <Row
                k="back"
                keep
                onSelect={() => {
                  setSub(false);
                  focusKey(`pick:${pick.key}`);
                }}
              >
                <Icon name="back" size={14} />
                {pick.label}
              </Row>
              {pickRows(true)}
            </>
          ) : (
            <>
              <div className="cap" role="presentation">
                Show
              </div>
              {spec.toggles.map(([k, label]) => (
                <Row key={k} k={`t:${k}`} keep checked={s.on.has(k)} onSelect={() => flip(k)}>
                  {label}
                </Row>
              ))}
              {pick ? <MenuRule /> : null}
              {pick ? (
                <Row
                  k={`pick:${pick.key}`}
                  keep
                  onSelect={() => {
                    setSub(true);
                    focusKey("p:");
                  }}
                >
                  {pick.label}
                  <span className="sub">{nameOf ?? "Any"}</span>
                  <Icon name="ahead" size={14} />
                </Row>
              ) : null}
              {filtered(s) ? <MenuRule /> : null}
              {filtered(s) ? (
                <Row k="clear" keep onSelect={reset}>
                  Clear all
                </Row>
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
            queueMicrotask(() =>
              [...document.querySelectorAll<HTMLElement>(".ctl .tag, .ctl .fbtn")]
                .find((e) => e.offsetParent)
                ?.focus(),
            );
          }}
        >
          Clear
        </button>
        <span className="grow" />
        {spec.sorts ? (
          <Menu
            label="Sort"
            className="sortw"
            trigger={(p) => {
              const label = spec.sorts!.find(([v]) => v === s.sort)![1];
              return (
                <button {...p} type="button" className="qb sortb" aria-label={`Sort: ${label}`}>
                  <Icon name="order" size={16} />
                  <span className="sl">Sort:</span>
                  <span className="sv">{label}</span>
                  <span className="cv">
                    <Icon name="down" size={14} />
                  </span>
                </button>
              );
            }}
          >
            {spec.sorts.map(([v, l]) => (
              <Row
                key={v}
                k={`s:${v}`}
                radio
                checked={s.sort === v}
                onSelect={() => {
                  setSort(v);
                  focus(".sortb");
                }}
              >
                {l}
              </Row>
            ))}
          </Menu>
        ) : null}
      </div>
    </div>
  );
}
