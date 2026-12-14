// The Watched button of a details page: one title's, or a container's every title.
import { ok } from "@rabbit-ears/core";
import { markWatched, type WatchStatus } from "@rabbit-ears/core/watched";
import { useSession } from "../session";
import { WatchToggle } from "./youtube-parts";

/** Marks itemId watched, or unwatched once it is; a position is cleared either way. */
export function ItemWatchToggle({ itemId, status }: { itemId: string; status: WatchStatus }) {
  const { api, profile } = useSession();
  return (
    <WatchToggle
      status={status}
      onToggle={(watched) =>
        ok(
          api.PUT("/profiles/{profileId}/watch-state/{itemId}", {
            params: { path: { profileId: profile.id, itemId } },
            body: { watched, positionMs: 0 },
          }),
        )
      }
    />
  );
}

/** Marks every title under ids watched or unwatched: a show or season id marks its episodes. */
export function ContainerWatchToggle({ ids, status }: { ids: string[]; status: WatchStatus }) {
  const session = useSession();
  return <WatchToggle status={status} onToggle={(watched) => markWatched(session, ids, watched)} />;
}
