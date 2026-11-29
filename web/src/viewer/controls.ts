// A library list's control line: filter check tags that combine, one
// single-value pick (Genre or Channel) with its own menu, Clear, a Filter menu
// holding all of them for narrow widths, and Sort. Filters ride in the hash;
// the sort also persists per profile and list on this browser. The page
// redraws its list from the state on every change.
import { h } from "../shared/dom";
import type { Ctx } from "./data";
import { plural } from "./format";
import { toast } from "./handoff";
import { icon, menu, opt, rule } from "./ui";

export interface Spec {
  /** Names the list in the remembered sort's storage key. */
  list: string;
  /** Unwatched stays inline down to the narrowest fold; the others fold first. */
  toggles: [key: string, label: string][];
  pick?: { key: string; label: string; any: string; options: [value: string, label: string][] };
  /** Hash value and label of each sort, the default first. */
  sorts?: [value: string, label: string][];
}
export interface State {
  on: Set<string>;
  pick?: string;
  sort: string;
}

export const filtered = (s: State) => s.on.size > 0 || s.pick !== undefined;

/** "38 of 412 movies" while a filter is on, else "412 movies". */
export const counted = (s: State, n: number, total: number, noun: string) =>
  filtered(s) ? `${n.toLocaleString()} of ${plural(total, noun)}` : plural(total, noun);

