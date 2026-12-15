// A movie's page: poster, what Play does (and which edition), the More menu, then its collections,
// seasonal rows, cast and crew, file details and the film before and after it in its collection.
import { useState } from "react";
import { Link, useParams } from "react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ok, type Schemas } from "@rabbit-ears/core";
import { bytes } from "@rabbit-ears/core/admin-format";
import { artKey } from "@rabbit-ears/core/artwork";
import { inProgress, resumeFraction, title, watchState, type Item } from "@rabbit-ears/core/data";
import { defaultEdition, preselect, resumes } from "@rabbit-ears/core/editions";
import { left, runtime, soundType, spokenLanguage, subtitles } from "@rabbit-ears/core/format";
import { statusesOf, watchStatus } from "@rabbit-ears/core/watched";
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
  Synopsis,
  useVideoLine,
} from "../components/detail-parts";
import { EditionRows } from "../components/edition-picker";
import { FavoriteStar } from "../components/favorite-star";
import { AllowedRows, allowedFor, DismissRow, ForRows, MoreMenu } from "../components/more-menu";
import { OccasionRows } from "../components/occasion-rows";
import { CastRow, CrewRow } from "../components/people-row";
import { useWatchTogether } from "../components/together-row";
import { BackLink, captionOf, Tile, WatchDot } from "../components/tile";
import { ItemWatchToggle } from "../components/watch-toggle";
import { WatchedBar } from "../components/tile";
import { shownScope } from "../live";
import { useSession } from "../session";

const audioList = (audio: Schemas["Track"][]) =>
  audio
    .map((t) =>
      [
        t.title || spokenLanguage(t.language),
        `${t.codec.toUpperCase()}${soundType(t) ? " " + soundType(t) : ""}`,
      ]
        .filter(Boolean)
        .join(" - "),
    )
    .join(", ");

