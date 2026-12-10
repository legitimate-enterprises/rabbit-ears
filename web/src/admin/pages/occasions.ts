import type { Schemas } from "../../api/client";
import type { Ctx } from "../app";
import { ok, paged } from "../../shared/api";
import { card, grid, header, saveSwitch, type Col } from "../common";
import { errorLine, h, sub, tag } from "../../shared/dom";
import {
  describeWindow,
  far,
  longDate,
  range,
  season,
  shortDate,
  startOfDay,
} from "../occasionDates";
import { members, occasionEdit } from "./occasionEdit";

export async function occasions(ctx: Ctx): Promise<HTMLElement[]> {
  const [which] = ctx.path;
  if (which === undefined) return list(ctx);
  if (which === "new") return occasionEdit(ctx);
  return occasionEdit(ctx, which);
}

/** What a replace takes from an occasion as it is, with active as given. */
export const inputOf = (o: Schemas["Occasion"], active: boolean) => ({
  name: o.name,
  ...(o.dates ? { dates: o.dates } : { month: o.month, day: o.day }),
  daysBefore: o.daysBefore,
  daysAfter: o.daysAfter,
  keywordIds: o.keywordIds,
  active,
});

async function list(ctx: Ctx): Promise<HTMLElement[]> {
  const { api } = ctx;
  const all = await paged((offset) =>
    ok(api.GET("/occasions", { params: { query: { limit: 200, offset } } })),
  );
  // The server sends no member total, so each occasion's titles are counted by reading them.
  const counts = await Promise.all(all.map((o) => members(api, o.id).then((m) => m.length)));
  const today = startOfDay(new Date());
  const year = today.getFullYear();
  const rows = all
    .map((o, i) => ({ o, count: counts[i], s: season(o, today) }))
    .sort(
      (a, b) =>
        Number(b.o.active && b.s.inSeason) - Number(a.o.active && a.s.inSeason) ||
        (a.s.window?.first.getTime() ?? Infinity) - (b.s.window?.first.getTime() ?? Infinity) ||
        a.o.name.localeCompare(b.o.name),
    );
  const noDate = `No date for ${year}`;
  const err = errorLine();
  const caption = () => {
    const shown = rows.filter((r) => r.o.active && r.s.inSeason).length;
    return `${all.length} occasion${all.length === 1 ? "" : "s"} · ${shown} in season today, ${longDate(today)}`;
  };
  const head = header(
    "Occasions",
    caption(),
    h("a.ib.p", { href: "#/admin/occasions/new" }, "Add occasion"),
  );
  const todayOf = ({ o, s }: (typeof rows)[number]) =>
    !o.active
      ? sub("Off")
      : s.inSeason
        ? tag("In season", "ok")
        : sub(s.window ? `Starts ${shortDate(s.window.first, today)}` : noDate);
  type Row = (typeof rows)[number];
  const mk = (r: Row) => {
    const { o, count, s } = r;
    const now = h("span", todayOf(r));
    const sw = saveSwitch(`${o.name} active`, o.active, err, async (on) => {
      const out = await ok(
        api.PUT("/occasions/{occasionId}", {
          params: { path: { occasionId: o.id } },
          body: inputOf(o, on),
        }),
      );
      Object.assign(o, out);
      sw.closest("tr")?.classList.toggle("off", !o.active);
      now.replaceChildren(todayOf(r));
      head.querySelector(".sub")!.textContent = caption();
    });
    return { now, sw, count, o, s };
  };
  const built = new Map(rows.map((r) => [r, mk(r)]));
  // Missing values sort last when ascending.
  const NONE = 1e15;
  const cols: Col<Row>[] = [
    {
      name: "Name",
      cell: ({ o }) =>
        h(
          "span.named",
          h("span.swatches", ...(o.colors ?? []).map((c) => h("i", { style: `background:${c}` }))),
          h("b", o.name),
        ),
      sort: (r) => r.o.name,
    },
    {
      name: "When",
      cell: ({ o, s }) =>
        s.window
          ? h(
              "span",
              `${longDate(s.window.anchor, far(s.window.anchor, today))} (${describeWindow(o.daysBefore, o.daysAfter)})`,
              sub(range(s.window, today)),
            )
          : h("span", noDate),
      sort: (r) => r.s.window?.anchor.getTime() ?? NONE,
    },
    { name: "Titles", cell: (r) => h("span.num", String(r.count)), sort: (r) => r.count },
    {
      name: "Today",
      cell: (r) => built.get(r)!.now,
      sort: (r) =>
        !r.o.active ? 2 * NONE : r.s.inSeason ? -1 : (r.s.window?.first.getTime() ?? NONE),
    },
    { name: "Active", cell: (r) => built.get(r)!.sw, sort: (r) => Number(r.o.active) },
    {
      name: "",
      cell: ({ o }) =>
        h("a.ib", { href: `#/admin/occasions/${o.id}`, "aria-label": `Edit ${o.name}` }, "Edit"),
    },
  ];
  const body = rows.length ? grid(cols, rows, "").el : undefined;
  body
    ?.querySelectorAll("tbody tr")
    .forEach((tr, i) => tr.classList.toggle("off", !rows[i].o.active));
  return [
    head,
    body
      ? card("Every occasion", body, err)
      : card(
          "No occasions yet.",
          h("p.sub", "Add one to show seasonal titles on Home while it is in season."),
        ),
  ];
}