export function controls(
  ctx: Ctx,
  spec: Spec,
  query: URLSearchParams,
  change: (s: State) => unknown,
  extra: (HTMLElement | null | undefined)[] = [],
) {
  const storeKey = `rabbit-ears.sort.${ctx.profile.id}.${spec.list}`;
  const isSort = (v: string | null) => (spec.sorts?.some(([o]) => o === v) ? v! : undefined);
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(storeKey);
  } catch {
    /* storage blocked: the default sort */
  }
  const asked = spec.pick && query.get(spec.pick.key);
  const s: State = {
    on: new Set(spec.toggles.map(([k]) => k).filter((k) => query.get(k) === "1")),
    pick: spec.pick?.options.some(([v]) => v === asked) ? asked! : undefined,
    sort: isSort(query.get("sort")) ?? isSort(stored) ?? spec.sorts?.[0][0] ?? "",
  };

  const keep = () => {
    const [path, q] = location.hash.split("?");
    const p = new URLSearchParams(q);
    for (const [k] of spec.toggles) {
      if (s.on.has(k)) p.set(k, "1");
      else p.delete(k);
    }
    if (spec.pick) {
      if (s.pick === undefined) p.delete(spec.pick.key);
      else p.set(spec.pick.key, s.pick);
    }
    if (spec.sorts) {
      if (s.sort === spec.sorts[0][0]) p.delete("sort");
      else p.set("sort", s.sort);
    }
    // How many rows a paged list showed is stale once what it lists changes.
    p.delete("shown");
    history.replaceState(null, "", p.size ? `${path}?${p}` : path);
  };
  // A redraw that fails to load says so, as a failed menu pick does.
  const changed = () => {
    keep();
    paint();
    void Promise.resolve(change(s)).catch((e: Error) => toast(e.message));
  };
  const flip = (k: string) => {
    if (!s.on.delete(k)) s.on.add(k);
    changed();
  };
  const pickName = () => spec.pick?.options.find(([v]) => v === s.pick)?.[1];

  const box = () => h("span.box", { "aria-hidden": "true" });
  const tags = spec.toggles.map(([k, label]) =>
    h(
      `button.tag${k === "unwatched" ? "" : ".lesser"}`,
      { type: "button", "data-k": k, onclick: () => flip(k) },
      box(),
      label,
    ),
  );
  const pickText = h("span");
  const pickBtn = h("button.tag.pk", { type: "button" }, box(), pickText, icon("down", 14));
  const pickWrap = spec.pick && menu(pickBtn, spec.pick.label, []);
  const badge = h("span.n");
  const filterBtn = h("button.qb.fbtn", { type: "button" }, icon("filter", 16), "Filter", badge);
  const filterWrap = menu(filterBtn, "Filter", []);
  filterWrap.classList.add("fbw");
  const reset = () => {
    s.on.clear();
    s.pick = undefined;
    changed();
  };
  const clear = h(
    "button.clr",
    {
      type: "button",
      onclick: () => {
        reset();
        // Clear hides itself; focus moves to the first control still shown.
        [...tags, pickBtn, filterBtn].find((e) => e.offsetParent)?.focus();
      },
    },
    "Clear",
  );
  const sortText = h("span.sv");
  const sortBtn = h(
    "button.qb.sortb",
    { type: "button" },
    icon("order", 16),
    h("span.sl", "Sort:"),
    sortText,
    h("span.cv", icon("down", 14)),
  );
  const sortWrap = spec.sorts && menu(sortBtn, "Sort", []);
  sortWrap?.classList.add("sortw");

  const menuOf = (w: HTMLElement) => w.querySelector<HTMLElement>("[role=menu]")!;
  const focusRow = (m: HTMLElement, k: string) =>
    [...m.querySelectorAll<HTMLElement>("[data-k]")].find((e) => e.dataset.k === k)?.focus();
  /** Rebuilds a menu's rows in place, keeping it open and the focus on the same row, else the first. */
  const fill = (m: HTMLElement, rows: (HTMLElement | false | undefined)[]) => {
    const was = m.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.k
      : undefined;
    m.replaceChildren(...rows.filter((r): r is HTMLElement => !!r));
    if (was === undefined) return;
    focusRow(m, was);
    if (!m.contains(document.activeElement))
      m.querySelector<HTMLElement>("[role^=menuitem]")?.focus();
  };
  /** A menu row; a kept row leaves its menu open. */
  const row = (k: string, label: string, run: () => void, checked?: boolean, kept = false) => {
    const r = opt(label, run, checked);
    r.dataset.k = k;
    if (kept) r.dataset.keep = "";
    return r;
  };
  const radio = (r: HTMLElement) => (r.setAttribute("role", "menuitemradio"), r);
  const pickRows = (inFilter: boolean) =>
    [[undefined, spec.pick!.any] as const, ...spec.pick!.options].map(([v, label]) =>
      radio(
        row(
          `p:${v ?? ""}`,
          label,
          () => {
            s.pick = v;
            sub = false;
            changed();
            if (inFilter) focusRow(menuOf(filterWrap), "pick");
            else pickBtn.focus();
          },
          s.pick === v,
          inFilter,
        ),
      ),
    );
  let sub = false;
  const filterRows = () => {
    if (sub) {
      const back = row(
        "back",
        spec.pick!.label,
        () => ((sub = false), paint(), focusRow(menuOf(filterWrap), "pick")),
        undefined,
        true,
      );
      back.prepend(icon("back", 14));
      return [back, ...pickRows(true)];
    }
    const pick =
      spec.pick &&
      row(
        "pick",
        spec.pick.label,
        () => (
          (sub = true),
          paint(),
          menuOf(filterWrap).querySelector<HTMLElement>("[role^=menuitem]")?.focus()
        ),
        undefined,
        true,
      );
    pick?.append(h("span.sub", pickName() ?? "Any"), icon("ahead", 14));
    return [
      h("div.cap", { role: "presentation" }, "Show"),
      ...spec.toggles.map(([k, label]) => row(`t:${k}`, label, () => flip(k), s.on.has(k), true)),
      pick && rule(),
      pick,
      filtered(s) && rule(),
      filtered(s) && row("clear", "Clear all", reset, undefined, true),
    ];
  };

  const paint = () => {
    for (const t of tags) t.setAttribute("aria-pressed", String(s.on.has(t.dataset.k!)));
    pickBtn.classList.toggle("on", s.pick !== undefined);
    pickText.textContent =
      s.pick === undefined ? (spec.pick?.label ?? "") : `${spec.pick!.label}: ${pickName()}`;
    const n = s.on.size + (s.pick === undefined ? 0 : 1);
    badge.textContent = n ? String(n) : "";
    filterBtn.setAttribute("aria-label", n ? `Filter, ${n} on` : "Filter");
    clear.hidden = !filtered(s);
    if (pickWrap) fill(menuOf(pickWrap), pickRows(false));
    fill(menuOf(filterWrap), filterRows());
    if (sortWrap) {
      const label = spec.sorts!.find(([v]) => v === s.sort)![1];
      sortText.textContent = label;
      sortBtn.setAttribute("aria-label", `Sort: ${label}`);
      fill(
        menuOf(sortWrap),
        spec.sorts!.map(([v, l]) =>
          radio(
            row(
              `s:${v}`,
              l,
              () => {
                s.sort = v;
                try {
                  localStorage.setItem(storeKey, v);
                } catch {
                  /* storage blocked: the hash alone keeps it */
                }
                changed();
                sortBtn.focus();
              },
              s.sort === v,
            ),
          ),
        ),
      );
    }
  };
  paint();
  const line = h(
    "div.ctl",
    h(
      "div.tb",
      h("div.fcs", { role: "group", "aria-label": "Filter" }, ...tags, pickWrap),
      filterWrap,
      clear,
      h("span.grow"),
      sortWrap,
      ...extra,
    ),
  );
  return { state: s, line };
}
