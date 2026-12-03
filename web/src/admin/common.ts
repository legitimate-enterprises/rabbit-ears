import { dialog, errorLine, h, showError, sub } from "../shared/dom";
import { ago, local } from "./format";

export const header = (title: string, caption: string, ...actions: HTMLElement[]) =>
  h("div.head", h("h1", title), sub(caption), h("div.actions", ...actions));

export const card = (title: string, ...kids: (Node | string | null)[]) =>
  h("section.card", { "aria-label": title }, h("h2", title), ...kids);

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
    "table",
    h("thead", h("tr", ...cols.map((c) => h("th", c)))),
    h(
      "tbody",
      ...rows.map((r) =>
        h("tr", ...r.map((c, i) => h(i === r.length - 1 && cols[i] === "" ? "td.act" : "td", c))),
      ),
    ),
  );
}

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
  question: string,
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
      h("p.sub", question),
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
