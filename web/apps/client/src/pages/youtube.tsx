// The YouTube section: Videos, Channels, Playlists and Stations behind view tabs. Its lists
// filter and sort on the server, but for Favorites; the picks ride in the address. A kid sees
// the channels the server lets them.
import { Link, useSearchParams } from "react-router";
import { keepPreviousData, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { StationTiles } from "../components/station-tile";
import { Controls, useControls, type Spec } from "../components/controls";
import {
  ChannelTile,
  channelsQuery,
  useStartedChannels,
  VideoList,
  type Sort,
  type VideoQuery,
} from "../components/youtube-parts";
import { SelectList, SelectionScope } from "../components/youtube-select";
import { useSession } from "../session";
import { PlaylistsView, usePlaylistsShown } from "../components/playlist-tiles";

const SORTS: Record<string, Sort> = {
  Newest: "newest",
  Oldest: "oldest",
  Title: "title",
  Channel: "channel",
  Length: "length",
};

const VIEWS = {
  videos: "Videos",
  channels: "Channels",
  playlists: "Playlists",
  stations: "Stations",
};
type View = keyof typeof VIEWS;

function Lists({ videos }: { videos: boolean }) {
  const { api, me, profile } = useSession();
  const [query] = useSearchParams();
  const channels = useSuspenseQuery(channelsQuery(api)).data;
  const spec: Spec = videos
    ? {
        list: "videos",
        toggles: [
          ["unwatched", "Unwatched"],
          ["inProgress", "In progress"],
          ["favorites", "Favorites"],
        ],
        pick: {
          key: "channel",
          label: "Channel",
          any: "Any channel",
          options: channels.map((c) => [c.id, c.title]),
        },
        sorts: [
          ...Object.entries(SORTS).map(([l, v]) => [v, l] as [string, string]),
          ["played", "Recently played"],
        ],
      }
    : {
        list: "channels",
        toggles: [["unwatched", "Unwatched"]],
        sorts: [
          ["title", "Title"],
          ["latest", "Latest video"],
        ],
      };
  const { state, applied, change } = useControls(spec, profile.id);
  if (!channels.length)
    return (
      <p className="sub">
        {me.account.isAdmin
          ? "Nothing here yet. Add a library in the admin console"
          : "Nothing here yet."}
      </p>
    );
  const unwatched = applied.on.has("unwatched");
  return (
    <>
      <Controls spec={spec} state={state} change={change} />
      <SelectionScope kind={videos ? "video" : "channel"}>
        {videos ? (
          <VideoList
            query={
              {
                channelId: applied.pick,
                unwatched: unwatched || undefined,
                inProgress: applied.on.has("inProgress") || undefined,
                sort: applied.sort as Sort,
              } satisfies VideoQuery
            }
            withChannel
            favorite={applied.on.has("favorites")}
            shown={Number(query.get("shown"))}
          />
        ) : (
          <ChannelGrid sort={applied.sort === "title" ? "title" : "latest"} unwatched={unwatched} />
        )}
      </SelectionScope>
    </>
  );
}

function ChannelGrid({ sort, unwatched }: { sort: "title" | "latest"; unwatched: boolean }) {
  const { api } = useSession();
  const all = useQuery({ ...channelsQuery(api, sort), placeholderData: keepPreviousData });
  const started = useStartedChannels().data;
  if (!all.data) return <p className="sub">Loading</p>;
  const list = all.data.filter((c) => !unwatched || c.unwatchedCount > 0);
  return list.length ? (
    <SelectList className="grid sq">
      {list.map((c) => (
        <ChannelTile key={c.id} c={c} started={started?.has(c.id) ?? false} />
      ))}
    </SelectList>
  ) : (
    <p className="sub">No channels match.</p>
  );
}

export default function YouTubePage() {
  const [query] = useSearchParams();
  const hasLists = usePlaylistsShown("youtube");
  const asked = query.get("view") as View;
  const view: View = VIEWS[asked] && (hasLists || asked !== "playlists") ? asked : "videos";
  const tabs = (Object.entries(VIEWS) as [View, string][]).filter(
    ([v]) => hasLists || v !== "playlists",
  );
  return (
    <>
      <div className="titlerow">
        <h1 className="hidden">YouTube</h1>
        {tabs.length < 2 ? null : (
          <nav className="vt" aria-label="View">
            {tabs.map(([v, label]) => (
              <Link
                key={v}
                to={v === "videos" ? "/youtube" : `/youtube?view=${v}`}
                aria-current={v === view ? "page" : undefined}
              >
                {label}
              </Link>
            ))}
          </nav>
        )}
      </div>
      {view === "playlists" ? (
        <PlaylistsView kind="youtube" />
      ) : view === "stations" ? (
        <StationTiles kind="youtube" />
      ) : (
        <Lists key={view} videos={view === "videos"} />
      )}
    </>
  );
}
