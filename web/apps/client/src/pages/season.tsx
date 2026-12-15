// A season's page: what Play starts, Shuffle, the More menu, and its episodes.
import { useParams } from "react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { artKey } from "@rabbit-ears/core/artwork";
import {
  episodesOf,
  epCode,
  epTitle,
  itemOf,
  playTarget,
  title,
  watchStates,
  type Item,
} from "@rabbit-ears/core/data";
import { resumeHref } from "@rabbit-ears/core/editions";
import { join, plural, runtime } from "@rabbit-ears/core/format";
import { countsOf, watchStatus } from "@rabbit-ears/core/watched";
import { Art, MenuItem } from "@rabbit-ears/web-ui";
import { ActionRow, PlayLink, PlaySpan, ShuffleButton } from "../components/action-row";
import { AddToPlaylist, AddToStation } from "../components/add-to-playlist";
import {
  Crumb,
  EpisodeRow,
  Headline,
  Meta,
  seasonName,
  Synopsis,
} from "../components/detail-parts";
import { FavoriteStar } from "../components/favorite-star";
import { ForRows, MoreMenu, WithTogether } from "../components/more-menu";
import type { WatchTogether } from "../components/together-row";
import { BackLink } from "../components/tile";
import { ContainerWatchToggle } from "../components/watch-toggle";
import { shownScope } from "../live";
import { useSession } from "../session";

export default function SeasonPage() {
  const id = useParams().id!;
  const session = useSession();
  const { data } = useSuspenseQuery({
    queryKey: ["season", id],
    queryFn: async () => {
      const [se, eps, ws] = await Promise.all([
        itemOf(session, id, "season"),
        episodesOf(session, id),
        watchStates(session, id),
      ]);
      return { se, eps, ws, sh: await itemOf(session, se.parentId!, "show") };
    },
    meta: { watch: (d: { se: Item; eps: Item[] }) => shownScope([d.se, ...d.eps]) },
  });
  const { se, eps, ws, sh } = data;
  const target = playTarget(eps, ws);
  const next = target?.episode;
  const year = (se.metadata?.releaseDate ?? eps[0]?.metadata?.releaseDate)?.slice(0, 4);

  const page = (tg?: WatchTogether) => (
    <>
      <BackLink to={`/show/${sh.id}`}>{title(sh)}</BackLink>
      <div className="detail">
        <Art id={se.id} src={artKey(se)} kind="show" cls="poster160" />
        <div className="info">
          <Crumb parts={[[title(sh), `/show/${sh.id}`]]} />
          <Headline name={seasonName(se)} year={year} rating={sh.metadata?.contentRating} />
          <Meta>
            {runtime(se.metadata?.runtimeMinutes ?? sh.metadata?.runtimeMinutes)}
            {eps.length ? plural(eps.length, "episode") : undefined}
          </Meta>
          {tg?.note}
          <ActionRow
            play={
              next && (
                <PlayLink
                  to={resumeHref(next.id, ws.get(next.id))}
                  label={target.resume ? "Resume" : "Play"}
                  together={tg}
                />
              )
            }
            span={next && <PlaySpan head={epCode(next)} name={epTitle(next)} />}
            shuffle={
              <ShuffleButton
                picks={eps
                  .filter((e) => !e.unavailable)
                  .map((e) => ({ id: e.id, title: join(title(sh), epCode(e), epTitle(e)) }))}
              />
            }
            watch={<ContainerWatchToggle ids={[se.id]} status={watchStatus(countsOf(eps, ws))} />}
            fav={<FavoriteStar kind="season" id={se.id} />}
            more={
              <MoreMenu
                kind="season"
                started={false}
                rows={{
                  together: tg?.row,
                  goShow: <MenuItem to={`/show/${sh.id}`}>Go to show</MenuItem>,
                  addPlaylist: <AddToPlaylist kind="tv" what={se.id} as="menu" />,
                  addStation: <AddToStation kind="tv" what={se.id} as="menu" />,
                  for: <ForRows itemId={sh.id} current={sh.audience} clearable />,
                }}
              />
            }
          />
          <Synopsis text={se.metadata?.overview} />
        </div>
      </div>
      <section aria-label="Episodes">
        <h2 className="sec">Episodes</h2>
        <div className="eps">
          {eps.map((e) => (
            <EpisodeRow key={e.id} e={e} w={ws.get(e.id)} current={e.id === next?.id} numbered />
          ))}
        </div>
      </section>
    </>
  );
  return next ? <WithTogether itemId={next.id}>{page}</WithTogether> : page();
}
