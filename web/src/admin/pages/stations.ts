import type { Schemas } from "../../api/client";
import type { Ctx } from "../app";
import { ok, paged } from "../../shared/api";
import { card, grid, householdPicker, saveSwitch } from "../common";
import { errorLine, h, sub, tag } from "../../shared/dom";
import { MOVIE_RATINGS, TV_RATINGS } from "../../api/client";
import { KIND, VIS } from "../../viewer/format";

type Station = Schemas["Station"];

export async function stations(ctx: Ctx): Promise<HTMLElement[]> {
  const { api } = ctx;
  const q = (offset: number) => ({ params: { query: { limit: 200, offset } } });
  const [list, accounts, households] = await Promise.all([
    paged((o) => ok(api.GET("/admin/stations", q(o)))),
    paged((o) => ok(api.GET("/accounts", q(o)))),
    paged((o) => ok(api.GET("/households", q(o)))),
  ]);
  const owner = new Map(accounts.map((a) => [a.id, a.name]));
  const household = new Map(households.map((x) => [x.id, x.name]));
  const caption = sub("");
  const count = () =>
    (caption.textContent = `${list.length} station${list.length === 1 ? "" : "s"} · ${
      list.filter((s) => s.visibility === "server").length
    } server wide`);
  count();
  const err = errorLine();
  const switchFor = (s: Station) => {
    const vis = h("span", tag(VIS[s.visibility], s.visibility === "server" ? "warn" : ""));
    const sw = saveSwitch(
      `Server wide: ${s.name}`,
      s.visibility === "server",
      err,
      async (serverWide) => {
        const out = await ok(
          api.PUT("/admin/stations/{stationId}/server-wide", {
            params: { path: { stationId: s.id } },
            body: { serverWide },
          }),
        );
        s.visibility = out.visibility;
        vis.replaceChildren(tag(VIS[s.visibility], s.visibility === "server" ? "warn" : ""));
        count();
      },
    );
    return { vis, sw };
  };
  const cells = new Map(list.map((s) => [s, switchFor(s)]));
  const rank = (s: Station) => {
    const i = [...MOVIE_RATINGS, ...TV_RATINGS].indexOf(s.rating as never);
    return s.rating ? i : -1;
  };
  const table = grid<Station>(
    [
      { name: "Station", cell: (s) => h("b", s.name) },
      { name: "Type", cell: (s) => KIND[s.kind] },
      { name: "Owner", cell: (s) => owner.get(s.ownerId) ?? "" },
      { name: "Household", cell: (s) => household.get(s.householdId) ?? "" },
      { name: "Rating", cell: (s) => s.rating ?? sub("None"), sort: rank },
      { name: "Visibility", cell: (s) => cells.get(s)!.vis },
      {
        name: "Server wide",
        cell: (s) => cells.get(s)!.sw,
        sort: (s) => (s.visibility === "server" ? 1 : 0),
      },
    ],
    list,
    "No stations yet.",
  );
  const { el: picker } = householdPicker(households, (id) =>
    table.only((s) => !id || s.householdId === id),
  );
  return [
    h("div.head", h("h1", "Stations"), caption, h("div.actions", ...(picker ? [picker] : []))),
    err,
    card("Every station", table.el),
  ];
}
