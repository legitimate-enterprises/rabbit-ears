// The Favorite button of a title, list or song: outlined off, filled on.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { favoriteIds, setFavorite, type FavoriteKind } from "@rabbit-ears/core/favorites";
import { Icon, messageOf, toast } from "@rabbit-ears/web-ui";
import { useSession } from "../session";

/**
 * The Favorite toggle for item id. Given initial, as a list that read the profile's favorites
 * once does, it is ready at once; without it, it stays disabled until the profile's favorites
 * say which it is, and for good when they cannot be read.
 */
export function FavoriteStar({
  kind,
  id,
  initial,
}: {
  kind: FavoriteKind;
  id: string;
  initial?: boolean;
}) {
  const session = useSession();
  const qc = useQueryClient();
  const known = useQuery({
    queryKey: ["favorite-ids", kind],
    queryFn: () => favoriteIds(session, kind),
    enabled: initial === undefined,
  });
  const [set, setSet] = useState<boolean>();
  const on = set ?? initial ?? known.data?.has(id) ?? false;
  const ready = initial !== undefined || known.isSuccess;
  return (
    <button
      className="btn s star"
      type="button"
      aria-label="Favorite"
      title="Favorite"
      aria-pressed={on}
      disabled={!ready}
      onClick={async () => {
        try {
          await setFavorite(session, id, !on);
          setSet(!on);
          void qc.invalidateQueries({ queryKey: ["favorite-ids"] });
        } catch (x) {
          toast(messageOf(x));
        }
      }}
    >
      <Icon name="star" size={16} fill={on ? "currentColor" : "none"} />
    </button>
  );
}
