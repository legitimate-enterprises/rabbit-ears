// A title's page: a row per occasion in season that the title belongs to, of its other members,
// linked to the occasion's page. None when it has no others, and none at all when the server errs.
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { ok } from "@rabbit-ears/core";
import { today } from "@rabbit-ears/core/data";
import { statusesOf } from "@rabbit-ears/core/watched";
import { shownScope } from "../live";
import { useSession } from "../session";
import { captionOf, Tile, WatchDot } from "./tile";

export function OccasionRows({ itemId }: { itemId: string }) {
  const session = useSession();
  const { api, profile } = session;
  const rows = useQuery({
    queryKey: ["occasion-rows", itemId, today()],
    queryFn: async () => {
      try {
        const { items: active } = await ok(
          api.GET("/profiles/{profileId}/occasions", {
            params: { path: { profileId: profile.id }, query: { date: today(), itemId } },
          }),
        );
        const found = await Promise.all(
          active.map(async (o) => ({
            o,
            others: (
              await ok(api.GET("/items", { params: { query: { occasionId: o.id, limit: 15 } } }))
            ).items.filter((i) => i.id !== itemId),
          })),
        );
        const shown = found.filter((f) => f.others.length);
        const status = await statusesOf(
          session,
          shown.flatMap((f) => f.others),
        );
        return shown.map((f) => ({ ...f, status }));
      } catch {
        return [];
      }
    },
    meta: {
      live: ["library"],
      watch: (d: { others: { id: string; kind: string }[] }[]) =>
        shownScope(d.flatMap((f) => f.others)),
    },
  });
  return (rows.data ?? []).map(({ o, others, status }) => (
    <section aria-label={o.name} key={o.id}>
      <h2 className="sec">
        <Link to={`/occasion/${o.id}`}>{o.name}</Link>
      </h2>
      <div className="strip">
        {others.map((i) => (
          <Tile key={i.id} item={i} caption={captionOf(i)} mark={<WatchDot status={status(i)} />} />
        ))}
      </div>
    </section>
  ));
}
