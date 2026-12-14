// The Favorite star of an album, artist or song. Which items are starred is one read of the
// profile's favorites of a kind, kept in the query cache, so every star and every Favorites
// filter on the page agree.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { favoriteIds, setFavorite, type FavoriteKind } from "@rabbit-ears/core/favorites";
import { Icon, messageOf, toast } from "@rabbit-ears/web-ui";
import { useSession } from "../session";

type Ids = Set<string>;
const keyOf = (profileId: string, kind: FavoriteKind) => ["favorites", profileId, kind];

/** The ids the profile starred of kind, once read; failed when the read was refused. */
export function useStarred(kind: FavoriteKind, enabled = true) {
  const session = useSession();
  const q = useQuery({
    queryKey: keyOf(session.profile.id, kind),
    queryFn: (): Promise<Ids> => favoriteIds(session, kind),
    enabled,
  });
  return { ids: q.data, failed: q.isError };
}

/**
 * The Favorite toggle for item id, outlined off and filled on. It stays disabled until the
 * profile's favorites say which it is, and for good when they cannot be read; open keeps a
 * row's star usable, unstarred, in that case.
 */
export function FavoriteStar({
  kind,
  id,
  open = false,
}: {
  kind: FavoriteKind;
  id: string;
  open?: boolean;
}) {
  const session = useSession();
  const qc = useQueryClient();
  const { ids, failed } = useStarred(kind);
  const on = !!ids?.has(id);
  const flip = useMutation({
    mutationFn: () => setFavorite(session, id, !on),
    onSuccess: () =>
      qc.setQueryData<Ids>(keyOf(session.profile.id, kind), (was) => {
        const next = new Set(was);
        if (on) next.delete(id);
        else next.add(id);
        return next;
      }),
    onError: (x) => toast(messageOf(x)),
  });
  return (
    <button
      type="button"
      className="btn s star"
      aria-label="Favorite"
      title="Favorite"
      aria-pressed={on}
      disabled={!ids && !(open && failed)}
      onClick={() => flip.mutate()}
    >
      <Icon name="star" size={16} fill={on ? "currentColor" : "none"} />
    </button>
  );
}
