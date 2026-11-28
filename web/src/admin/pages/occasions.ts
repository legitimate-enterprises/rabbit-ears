import type { Schemas } from "../../api/client";
import type { Ctx } from "../api";
import { ok, paged } from "../api";
import { card, header, saveSwitch, table } from "../common";
import { errorLine, h, sub, tag } from "../dom";
import {
  anchorDate,
  describeWindow,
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

const fixedDay = (month: number, day: number) =>
  // A leap year, so February 29 reads as itself.
  new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric" }).format(
    new Date(2028, month - 1, day),
  );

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
    h("a.ib.p", { href: "#/occasions/new" }, "Add occasion"),
  );
  const todayOf = ({ o, s }: (typeof rows)[number]) =>
    !o.active
      ? sub("Off")
      : s.inSeason
        ? tag("In season", "ok")
        : sub(s.window ? `Starts ${shortDate(s.window.first, today)}` : noDate);
  const cells = (r: (typeof rows)[number]) => {
    const { o, count, s } = r;
    const date = anchorDate(o, year);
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
    return [
      h("b", o.name),
      o.dates !== undefined
        ? h(
            "span",
            date ? longDate(date) : noDate,
            sub(`Moves · ${o.dates.length} year${o.dates.length === 1 ? "" : "s"} of dates`),
          )
        : h("span", fixedDay(o.month!, o.day!), sub("Every year")),
      h(
        "span",
        describeWindow(o.daysBefore, o.daysAfter),
        sub(s.window ? range(s.window, today) : noDate),
      ),
      h("span.num", String(count)),
      now,
      sw,
      h("a.ib", { href: `#/occasions/${o.id}`, "aria-label": `Edit ${o.name}` }, "Edit"),
    ];
  };
  const body = rows.length
    ? table(["Name", "Dates", "Window", "Titles", "Today", "Active", ""], rows.map(cells), "")
    : undefined;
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
