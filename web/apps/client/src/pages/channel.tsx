// A YouTube channel: its counts, Play on its newest video, and its videos.
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ok, paged } from "@rabbit-ears/core";
import { plural, since } from "@rabbit-ears/core/format";
import { startRun } from "@rabbit-ears/core/shuffle-run";
import { Art, Icon, toast, messageOf } from "@rabbit-ears/web-ui";
import { artOf } from "@rabbit-ears/core/artwork";
import { AddToPlaylist, AddToStation } from "../components/add-to-playlist";
import { AllowedRows, allowedFor, ForRows, MoreMenu } from "../components/more-menu";
import { useWatchTogether } from "../components/together-row";
import { BackLink } from "../components/tile";
import { keepInAddress } from "../components/controls";
import { FavoriteStar } from "../components/favorite-star";
import { channelStatus, Sel, VideoList, WatchToggle, type Sort } from "../components/youtube-parts";
import { useSession } from "../session";

const SORTS: Record<string, Sort> = {
  Newest: "newest",
  Oldest: "oldest",
  Title: "title",
  Channel: "channel",
  Length: "length",
};
const sortIn = (q: URLSearchParams) =>
  (Object.values(SORTS).includes(q.get("sort") as Sort) ? q.get("sort") : "newest") as Sort;
const sortName = (s: Sort) => Object.keys(SORTS).find((k) => SORTS[k] === s) ?? "Newest";

export default function ChannelPage() {
  const channelId = useParams().id!;
  const session = useSession();
  const { api, profile } = session;
  const navigate = useNavigate();
  const [query] = useSearchParams();
  const [sort, setSort] = useState(() => sortIn(query));
  const { data } = useSuspenseQuery({
    queryKey: ["youtube", "channel", channelId],
    queryFn: async () => {
      const video = (q: object) =>
        ok(api.GET("/youtube/videos", { params: { query: { channelId, limit: 1, ...q } } }));
      const [c, started, newest, allowed] = await Promise.all([
        ok(api.GET("/youtube/channels/{channelId}", { params: { path: { channelId } } })),
        video({ inProgress: true }).then((p) => p.items.length > 0),
        video({ sort: "newest" }).then((p) => p.items[0]),
        allowedFor(session, channelId),
      ]);
      return { c, started, newest, allowed };
    },
    // Whether any video of the channel is started derives from all of them.
    meta: { watch: () => "aggregate" },
  });
  const { c, started, newest, allowed } = data;
  const tg = useWatchTogether(newest?.id);

  const shuffle = async () => {
    try {
      const all = (
        await paged((offset) =>
          ok(
            api.GET("/youtube/videos", {
              params: { query: { channelId, limit: 200, offset } },
            }),
          ),
        )
      )
        .filter((v) => !v.unavailable)
        .map((v) => ({ id: v.id, title: `${c.title} · ${v.title}` }));
      const to = startRun(all);
      if (to) void navigate(to);
    } catch (x) {
      toast(messageOf(x));
    }
  };
  return (
    <>
      <BackLink to="/youtube">YouTube</BackLink>
      <div className="detail">
        <Art id={c.id} src={artOf(c.posterUrl)} kind="channel" cls="avatar160" />
        <div className="info">
          <h1 className="big">{c.title}</h1>
          <div className="meta">
            <span>{plural(c.videoCount, "video")}</span>
            <span>{`${c.unwatchedCount} unwatched`}</span>
            {c.lastVideoOn ? <span>{`Last video ${since(c.lastVideoOn)}`}</span> : null}
          </div>
          {tg.note}
          <div className="actions crow">
            <div className="lead">
              {newest ? (
                <Link className="btn p" to={`/play/${newest.id}`} onClick={tg.play?.onClick}>
                  <Icon name="play" size={16} />
                  {tg.play?.label ?? "Play"}
                </Link>
              ) : null}
            </div>
            <div className="icons">
              <button
                type="button"
                className="btn s ico"
                aria-label="Shuffle"
                title="Shuffle"
                onClick={() => void shuffle()}
              >
                <Icon name="shuffle" size={16} />
              </button>
              <WatchToggle
                status={channelStatus(c, started)}
                onToggle={(watched) =>
                  ok(
                    api.PUT("/profiles/{profileId}/youtube/channels/{channelId}/watch-state", {
                      params: { path: { profileId: profile.id, channelId } },
                      body: { watched },
                    }),
                  )
                }
              />
              <FavoriteStar kind="channel" id={channelId} />
              <MoreMenu
                kind="channel"
                started={false}
                rows={{
                  together: tg.row,
                  addPlaylist: <AddToPlaylist kind="youtube" what={channelId} as="menu" />,
                  addStation: <AddToStation kind="youtube" what={channelId} as="menu" />,
                  for: <ForRows itemId={channelId} current={c.shownAudience} />,
                }}
                between={allowed && <AllowedRows itemId={channelId} allowed={allowed} />}
              />
            </div>
          </div>
          {c.overview ? <p className="synopsis">{c.overview}</p> : null}
        </div>
      </div>
      <section aria-label="Videos">
        <div className="rowhead">
          <h2>Videos</h2>
          <span className="grow" />
          <Sel
            label="Sort"
            options={Object.keys(SORTS)}
            value={sortName(sort)}
            onChange={(v) => {
              // The pick rides in the address without a history entry, so a redraw keeps it.
              keepInAddress((p) =>
                SORTS[v] === "newest" ? p.delete("sort") : p.set("sort", SORTS[v]),
              );
              setSort(SORTS[v]);
            }}
          />
        </div>
        <VideoList
          query={{ channelId, sort }}
          withChannel={false}
          shown={Number(query.get("shown"))}
        />
      </section>
    </>
  );
}
