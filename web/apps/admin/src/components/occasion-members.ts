// What the Occasions list and an occasion's editor both read and send.
import { ok, paged, type Api, type Schemas } from "@rabbit-ears/core";

/** Every member of an occasion, by title. */
export const members = (api: Api, occasionId: string) =>
  paged((offset) =>
    ok(
      api.GET("/occasions/{occasionId}/members", {
        params: { path: { occasionId }, query: { limit: 200, offset } },
      }),
    ),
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
