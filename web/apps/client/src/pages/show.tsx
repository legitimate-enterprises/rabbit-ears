// A show's page: what Play starts (the episode in progress, else the next unwatched), Shuffle,
// the More menu, then its seasonal rows, cast and crew, and its seasons.
import { Link, useParams } from "react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ok } from "@rabbit-ears/core";
import { artKey } from "@rabbit-ears/core/artwork";
import {
  epCode,
  epTitle,
  inProgress,
  itemOf,
  playTarget,
  seasonsOf,
  title,
  watchStates,
  type Item,
} from "@rabbit-ears/core/data";
import { resumeHref } from "@rabbit-ears/core/editions";
import { join, left, plural, runtime, seasonSub } from "@rabbit-ears/core/format";
import { countsOf, watchStatus } from "@rabbit-ears/core/watched";
import { Art } from "@rabbit-ears/web-ui";
import { ActionRow, PlayLink, PlaySpan, ShuffleButton } from "../components/action-row";
import { AddToPlaylist, AddToStation } from "../components/add-to-playlist";
import { Headline, Meta, seasonName, Synopsis } from "../components/detail-parts";
import { FavoriteStar } from "../components/favorite-star";
import { AllowedRows, allowedFor, ForRows, MoreMenu, WithTogether } from "../components/more-menu";
import { OccasionRows } from "../components/occasion-rows";
import { CastRow, CrewRow } from "../components/people-row";
import type { WatchTogether } from "../components/together-row";
import { BackLink, WatchDot } from "../components/tile";
import { ContainerWatchToggle } from "../components/watch-toggle";
import { shownScope } from "../live";
import { useSession } from "../session";

export default function ShowPage() {
  const id = useParams().id!;
  const session = useSession();
  const { api } = session;
  const { data } = useSuspenseQuery({
    queryKey: ["show", id],
    queryFn: async () => {
      const [s, t, ws, cr, allowed] = await Promise.all([
        itemOf(session, id, "show"),
        seasonsOf(session, id),
        watchStates(session, id),
        ok(api.GET("/items/{itemId}/credits", { params: { path: { itemId: id } } })),
        allowedFor(session, id),
      ]);
      return { s, t, ws, cr, allowed };
    },
    meta: {
      watch: (d: { s: Item; t: { episodes: Map<string, Item[]> } }) =>
        shownScope([d.s, ...[...d.t.episodes.values()].flat()]),
    },
  });
  const { s, t, ws, cr, allowed } = data;
  const eps = [...t.episodes.values()].flat();
  const target = playTarget(eps, ws);
  const next = target?.episode;
  const w = next && ws.get(next.id);

  const page = (tg?: WatchTogether) => (
    <>
      <BackLink to="/tv">TV</BackLink>
      <div className="detail">
        <Art id={s.id} src={artKey(s)} kind="show" cls="poster220" />
        <div className="info">
          <Headline name={title(s)} year={s.parsedYear} rating={s.metadata?.contentRating} />
          <Meta>
            {runtime(s.metadata?.runtimeMinutes)}
            {t.seasons.length ? plural(t.seasons.length, "season") : undefined}
            {s.genres?.map((g) => g.name).join(", ")}
            {next && inProgress(w) && (
              <span className="amber">
                {`${left(next.metadata?.runtimeMinutes, w!.positionMs)} in ${epCode(next)}`}
              </span>
            )}
          </Meta>
          {tg?.note}
          <ActionRow
            play={
              next && (
                <PlayLink
                  to={resumeHref(next.id, w)}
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
                  .map((e) => ({ id: e.id, title: join(title(s), epCode(e), epTitle(e)) }))}
              />
            }
            watch={<ContainerWatchToggle ids={[s.id]} status={watchStatus(countsOf(eps, ws))} />}
            fav={<FavoriteStar kind="show" id={s.id} />}
            more={
              <MoreMenu
                kind="show"
                started={false}
                rows={{
                  together: tg?.row,
                  addPlaylist: <AddToPlaylist kind="tv" what={s.id} as="menu" />,
                  addStation: <AddToStation kind="tv" what={s.id} as="menu" />,
                  for: <ForRows itemId={s.id} current={s.audience} clearable />,
                }}
                between={allowed && <AllowedRows itemId={s.id} allowed={allowed} />}
              />
            }
          />
          <Synopsis text={s.metadata?.overview} />
        </div>
      </div>
      <OccasionRows itemId={s.id} />
      <CastRow cast={cr.cast} />
      <CrewRow crew={cr.crew} />
      <section aria-label="Seasons">
        <h2 className="sec">Seasons</h2>
        <div className="strip">
          {t.seasons.map((se) => {
            const es = t.episodes.get(se.id) ?? [];
            return (
              <Link className="poster season" to={`/season/${se.id}`} key={se.id}>
                <Art id={se.id} src={artKey(se)} kind="show" cls="p">
                  <WatchDot status={watchStatus(countsOf(es, ws))} />
                </Art>
                <b>{seasonName(se)}</b>
                <span className="sub">
                  {seasonSub(se, es.length, s.metadata?.runtimeMinutes, es[0])}
                </span>
              </Link>
            );
          })}
        </div>
      </section>
    </>
  );
  return next ? <WithTogether itemId={next.id}>{page}</WithTogether> : page();
}
