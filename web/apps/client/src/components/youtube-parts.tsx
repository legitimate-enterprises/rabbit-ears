// What the YouTube section is drawn from: video and channel tiles with their watch marks, a grid
// of videos read a page at a time, and the buttons of a channel's page.
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import {
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { ok, paged, type Api, type Schemas } from "@rabbit-ears/core";
import { artOf } from "@rabbit-ears/core/artwork";
import { resumeFraction } from "@rabbit-ears/core/data";
import { favoriteIds, favorites, setFavorite } from "@rabbit-ears/core/favorites";
import { plural, videoSub } from "@rabbit-ears/core/format";
import { watchStatus, type WatchStatus } from "@rabbit-ears/core/watched";
import { Art, Icon, messageOf, toast } from "@rabbit-ears/web-ui";
import { WATCHED } from "../live";
import { useSession } from "../session";
import { SelectList, SelectTile } from "./youtube-select";
import { keepInAddress } from "./youtube-controls";
import { WatchDot } from "./tile";

export type Video = Schemas["YouTubeVideo"];
export type Channel = Schemas["YouTubeChannel"];
export type Sort = Schemas["YouTubeVideoSort"];
export type VideoQuery = {
  channelId?: string;
  unwatched?: boolean;
  inProgress?: boolean;
  sort?: Sort;
};

const PAGE = 60;
const RING = "M12 4a8 8 0 1 0 0 16 8 8 0 1 0 0-16z";
const HALF = "M12 4a8 8 0 0 0 0 16z";

/** A full dot for unwatched, a half one for partial and a ring for watched. */
export function WatchIcon({ status, size = 16 }: { status: WatchStatus; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      fill={status === "unwatched" ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={RING} />
      {status === "partial" ? <path d={HALF} fill="currentColor" /> : null}
    </svg>
  );
}

/** The icon-only button that marks a page's item watched, or unwatched once it is; onToggle gets the target. */
export function WatchToggle({
  status,
  onToggle,
}: {
  status: WatchStatus;
  onToggle: (watched: boolean) => Promise<unknown>;
}) {
  const qc = useQueryClient();
  const label = status === "watched" ? "Mark as unwatched" : "Mark as watched";
  return (
    <button
      type="button"
      className="btn s mark"
      aria-label={label}
      title={label}
      onClick={async () => {
        try {
          await onToggle(status !== "watched");
          await qc.invalidateQueries();
        } catch (x) {
          toast(messageOf(x));
        }
      }}
    >
      <WatchIcon status={status} />
    </button>
  );
}

/** The Favorite toggle for item id: disabled until the profile's favorites say which it is. */
export function FavoriteStar({ kind, id }: { kind: Schemas["FavoriteKind"]; id: string }) {
  const session = useSession();
  const qc = useQueryClient();
  const all = useQuery({ queryKey: ["favorites", kind], queryFn: () => favorites(session, kind) });
  const on = !!all.data?.some((f) => f.itemId === id);
  return (
    <button
      type="button"
      className="btn s star"
      aria-label="Favorite"
      title="Favorite"
      aria-pressed={on}
      disabled={!all.data}
      onClick={async () => {
        try {
          await setFavorite(session, id, !on);
          await qc.invalidateQueries({ queryKey: ["favorites"] });
        } catch (x) {
          toast(messageOf(x));
        }
      }}
    >
      <Icon name="star" size={16} fill={on ? "currentColor" : "none"} />
    </button>
  );
}

/** A video's thumbnail with the unwatched dot and the progress of one in progress. */
export function VideoTile({ v, withChannel }: { v: Video; withChannel: boolean }) {
  const f = resumeFraction(v, v.durationMs);
  return (
    <SelectTile id={v.id} title={v.title}>
      {(select) => (
        <Link className="poster vid" to={`/video/${v.id}`} {...select}>
          <Art id={v.id} src={artOf(v.posterUrl)} kind="video" cls="v" exposed={f !== undefined}>
            <WatchDot status={watchStatus(v)} />
            {f === undefined ? null : (
              <div className="bar" role="img" aria-label={`${Math.round(f * 100)} percent watched`}>
                <div style={{ width: `${Math.min(100, Math.max(0, f * 100))}%` }} />
              </div>
            )}
          </Art>
          <b>{v.title}</b>
          <span className="sub">{videoSub(v, withChannel)}</span>
        </Link>
      )}
    </SelectTile>
  );
}

export const channelStatus = (c: Channel, started: boolean) =>
  watchStatus({ total: c.videoCount, watched: c.videoCount - c.unwatchedCount, started });

export function ChannelTile({ c, started }: { c: Channel; started: boolean }) {
  return (
    <SelectTile id={c.id} title={c.title}>
      {(select) => (
        <Link className="poster" to={`/channel/${c.id}`} {...select}>
          <Art id={c.id} src={artOf(c.posterUrl)} kind="channel" cls="sq round">
            <WatchDot status={channelStatus(c, started)} />
          </Art>
          <b>{c.title}</b>
          <span className="sub">{plural(c.videoCount, "video")}</span>
        </Link>
      )}
    </SelectTile>
  );
}

/** Every channel, by title or by latest video. */
export const channelsQuery = (api: Api, sort: Schemas["YouTubeChannelSort"] = "title") =>
  queryOptions({
    queryKey: ["youtube", "channels", sort],
    queryFn: () =>
      paged((offset) =>
        ok(api.GET("/youtube/channels", { params: { query: { sort, limit: 200, offset } } })),
      ),
    meta: { live: WATCHED },
  });

/** Ids of the channels with a video in progress; the channel API has no such count. */
export function useStartedChannels(enabled = true) {
  const { api } = useSession();
  return useQuery({
    queryKey: ["youtube", "started"],
    queryFn: async () =>
      new Set(
        (
          await paged((offset) =>
            ok(
              api.GET("/youtube/videos", {
                params: { query: { inProgress: true, limit: 200, offset } },
              }),
            ),
          )
        ).map((v) => v.channelId),
      ),
    enabled,
    meta: { live: WATCHED },
  });
}

const Empty = () => <p className="sub">No videos match.</p>;

/** Few videos are in progress or favorites, so all of them load. */
function AllVideos({ query, favorite }: { query: VideoQuery; favorite: boolean }) {
  const session = useSession();
  const { api } = session;
  const q = useQuery({
    queryKey: ["youtube", "videos", "all", query, favorite],
    queryFn: async () => {
      const [all, starred] = await Promise.all([
        paged((offset) =>
          ok(api.GET("/youtube/videos", { params: { query: { ...query, limit: 200, offset } } })),
        ),
        favorite ? favoriteIds(session, "video") : undefined,
      ]);
      return all.filter((v) => !starred || starred.has(v.id));
    },
    placeholderData: keepPreviousData,
    meta: { live: WATCHED },
  });
  useEffect(() => void (q.error && toast(messageOf(q.error))), [q.error]);
  if (!q.data) return q.error ? null : <p className="sub">Loading</p>;
  return (
    <div>
      {q.data.length ? (
        <SelectList className="grid vids">
          {q.data.map((v) => (
            <VideoTile key={v.id} v={v} withChannel />
          ))}
        </SelectList>
      ) : (
        <Empty />
      )}
    </div>
  );
}

/**
 * A grid of videos that reads a page at a time; Show more reads the next. A page that was
 * showing `shown` videos reads on until they are back.
 */
function PagedVideos({
  query,
  withChannel,
  shown,
}: {
  query: VideoQuery;
  withChannel: boolean;
  shown: number;
}) {
  const { api } = useSession();
  const q = useInfiniteQuery({
    queryKey: ["youtube", "videos", "paged", query],
    queryFn: ({ pageParam }) =>
      ok(
        api.GET("/youtube/videos", {
          params: { query: { ...query, limit: PAGE, offset: pageParam } },
        }),
      ),
    initialPageParam: 0,
    getNextPageParam: (p) => p.nextOffset,
    placeholderData: keepPreviousData,
    meta: { live: WATCHED },
  });
  const videos = q.data?.pages.flatMap((p) => p.items) ?? [];
  const { hasNextPage, isFetching, fetchNextPage } = q;
  // Only the first list read restores the rows a redraw was showing.
  const [first] = useState(() => JSON.stringify(query));
  const restoring = shown > 0 && JSON.stringify(query) === first;
  const loaded = videos.length;
  useEffect(() => {
    if (restoring && hasNextPage && !isFetching && loaded < shown) void fetchNextPage();
  }, [restoring, hasNextPage, isFetching, loaded, shown, fetchNextPage]);
  useEffect(() => void (q.error && toast(messageOf(q.error))), [q.error]);
  if (!q.data) return q.error ? null : <p className="sub">Loading</p>;
  return (
    <div>
      <SelectList className="grid vids">
        {videos.length ? (
          videos.map((v) => <VideoTile key={v.id} v={v} withChannel={withChannel} />)
        ) : (
          <Empty />
        )}
      </SelectList>
      <button
        type="button"
        className="btn s more"
        hidden={!hasNextPage}
        // Disabled while a page is read, so a second click cannot ask for the same offset.
        disabled={isFetching}
        onClick={() =>
          void fetchNextPage().then((r) => {
            // The count rides in the address without a history entry, so Back leaves as it would have.
            const n = r.data?.pages.flatMap((p) => p.items).length ?? 0;
            keepInAddress((p) => p.set("shown", String(n)));
          })
        }
      >
        Show more
      </button>
    </div>
  );
}

/** Videos per the query: all of them for a few in progress or favorites, else a page at a time. */
export function VideoList({
  query,
  withChannel,
  favorite = false,
  shown = 0,
}: {
  query: VideoQuery;
  withChannel: boolean;
  favorite?: boolean;
  shown?: number;
}) {
  return favorite || query.inProgress ? (
    <AllVideos query={query} favorite={favorite} />
  ) : (
    <PagedVideos query={query} withChannel={withChannel} shown={shown} />
  );
}

/** A labeled select that runs on with the value picked. */
export function Sel({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: string[];
  value: string;
  onChange: (v: string) => void;
}): ReactNode {
  return (
    <label className="sel">
      {label}
      <select className="in" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </label>
  );
}
