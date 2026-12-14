// An occasion's own page: every member the profile can see, under its name, washed in its
// colors when it has them.
import type { CSSProperties } from "react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useParams } from "react-router";
import { ApiError, ok } from "@rabbit-ears/core";
import { items } from "@rabbit-ears/core/data";
import { plural } from "@rabbit-ears/core/format";
import { washBackground } from "@rabbit-ears/core/wash";
import { BackLink, captionOf, Section, Tile, WatchDot } from "../components/tile";
import { useStatuses } from "../hooks/use-statuses";
import { useSession } from "../session";

export default function OccasionPage() {
  const occasionId = useParams().id!;
  const { api } = useSession();
  const { data } = useSuspenseQuery({
    queryKey: ["occasion", occasionId],
    queryFn: async () => {
      const [occasion, members] = await Promise.all([
        ok(api.GET("/occasions/{occasionId}", { params: { path: { occasionId } } })),
        items(api, { occasionId }),
      ]);
      // An admin may read one turned off; no viewer sees it.
      if (!occasion.active) throw new ApiError("Not found", 404, [], "not_found");
      return { occasion, members };
    },
    meta: { live: ["library"] },
  });
  const { occasion: o, members } = data;
  const status = useStatuses(members);
  const wash = washBackground(o.colors, o.wash);
  return (
    <>
      {wash ? (
        <div className="wash" aria-hidden="true" style={{ "--wash": wash } as CSSProperties} />
      ) : null}
      <BackLink to="/">Home</BackLink>
      <div className="titlerow">
        <h1>{o.name}</h1>
        <span className="sub">{plural(members.length, "title")}</span>
      </div>
      <Section label={o.name}>
        {members.length ? (
          <div className="grid">
            {members.map((i) => (
              <Tile
                key={i.id}
                item={i}
                caption={captionOf(i)}
                mark={<WatchDot status={status(i)} />}
              />
            ))}
          </div>
        ) : (
          <p className="sub">Nothing here for you yet.</p>
        )}
      </Section>
    </>
  );
}