export default function MoviePage() {
  const id = useParams().id!;
  const session = useSession();
  const { api } = session;
  const { data } = useSuspenseQuery({
    queryKey: ["movie", id],
    queryFn: async () => {
      const [m, fs, w, cr, rel, allowed] = await Promise.all([
        ok(api.GET("/items/{itemId}", { params: { path: { itemId: id } } })),
        mediaFiles(api, id),
        watchState(session, id),
        ok(api.GET("/items/{itemId}/credits", { params: { path: { itemId: id } } })),
        // What relates is extra to the page: a read that fails leaves it out.
        ok(api.GET("/items/{itemId}/related", { params: { path: { itemId: id } } })).catch(
          (): Schemas["ItemRelated"] => ({ collections: [] }),
        ),
        allowedFor(session, id),
      ]);
      const status = await statusesOf(
        session,
        [...rel.collections.flatMap((c) => c.items), rel.next, rel.previous].filter(
          (i): i is Item => !!i,
        ),
      );
      return { m, fs, w, cr, rel, allowed, status };
    },
    meta: {
      watch: (d: { m: Item; rel: Schemas["ItemRelated"] }) =>
        shownScope(
          [d.m, ...d.rel.collections.flatMap((c) => c.items), d.rel.next, d.rel.previous].filter(
            (i): i is Item => !!i,
          ),
        ),
    },
  });
  const { m, fs, w, cr, rel, allowed, status } = data;
  const tg = useWatchTogether(m.id);
  const eds = m.editions ?? [];
  const [editionId, setEditionId] = useState(eds.length > 1 ? preselect(eds, w)?.id : undefined);
  // A Watch together plays the default edition, so the choice goes while inside one.
  const [wasInside, setWasInside] = useState(false);
  if (tg.inside !== wasInside) {
    setWasInside(tg.inside);
    if (tg.inside && eds.length > 1) setEditionId(defaultEdition(eds).id);
  }
  // Track lines and file come from the copy the selected edition plays.
  const edition =
    eds.find((x) => x.id === editionId) ?? (eds.length ? defaultEdition(eds) : undefined);
  const f = edition
    ? fs.find((x) => x.id === edition.copies.find((c) => !c.unavailable)?.mediaFileId)
    : fs[0];
  const video = useVideoLine(m.id, f);
  const continues = resumes(eds, w, editionId);
  const frac = continues ? resumeFraction(w, (m.metadata?.runtimeMinutes ?? 0) * 60000) : undefined;
  const q = new URLSearchParams(editionId ? { edition: editionId } : {});
  const started = inProgress(w);
  const audio = f?.tracks.filter((t) => t.kind === "audio") ?? [];

  return (
    <>
      <BackLink to="/movies">Movies</BackLink>
      <div className="detail">
        <Art id={m.id} src={artKey(m)} kind="movie" cls="poster220" exposed={frac !== undefined}>
          {frac === undefined ? null : <WatchedBar fraction={frac} />}
        </Art>
        <div className="info">
          <Headline name={title(m)} year={m.parsedYear} rating={m.metadata?.contentRating} />
          <Meta>
            {runtime(m.metadata?.runtimeMinutes)}
            {m.genres?.map((g) => g.name).join(", ")}
            {started && (
              <span className="amber">{left(m.metadata?.runtimeMinutes, w!.positionMs)}</span>
            )}
          </Meta>
          <FormatLine tracks={f?.tracks ?? []} />
          {tg.note}
          <ActionRow
            play={
              <PlayLink
                to={`/play/${m.id}${q.size ? `?${q}` : ""}`}
                label={continues ? "Resume" : "Play"}
                together={tg}
              />
            }
            watch={<ItemWatchToggle itemId={m.id} status={watchStatus(w)} />}
            fav={<FavoriteStar kind="movie" id={m.id} />}
            more={
              <MoreMenu
                kind="movie"
                started={started}
                rows={{
                  startOver: started && !tg.inside && (
                    <MenuItem
                      to={`/play/${m.id}?${new URLSearchParams({ ...Object.fromEntries(q), pos: "0" })}`}
                    >
                      Start over
                    </MenuItem>
                  ),
                  edition: editionId && !tg.inside && (
                    <EditionRows editions={eds} current={editionId} onPick={setEditionId} />
                  ),
                  dismiss: started && <DismissRow itemId={m.id} />,
                  together: tg.row,
                  addPlaylist: (
                    <AddToPlaylist kind="movies" what={m.id} edition={() => editionId} as="menu" />
                  ),
                  addStation: (
                    <AddToStation kind="movies" what={m.id} edition={() => editionId} as="menu" />
                  ),
                  for: <ForRows itemId={m.id} current={m.audience} clearable />,
                }}
                between={allowed && <AllowedRows itemId={m.id} allowed={allowed} />}
              />
            }
          />
          <Synopsis text={m.metadata?.overview} />
        </div>
      </div>
      {rel.collections.map(({ collection: { name }, items }) => (
        <section aria-label={name} key={name}>
          <h2 className="sec">{name}</h2>
          <div className="strip">
            {items.map((i) => (
              <Tile
                key={i.id}
                item={i}
                caption={captionOf(i)}
                mark={<WatchDot status={status(i)} />}
              />
            ))}
          </div>
        </section>
      ))}
      <OccasionRows itemId={m.id} />
      <CastRow cast={cr.cast} />
      <CrewRow crew={cr.crew} />
      <section aria-label="Details">
        <h2 className="sec">Details</h2>
        <Kv
          rows={[
            ["Audio", audioList(audio)],
            ["Subtitles", subtitles(f?.tracks ?? [])],
            [
              "Collections",
              m.collections?.length
                ? m.collections.flatMap((c, n) => [
                    n ? ", " : "",
                    <Link key={c.id} to={`/collection/${c.id}`}>
                      {c.name}
                    </Link>,
                  ])
                : undefined,
            ],
            ["Video", video],
            ["File", f ? `${f.path.split("/").pop()} - ${bytes(f.sizeBytes)}` : undefined],
          ]}
        />
      </section>
      <Neighbors
        noun="film"
        next={rel.next}
        previous={rel.previous}
        card={(i) => (
          <Tile item={i} caption={captionOf(i)} mark={<WatchDot status={status(i)} />} />
        )}
      />
    </>
  );
}
