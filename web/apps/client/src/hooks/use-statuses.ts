import { useSuspenseQuery } from "@tanstack/react-query";
import type { Schemas } from "@rabbit-ears/core";
import { statusesOf } from "@rabbit-ears/core/watched";
import { PROGRESSED } from "../live";
import { useSession } from "../session";

/**
 * The watch status of each of items, for their tiles' dots. Reads only the states their kinds
 * need, and again when watching or a container's progress changes.
 */
export function useStatuses(items: Pick<Schemas["Item"], "kind">[]) {
  const session = useSession();
  const shows = items.some((i) => i.kind === "show");
  const others = items.some((i) => i.kind !== "show");
  return useSuspenseQuery({
    queryKey: ["statuses", shows, others],
    queryFn: () => statusesOf(session, items),
    meta: { live: PROGRESSED },
  }).data;
}
