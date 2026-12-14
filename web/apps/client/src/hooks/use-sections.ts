import { useQuery } from "@tanstack/react-query";
import { ok, paged } from "@rabbit-ears/core";
import { rememberedSections, rememberSections, visibleSections } from "../device";
import { useSession } from "../session";

/**
 * The sections of the top navigation the server has libraries for: this browser's last answer
 * until the server's arrives, and again when asking fails. A scan's library event asks again.
 */
export function useSections(): Set<string> {
  const { api } = useSession();
  const { data } = useQuery({
    queryKey: ["sections"],
    queryFn: async () => {
      const libraries = await paged((offset) =>
        ok(api.GET("/libraries", { params: { query: { limit: 200, offset } } })),
      );
      const kinds: string[] = libraries.map((l) => l.kind);
      rememberSections(kinds);
      return visibleSections(kinds);
    },
    placeholderData: rememberedSections,
    meta: { live: ["library"] },
  });
  return data ?? rememberedSections();
}
