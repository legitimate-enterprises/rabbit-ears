// A YouTube video's page: its thumbnail, Play or Resume, the More menu, its file's details, the
// channel's video after and before it, and more from its channel.
import { Link, useParams } from "react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ok, type Schemas } from "@rabbit-ears/core";
import { artOf } from "@rabbit-ears/core/artwork";
import { resumeFraction } from "@rabbit-ears/core/data";
import { hms, left, since, subtitles } from "@rabbit-ears/core/format";
import { watchStatus } from "@rabbit-ears/core/watched";
import { Art, MenuItem } from "@rabbit-ears/web-ui";
import { ActionRow, PlayLink } from "../components/action-row";
import { AddToPlaylist, AddToStation } from "../components/add-to-playlist";
import {
  FormatLine,
  Headline,
  Kv,
  mediaFiles,
  Meta,
  Neighbors,
  useVideoLine,
} from "../components/detail-parts";
import { FavoriteStar } from "../components/favorite-star";
import { DismissRow, ForRows, MoreMenu } from "../components/more-menu";
import { useWatchTogether } from "../components/together-row";
import { BackLink } from "../components/tile";
import { ItemWatchToggle } from "../components/watch-toggle";
import { WatchedBar } from "../components/tile";
import { VideoTile } from "../components/youtube-parts";
import { useSession } from "../session";

export default function VideoPage() {
  const videoId = useParams().id!;
  const { api, profile } = useSession();
  const { data } = useSuspenseQuery({
    queryKey: ["youtube", "video", videoId],
    queryFn: async () => {
      const v = await ok(api.GET("/youtube/videos/{videoId}", { params: { path: { videoId } } }));
      const [fs, rel, channel, more] = await Promise.all([
        mediaFiles(api, videoId).catch(() => []),
        ok(api.GET("/youtube/videos/{videoId}/related", { params: { path: { videoId } } })).catch(
          (): Schemas["YouTubeVideoRelated"] => ({}),
        ),
        profile.kind === "adult"
          ? ok(
              api.GET("/youtube/channels/{channelId}", {
                params: { path: { channelId: v.channelId } },
              }),
            )
          : undefined,
        ok(
          api.GET("/youtube/videos", {
            params: { query: { channelId: v.channelId, sort: "newest", limit: 13 } },
          }),
        ),
      ]);
      const others = more.items.filter((x) => x.id !== v.id).slice(0, 12);
      return { v, fs, rel, channel, others };
    },
    meta: {
      watch: (d: { v: Schemas["YouTubeVideo"]; others: Schemas["YouTubeVideo"][] }) =>
        [d.v, ...d.others].map((x) => x.id),
    },
  });
  const { v, fs, rel, channel, others } = data;
  const tg = useWatchTogether(v.id);
  const f = fs[0];
  const resumed = v.positionMs > 0;
  const rt = v.durationMs ? Math.round(v.durationMs / 60000) : undefined;
  const frac = resumeFraction(v, v.durationMs);
  const video = useVideoLine(v.id, f);

  return (
    <>
      <BackLink to={`/channel/${v.channelId}`}>{v.channelTitle}</BackLink>
      <div className="detail">
        <Art
          id={v.id}
          src={artOf(v.posterUrl)}
          kind="video"
          cls="v480"
          exposed={frac !== undefined}
        >
          {frac === undefined ? null : <WatchedBar fraction={frac} />}
        </Art>
        <div className="info">
          <Headline name={v.title} />
          <Meta>
            {hms(v.durationMs)}
            {v.publishedOn && since(v.publishedOn)}
            <Link to={`/channel/${v.channelId}`}>{v.channelTitle}</Link>
            {!!rt && resumed && <span className="amber">{left(rt, v.positionMs)}</span>}
          </Meta>
          <FormatLine
            tracks={f?.tracks ?? (v.height ? [{ kind: "video", height: v.height }] : [])}
          />
          {tg.note}
          <ActionRow
            play={
              <PlayLink to={`/play/${v.id}`} label={resumed ? "Resume" : "Play"} together={tg} />
            }
            watch={<ItemWatchToggle itemId={v.id} status={watchStatus(v)} />}
            fav={<FavoriteStar kind="video" id={v.id} />}
            more={
              <MoreMenu
                kind="video"
                started={resumed}
                rows={{
                  startOver: resumed && <MenuItem to={`/play/${v.id}?pos=0`}>Start over</MenuItem>,
                  dismiss: resumed && <DismissRow itemId={v.id} />,
                  together: tg.row,
                  goChannel: <MenuItem to={`/channel/${v.channelId}`}>Go to channel</MenuItem>,
                  addPlaylist: <AddToPlaylist kind="youtube" what={v.id} as="menu" />,
                  addStation: <AddToStation kind="youtube" what={v.id} as="menu" />,
                  for: channel && <ForRows itemId={v.channelId} current={channel.shownAudience} />,
                }}
              />
            }
          />
          {v.overview ? <p className="synopsis">{v.overview}</p> : null}
        </div>
      </div>
      <section aria-label="Details">
        <h2 className="sec">Details</h2>
        <Kv
          rows={[
            ["Chapters", f?.chapters.length ? String(f.chapters.length) : undefined],
            ["Subtitles", subtitles(f?.tracks ?? [])],
            ["Video", video],
            [
              "Added",
              new Date(v.addedAt).toLocaleString(undefined, {
                dateStyle: "medium",
                timeStyle: "short",
              }),
            ],
            [
              "Source",
              /^https?:\/\//i.test(v.sourceUrl ?? "") ? (
                <a href={v.sourceUrl} target="_blank" rel="noopener">
                  Open on YouTube
                </a>
              ) : undefined,
            ],
          ]}
        />
      </section>
      <Neighbors
        noun="video"
        next={rel.next}
        previous={rel.previous}
        card={(x) => <VideoTile v={x} withChannel={false} />}
      />
      {others.length ? (
        <section aria-label={`More from ${v.channelTitle}`}>
          <h2 className="sec">{`More from ${v.channelTitle}`}</h2>
          <div className="strip">
            {others.map((x) => (
              <VideoTile key={x.id} v={x} withChannel={false} />
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}
