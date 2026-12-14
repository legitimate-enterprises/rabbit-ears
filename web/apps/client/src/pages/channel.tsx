// A YouTube channel: its counts, Play on its newest video, and its videos.
import { Fragment, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { ok, paged } from "@rabbit-ears/core";
import { plural, since } from "@rabbit-ears/core/format";
import { Art, Icon, Menu, MenuItem, MenuRule, toast, messageOf } from "@rabbit-ears/web-ui";
import { artOf } from "@rabbit-ears/core/artwork";
import { AddToStation } from "../components/add-to-station";
import { AudienceRows } from "../components/menu-rows";
import { BackLink } from "../components/tile";
import { keepInAddress } from "../components/youtube-controls";
import {
  channelStatus,
  FavoriteStar,
  Sel,
  VideoList,
  WatchToggle,
  type Sort,
} from "../components/youtube-parts";
import { WATCHED } from "../live";
import { useSession } from "../session";
import { seams as wired, type StationSeams } from "../stations/seams";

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

/** Menu rows for the household's kids on a manual allow list, each checked while its list holds the item. */
function AllowedRows({ itemId }: { itemId: string }) {
  const { api, profile, me } = useSession();
  const qc = useQueryClient();
  const kids =
    profile.kind === "adult"
      ? me.profiles.filter((p) => p.kind === "kid" && p.filterMode === "allow_list")
      : [];
  const allowed = useQuery({
    queryKey: ["allowed-for", itemId],
    queryFn: () => ok(api.GET("/items/{itemId}/allowed-for", { params: { path: { itemId } } })),
    enabled: kids.length > 0,
  });
  if (!kids.length || !allowed.data) return null;
  return (
    <>
      <div className="cap" role="presentation">
        Allowed for kids on a list
      </div>
      {kids.map((k) => {
        const on = allowed.data.profileIds.includes(k.id);
        return (
          <MenuItem
            key={k.id}
            checked={on}
            onSelect={async () => {
              const p = { params: { path: { profileId: k.id, itemId } } };
              await ok(
                on
                  ? api.DELETE("/profiles/{profileId}/allowed-items/{itemId}", p)
                  : api.PUT("/profiles/{profileId}/allowed-items/{itemId}", p),
              );
              await qc.invalidateQueries({ queryKey: ["allowed-for", itemId] });
            }}
          >
            {k.name}
          </MenuItem>
        );
      })}
    </>
  );
}

export default function ChannelPage({ seams = wired }: { seams?: StationSeams }) {
  const channelId = useParams().id!;
  const { api, profile, me } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [query] = useSearchParams();
  const [sort, setSort] = useState(() => sortIn(query));
  const { data } = useSuspenseQuery({
    queryKey: ["youtube", "channel", channelId],
    queryFn: async () => {
      const video = (q: object) =>
        ok(api.GET("/youtube/videos", { params: { query: { channelId, limit: 1, ...q } } }));
      const [c, started, newest] = await Promise.all([
        ok(api.GET("/youtube/channels/{channelId}", { params: { path: { channelId } } })),
        video({ inProgress: true }).then((p) => p.items.length > 0),
        video({ sort: "newest" }).then((p) => p.items[0]),
      ]);
      return { c, started, newest };
    },
    meta: { live: WATCHED },
  });
  const { c, started, newest } = data;
  const useTogether: NonNullable<StationSeams["useTogether"]> = seams.useTogether ?? (() => ({}));
  const tg = useTogether(newest?.id);
  const adult = profile.kind === "adult";
  const AddToPlaylist = seams.AddToPlaylist;
  const refresh = () => qc.invalidateQueries({ queryKey: ["youtube"] });

  const groups: ReactNode[][] = [
    tg.row ? [tg.row] : [],
    adult && me.profiles.some((p) => p.kind === "kid" && p.filterMode === "allow_list")
      ? [<AllowedRows key="allowed" itemId={channelId} />]
      : [],
    adult
      ? [
          AddToPlaylist ? (
            <AddToPlaylist key="pl" kind="youtube" what={channelId} as="menuitem" />
          ) : null,
          <AddToStation key="st" kind="youtube" what={channelId} as="menuitem" />,
        ]
      : [],
    adult
      ? [
          <div key="for" className="opt lead" role="presentation">
            <Icon name="users" size={16} />
            <span className="grow">For</span>
          </div>,
          <AudienceRows
            key="rows"
            current={c.shownAudience}
            indent
            onPick={async (audience) => {
              await ok(
                api.PUT("/items/{itemId}/audience", {
                  params: { path: { itemId: channelId } },
                  body: { audience },
                }),
              );
              await refresh();
            }}
          />,
        ]
      : [],
  ].filter((g) => g.length);

  const shuffle = seams.shuffle;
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
                <Link className="btn p" to={`/play/${newest.id}`}>
                  <Icon name="play" size={16} />
                  Play
                </Link>
              ) : null}
            </div>
            <div className="icons">
              {shuffle ? (
                <button
                  type="button"
                  className="btn s ico"
                  aria-label="Shuffle"
                  title="Shuffle"
                  onClick={async () => {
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
                      if (all.length) shuffle(all, (to) => void navigate(to));
                    } catch (x) {
                      toast(messageOf(x));
                    }
                  }}
                >
                  <Icon name="shuffle" size={16} />
                </button>
              ) : null}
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
              {groups.length ? (
                <Menu
                  label="More"
                  trigger={(p) => (
                    <button
                      type="button"
                      className="btn s ico"
                      aria-label="More"
                      title="More"
                      {...p}
                    >
                      <Icon name="more" size={16} />
                    </button>
                  )}
                >
                  {groups.map((g, n) => (
                    <Fragment key={n}>
                      {n ? <MenuRule /> : null}
                      {g}
                    </Fragment>
                  ))}
                </Menu>
              ) : null}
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
