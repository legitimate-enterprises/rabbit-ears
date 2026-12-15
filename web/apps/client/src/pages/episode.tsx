// An episode's page: its still, Play or Resume, the More menu, its file's details, cast and
// crew, and the episodes after and before it.
import { useParams } from "react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ok, type Schemas } from "@rabbit-ears/core";
import { artKey } from "@rabbit-ears/core/artwork";
import {
  inProgress,
  itemOf,
  resumeFraction,
  title,
  watchState,
  type Item,
  type WatchState,
} from "@rabbit-ears/core/data";
import { resumeHref } from "@rabbit-ears/core/editions";
import {
  airDate,
  left,
  runtime,
  soundType,
  spokenLanguage,
  subtitles,
} from "@rabbit-ears/core/format";
import { watchStatus } from "@rabbit-ears/core/watched";
import { Art, MenuItem } from "@rabbit-ears/web-ui";
import { ActionRow, PlayLink } from "../components/action-row";
import { AddToPlaylist, AddToStation } from "../components/add-to-playlist";
import {
  Crumb,
  EpisodeRow,
  FormatLine,
  Headline,
  Kv,
  mediaFiles,
  Meta,
  Neighbors,
  seasonName,
  Synopsis,
  useVideoLine,
} from "../components/detail-parts";
import { FavoriteStar } from "../components/favorite-star";
import { DismissRow, ForRows, MoreMenu } from "../components/more-menu";
import { CastRow, CrewRow } from "../components/people-row";
import { useWatchTogether } from "../components/together-row";
import { BackLink } from "../components/tile";
import { ItemWatchToggle } from "../components/watch-toggle";
import { WatchedBar } from "../components/tile";
import { shownScope } from "../live";
import { useSession } from "../session";

export default function EpisodePage() {
  const id = useParams().id!;
  const session = useSession();
  const { api } = session;
  const { data } = useSuspenseQuery({
    queryKey: ["episode", id],
    queryFn: async () => {
      const [e, fs, rel, cr] = await Promise.all([
        itemOf(session, id, "episode"),
        mediaFiles(api, id),
        // What relates is extra to the page: a read that fails leaves it out.
        ok(api.GET("/items/{itemId}/related", { params: { path: { itemId: id } } })).catch(
          (): Schemas["ItemRelated"] => ({ collections: [] }),
        ),
        ok(api.GET("/items/{itemId}/credits", { params: { path: { itemId: id } } })).catch(
          (): Schemas["ItemCredits"] => ({ cast: [], crew: [] }),
        ),
      ]);
      const se = await itemOf(session, e.parentId!, "season");
      const sh = await itemOf(session, se.parentId!, "show");
      const ws = new Map<string, WatchState>();
      await Promise.all(
        [e, rel.next, rel.previous].map(async (x) => {
          if (!x) return;
          const s = await watchState(session, x.id);
          if (s) ws.set(x.id, s);
        }),
      );
      return { e, fs, rel, cr, se, sh, ws };
    },
    meta: {
      watch: (d: { e: Item; rel: Schemas["ItemRelated"] }) =>
        shownScope([d.e, d.rel.next, d.rel.previous].filter((i): i is Item => !!i)),
    },
  });
  const { e, fs, rel, cr, se, sh, ws } = data;
  const tg = useWatchTogether(e.id);
  const f = fs[0];
  const w = ws.get(e.id);
  const started = inProgress(w);
  const rt = e.metadata?.runtimeMinutes;
  const frac = resumeFraction(w, (rt ?? 0) * 60000);
  const video = useVideoLine(e.id, f);

  return (
    <>
      <BackLink to={`/season/${se.id}`}>{seasonName(se)}</BackLink>
      <div className="detail">
        <Art id={e.id} src={artKey(e)} kind="show" cls="still" exposed={frac !== undefined}>
          {frac === undefined ? null : <WatchedBar fraction={frac} />}
        </Art>
        <div className="info">
          <Crumb
            parts={[
              [title(sh), `/show/${sh.id}`],
              [seasonName(se), `/season/${se.id}`],
            ]}
          />
          <Headline
            name={`${e.episodeNumber}. ${title(e)}`}
            rating={sh.metadata?.contentRating}
            cls="big ep"
          />
          <Meta>
            {runtime(rt)}
            {airDate(e.metadata?.releaseDate)}
            {started && <span className="amber">{left(rt, w!.positionMs)}</span>}
          </Meta>
          <FormatLine tracks={f?.tracks ?? []} />
          {tg.note}
          <ActionRow
            play={
              <PlayLink
                to={resumeHref(e.id, w)}
                label={started ? "Resume" : "Play"}
                together={tg}
              />
            }
            watch={<ItemWatchToggle itemId={e.id} status={watchStatus(w)} />}
            fav={<FavoriteStar kind="episode" id={e.id} />}
            more={
              <MoreMenu
                kind="episode"
                started={started}
                rows={{
                  startOver: started && <MenuItem to={`/play/${e.id}?pos=0`}>Start over</MenuItem>,
                  dismiss: started && <DismissRow itemId={e.id} />,
                  together: tg.row,
                  goShow: <MenuItem to={`/show/${sh.id}`}>Go to show</MenuItem>,
                  goSeason: <MenuItem to={`/season/${se.id}`}>Go to season</MenuItem>,
                  addPlaylist: <AddToPlaylist kind="tv" what={e.id} as="menu" />,
                  addStation: <AddToStation kind="tv" what={e.id} as="menu" />,
                  for: <ForRows itemId={sh.id} current={sh.audience} clearable />,
                }}
              />
            }
          />
          <Synopsis text={e.metadata?.overview} />
        </div>
      </div>
      <section aria-label="Details">
        <h2 className="sec">Details</h2>
        <Kv
          rows={[
            [
              "Audio",
              f?.tracks
                .filter((x) => x.kind === "audio")
                .map((x) =>
                  [x.title || spokenLanguage(x.language), soundType(x) ?? x.codec]
                    .filter(Boolean)
                    .join(" - "),
                )
                .join(", "),
            ],
            ["Subtitles", subtitles(f?.tracks ?? [])],
            ["Video", video],
          ]}
        />
      </section>
      <CastRow cast={cr.cast} />
      <CrewRow crew={cr.crew} />
      <Neighbors
        noun="episode"
        next={rel.next}
        previous={rel.previous}
        card={(x) => <EpisodeRow e={x} w={ws.get(x.id)} />}
      />
    </>
  );
}
