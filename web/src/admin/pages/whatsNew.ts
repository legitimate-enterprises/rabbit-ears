import type { Ctx } from "../app";
import { card, header } from "../common";
import { h } from "../../shared/dom";
import { day, serverChangelog } from "../../shared/changelog";

export async function whatsNew(ctx: Ctx): Promise<HTMLElement[]> {
  return [
    header("What's new", `This server is ${ctx.health.version}`),
    ...(serverChangelog.length
      ? serverChangelog.map((e) =>
          card(day(e.date), h("ul.changes", ...e.changes.map((c) => h("li", c)))),
        )
      : [h("p.sub", "Nothing here yet.")]),
  ];
}
