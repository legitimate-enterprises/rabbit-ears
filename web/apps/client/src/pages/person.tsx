// A person's page: the movies and shows they appear in.
import { useParams } from "react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ok } from "@rabbit-ears/core";
import { items, type Item } from "@rabbit-ears/core/data";
import { plural } from "@rabbit-ears/core/format";
import { statusesOf } from "@rabbit-ears/core/watched";
import { Art } from "@rabbit-ears/web-ui";
import { captionOf, Tile, WatchDot } from "../components/tile";
import { shownScope } from "../live";
import { useSession } from "../session";

export default function PersonPage() {
  const personId = useParams().id!;
  const session = useSession();
  const { data } = useSuspenseQuery({
    queryKey: ["person", personId],
    queryFn: async () => {
      const [p, list] = await Promise.all([
        ok(session.api.GET("/people/{personId}", { params: { path: { personId } } })),
        items(session.api, { personId }),
      ]);
      return { p, list, status: await statusesOf(session, list) };
    },
    meta: { watch: (d: { list: Item[] }) => shownScope(d.list) },
  });
  const { p, list, status } = data;
  return (
    <>
      <div className="titlerow personhead">
        <Art id={p.id} src={p.headshotUrl || undefined} kind="person" cls="face" />
        <h1>{p.name}</h1>
        <span className="sub">{plural(list.length, "title")}</span>
      </div>
      <section aria-label="Titles">
        <div className="grid">
          {list.map((i) => (
            <Tile
              key={i.id}
              item={i}
              caption={captionOf(i)}
              mark={<WatchDot status={status(i)} />}
            />
          ))}
        </div>
      </section>
    </>
  );
}
