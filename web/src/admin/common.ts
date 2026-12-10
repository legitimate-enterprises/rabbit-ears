import { dialog, errorLine, h, showError, sub } from "../shared/dom";
import { ago, local } from "./format";

export const header = (title: string, caption: string, ...actions: HTMLElement[]) =>
  h("div.head", h("h1", title), sub(caption), h("div.actions", ...actions));

/**
 * A titled section: its title on the page, above a card holding the rest. A card holding a
 * table from table() or grid() shows beside its title how many rows it lists, kept current.
 */
export function card(title: string, ...kids: (Node | string | null)[]) {
  const count = h("span.count");
  const body = h("div.card", ...kids);
  const recount = () => {
    const has = body.querySelector("table.counted");
    count.textContent = has
      ? String(body.querySelectorAll("table.counted > tbody > tr:not(.none)").length)
      : "";
  };
  recount();
  new MutationObserver(recount).observe(body, { childList: true, subtree: true });
  return h("section.group", { "aria-label": title }, h("h2", title, count), body);
}

// Rounded down, so a bar reads 100% only once its work is done.
export const bar = (fraction: number) => {
  const pct = Math.floor(Math.min(1, Math.max(0, fraction)) * 100);
  return h(
    "div.bar",
    { role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": pct },
    h("i", { style: `width:${pct}%` }),
  );
};

export function table(cols: string[], rows: (Node | string | null)[][], empty: string) {
  if (!rows.length) return h("p.sub", empty);
  return h(
    "table.counted",
    h("thead", h("tr", ...cols.map((c) => h("th", c)))),
    h(
      "tbody",
      ...rows.map((r) =>
        h("tr", ...r.map((c, i) => h(i === r.length - 1 && cols[i] === "" ? "td.act" : "td", c))),
      ),
    ),
  );
}

/** A grid column: its cell, and the value it sorts by, else the cell's text. Named "" it holds actions. */
export type Col<T> = {
  name: string;
  cell: (r: T) => Node | string | null;
  sort?: (r: T) => string | number;
};

const compare = (a: string | number, b: string | number) =>
  typeof a === "number" && typeof b === "number"
    ? a - b
    : String(a).localeCompare(String(b), undefined, { numeric: true });

/** A grid's sort: the column index, -1 for none, and 1 or -1 for its direction. */
export type Order = { by: number; dir: number };

/**
 * A table sorted by a click on a column's header, again to reverse. only() narrows its rows.
 * A page that redraws its grid passes the same order each time to keep the sort chosen.
 */
export function grid<T>(
  cols: Col<T>[],
  items: T[],
  empty: string,
  order: Order = { by: -1, dir: 1 },
) {
  let only: (r: T) => boolean = () => true;
  const rows = items.map((r) => {
    const tds = cols.map((c) => h(c.name ? "td" : "td.act", c.cell(r)));
    return { r, tds, tr: h("tr", ...tds) };
  });
  const key = (x: (typeof rows)[number], i: number) =>
    cols[i].sort?.(x.r) ?? x.tds[i].textContent ?? "";
  const body = h("tbody");
  const heads = cols.map((c, i) =>
    h(
      "th",
      c.name
        ? h(
            "button.sort",
            {
              type: "button",
              onclick: () => {
                order.dir = order.by === i ? -order.dir : 1;
                order.by = i;
                render();
              },
            },
            c.name,
          )
        : null,
    ),
  );
  function render() {
    heads.forEach((th, i) => {
      if (cols[i].name)
        th.setAttribute(
          "aria-sort",
          i !== order.by ? "none" : order.dir > 0 ? "ascending" : "descending",
        );
    });
    const shown = rows.filter((x) => only(x.r));
    const { by, dir } = order;
    if (by >= 0) shown.sort((a, b) => dir * compare(key(a, by), key(b, by)));
    body.replaceChildren(
      ...shown.map((x) => x.tr),
      ...(shown.length
        ? []
        : [h("tr.none", h("td.sub", { colSpan: cols.length }, "None in this household."))]),
    );
  }
  render();
  const el = items.length
    ? h("div.scroll", h("table.grid.counted", h("thead", h("tr", ...heads)), body))
    : h("p.sub", empty);
  return {
    el,
    only(f: (r: T) => boolean) {
      only = f;
      render();
    },
  };
}

/** A date, with the full local time on hover. */
export const day = (iso?: string) =>
  iso
    ? h("time.sub", { dateTime: iso, title: local(iso) }, new Date(iso).toLocaleDateString())
    : sub("-");

/** "4d ago", with the full local time on hover. */
export const when = (iso?: string) =>
  h("time.sub", iso ? { dateTime: iso, title: local(iso) } : {}, ago(iso));

export const copy = (text: string) => navigator.clipboard?.writeText(text);

export const gauge = (
  name: string,
  value: string,
  unit: string,
  fraction: number,
  caption?: string,
) =>
  h(
    "section.card.gauge",
    { "aria-label": name },
    h("h2", name),
    h("div.num", value, h("small", unit)),
    bar(fraction),
    caption ? sub(caption) : null,
  );

export const setting = (label: string, caption: string | null, ...controls: (Node | null)[]) =>
  h("div.set", h("div.l", h("b", label), caption ? sub(caption) : null), ...controls);

/** A dialog form's Cancel and its submit button, labeled. */
export const formEnd = (close: () => void, label: string) =>
  h(
    "div.end",
    h("button.ib", { type: "button", onclick: close }, "Cancel"),
    h("button.ib.p", { type: "submit" }, label),
  );

/** A switch that saves each flip, and on a refusal flips back and shows why in err. */
export function saveSwitch(
  label: string,
  checked: boolean,
  err: HTMLElement,
  save: (on: boolean) => Promise<unknown>,
) {
  const sw = h("input", {
    type: "checkbox",
    role: "switch",
    "aria-label": label,
    checked,
    onchange: async () => {
      showError(err);
      try {
        await save(sw.checked);
      } catch (x) {
        sw.checked = !sw.checked;
        showError(err, (x as Error).message);
      }
    },
  }) as HTMLInputElement;
  return sw;
}

/**
 * A button, destructive unless danger is false, that asks in a dialog before acting, never with
 * window.confirm. run's message, if any, shows beside the button afterwards.
 */
export function confirming(
  label: string,
  question: string | Node,
  run: () => Promise<string | void>,
  danger = true,
) {
  const note = sub("");
  const err = errorLine();
  const ask = () => {
    showError(err);
    const yes = async () => {
      close();
      try {
        note.textContent = (await run()) ?? "";
      } catch (x) {
        showError(err, (x as Error).message);
      }
    };
    const { close } = dialog(
      "Are you sure?",
      typeof question === "string" ? h("p.sub", question) : question,
      h(
        "div.end",
        h("button.ib.p", { type: "button", onclick: () => close() }, "No"),
        h("button.ib", { type: "button", onclick: yes }, "Yes"),
      ),
    );
  };
  return h(
    "span.confirm",
    note,
    h(danger ? "button.ib.danger" : "button.ib", { type: "button", onclick: ask }, label),
    err,
  );
}

/** A side sheet: a dialog along the window's right edge. */
export function sheet(title: string) {
  const d = dialog(title);
  d.box.classList.add("sheet");
  return d;
}

/** A side sheet's destructive controls, pinned last, each beside what it does. */
export const dangers = (...rows: (HTMLElement | null)[]) => h("div.dangers", ...rows);

/**
 * The page-level household picker, "All households" first; pick runs with the chosen id, ""
 * for all. el is null on a server with one household, where there is nothing to pick.
 */
export function householdPicker(
  households: { id: string; name: string }[],
  pick: (id: string) => void,
) {
  const select = h(
    "select.in",
    { "aria-label": "Household", onchange: () => pick(select.value) },
    h("option", { value: "" }, "All households"),
    ...households.map((hh) => h("option", { value: hh.id }, hh.name)),
  ) as HTMLSelectElement;
  return {
    select,
    el: households.length > 1 ? h("label.visible", sub("Visible:"), select) : null,
  };
}
