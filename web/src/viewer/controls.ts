// A library list's control line: filter check tags that combine, one
// single-value pick (Genre or Channel) with its own menu, Clear, a Filter menu
// holding all of them for narrow widths, and Sort. Filters ride in the hash;
// the sort also persists per profile and list on this browser. The page
// redraws its list from the state on every change.
import { h } from "../shared/dom";
import type { Ctx } from "./data";
import { toast } from "./handoff";
import { icon, menu, opt, rule } from "./ui";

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
  /** Hash value and label of each sort, the default first. */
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

export function controls(
  ctx: Ctx,
  spec: Spec,
  query: URLSearchParams,
  change: (s: State) => unknown,
) {
  const storeKey = `rabbit-ears.sort.${ctx.profile.id}.${spec.list}`;
  const isSort = (v: string | null) => (spec.sorts?.some(([o]) => o === v) ? v! : undefined);
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(storeKey);
  } catch {
    /* storage blocked: the default sort */
  }
  const askedIn = (p?: Pick) => {
    const asked = p && query.get(p.key);
    return p?.options.some(([v]) => v === asked) ? asked! : undefined;
  };
  const s: State = {
    on: new Set(spec.toggles.map(([k]) => k).filter((k) => query.get(k) === "1")),
    pick: askedIn(spec.pick),
    pick2: askedIn(spec.pick2),
    sort: isSort(query.get("sort")) ?? isSort(stored) ?? spec.sorts?.[0][0] ?? "",
  };

  const keep = () => {
    const [path, q] = location.hash.split("?");
    const p = new URLSearchParams(q);
    for (const [k] of spec.toggles) {
      if (s.on.has(k)) p.set(k, "1");
      else p.delete(k);
    }
    for (const { def, get } of picks) {
      const v = get();
      if (v === undefined) p.delete(def.key);
      else p.set(def.key, v);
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
  // Each pick reads and writes its own field of the state.
  const picks = (
    [
      spec.pick && { def: spec.pick, get: () => s.pick, set: (v?: string) => (s.pick = v) },
      spec.pick2 && { def: spec.pick2, get: () => s.pick2, set: (v?: string) => (s.pick2 = v) },
    ] as const
  ).filter((x) => !!x);
  const nameOf = ({ def, get }: (typeof picks)[number]) =>
    def.options.find(([v]) => v === get())?.[1];

  const box = () => h("span.box", { "aria-hidden": "true" });
  const tags = spec.toggles.map(([k, label]) =>
    h(
      `button.tag${k === "unwatched" ? "" : ".lesser"}`,
      { type: "button", "data-k": k, onclick: () => flip(k) },
      box(),
      label,
    ),
  );
  const parts = picks.map((p) => {
    const text = h("span");
    const btn = h("button.tag.pk", { type: "button" }, box(), text, icon("down", 14));
    return { ...p, text, btn, wrap: menu(btn, p.def.label, []) };
  });
  const badge = h("span.n");
  const filterBtn = h("button.qb.fbtn", { type: "button" }, icon("filter", 16), "Filter", badge);
  const filterWrap = menu(filterBtn, "Filter", []);
  filterWrap.classList.add("fbw");
  const reset = () => {
    s.on.clear();
    for (const p of picks) p.set(undefined);
    changed();
  };
  const clear = h(
    "button.clr",
    {
      type: "button",
      onclick: () => {
        reset();
        // Clear hides itself; focus moves to the first control still shown.
        [...tags, ...parts.map((p) => p.btn), filterBtn].find((e) => e.offsetParent)?.focus();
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
  type Part = (typeof parts)[number];
  const pickRows = (part: Part, inFilter: boolean) =>
    [[undefined, part.def.any] as const, ...part.def.options].map(([v, label]) =>
      radio(
        row(
          `p:${v ?? ""}`,
          label,
          () => {
            part.set(v);
            sub = undefined;
            changed();
            if (inFilter) focusRow(menuOf(filterWrap), `pick:${part.def.key}`);
            else part.btn.focus();
          },
          part.get() === v,
          inFilter,
        ),
      ),
    );
  let sub: Part | undefined;
  const filterRows = () => {
    if (sub) {
      const open = sub;
      const back = row(
        "back",
        open.def.label,
        () => ((sub = undefined), paint(), focusRow(menuOf(filterWrap), `pick:${open.def.key}`)),
        undefined,
        true,
      );
      back.prepend(icon("back", 14));
      return [back, ...pickRows(open, true)];
    }
    const pickRowsOf = parts.map((part) => {
      const r = row(
        `pick:${part.def.key}`,
        part.def.label,
        () => (
          (sub = part),
          paint(),
          menuOf(filterWrap).querySelector<HTMLElement>("[role^=menuitem]")?.focus()
        ),
        undefined,
        true,
      );
      r.append(h("span.sub", nameOf(part) ?? "Any"), icon("ahead", 14));
      return r;
    });
    return [
      h("div.cap", { role: "presentation" }, "Show"),
      ...spec.toggles.map(([k, label]) => row(`t:${k}`, label, () => flip(k), s.on.has(k), true)),
      pickRowsOf.length > 0 && rule(),
      ...pickRowsOf,
      filtered(s) && rule(),
      filtered(s) && row("clear", "Clear all", reset, undefined, true),
    ];
  };

  const paint = () => {
    for (const t of tags) t.setAttribute("aria-pressed", String(s.on.has(t.dataset.k!)));
    for (const part of parts) {
      part.btn.classList.toggle("on", part.get() !== undefined);
      part.text.textContent =
        part.get() === undefined ? part.def.label : `${part.def.label}: ${nameOf(part)}`;
      fill(menuOf(part.wrap), pickRows(part, false));
    }
    const n = s.on.size + parts.filter((p) => p.get() !== undefined).length;
    badge.textContent = n ? String(n) : "";
    filterBtn.setAttribute("aria-label", n ? `Filter, ${n} on` : "Filter");
    clear.hidden = !filtered(s);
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
      h("div.fcs", { role: "group", "aria-label": "Filter" }, ...tags, ...parts.map((p) => p.wrap)),
      filterWrap,
      clear,
      h("span.grow"),
      sortWrap,
    ),
  );
  return { state: s, line };
}
