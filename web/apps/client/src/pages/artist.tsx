// An artist: their most played songs, then their albums.
import { useSuspenseQuery } from "@tanstack/react-query";
import { useParams } from "react-router";
import { ok } from "@rabbit-ears/core";
import { artOf } from "@rabbit-ears/core/artwork";
import { plural } from "@rabbit-ears/core/format";
import { Art } from "@rabbit-ears/web-ui";
import { BackLink } from "../components/tile";
import { FavoriteStar } from "../components/favorite-star";
import { MusicMore } from "../music/more";
import { Meta } from "../components/detail-parts";
import { PlayRow } from "../music/play-row";
import { usePlay } from "../music/play";
import { useMusic } from "../music/engine";
import { albumsOf, songsOf } from "../music/queries";
import { SongRow } from "../music/rows";
import { AlbumTile } from "../music/tiles";
import { useSession } from "../session";

export default function ArtistPage() {
  const artistId = useParams().id!;
  const { api } = useSession();
  const play = usePlay();
  const current = useMusic()?.q.current?.id;
  const { data } = useSuspenseQuery({
    queryKey: ["music", "artist", artistId],
    queryFn: async () => {
      const [artist, popular, albums] = await Promise.all([
        ok(api.GET("/music/artists/{artistId}", { params: { path: { artistId } } })),
        ok(
          api.GET("/music/songs", {
            params: { query: { artistId, sort: "popular", limit: 5 } },
          }),
        ).then((p) => p.items),
        albumsOf(api, { artistId, sort: "year" }),
      ]);
      return { artist, popular, albums };
    },
    meta: {
      live: ["library"],
      watch: (d: { popular: { id: string }[] }) => d.popular.map((s) => s.id),
    },
  });
  const { artist: a, popular, albums } = data;
  const href = `/artist/${a.id}`;
  return (
    <>
      <BackLink to="/music?view=artists">Artists</BackLink>
      <div className="detail">
        <Art id={a.id} src={artOf(a.posterUrl)} kind="artist" cls="face200" />
        <div className="info">
          <h1 className="big">{a.name}</h1>
          <Meta>
            {plural(a.albumCount, "album")}
            {plural(a.songCount, "song")}
            {a.genres.map((g) => g.name).join(", ")}
          </Meta>
          <PlayRow
            songs={() => songsOf(api, { artistId, sort: "album" })}
            from={a.name}
            href={href}
          >
            <FavoriteStar kind="artist" id={a.id} />
            <MusicMore what={a.id} />
          </PlayRow>
          {a.overview ? <p className="synopsis">{a.overview}</p> : null}
        </div>
      </div>
      {popular.length ? (
        <section aria-label="Popular">
          <h2 className="sec">Popular</h2>
          <ol className="tracks">
            {popular.map((s, i) => (
              <SongRow
                key={s.id}
                id={s.id}
                n={String(i + 1)}
                title={s.title}
                ms={s.durationMs}
                playing={s.id === current}
                onPlay={() => play(popular, i, a.name, href)}
                end={
                  <>
                    <FavoriteStar kind="song" id={s.id} open />
                    <MusicMore what={s.id} goAlbum={s.albumId} />
                  </>
                }
              />
            ))}
          </ol>
        </section>
      ) : null}
      {albums.length ? (
        <section aria-label="Albums">
          <h2 className="sec">Albums</h2>
          <div className="strip sq">
            {albums.map((al) => (
              <AlbumTile key={al.id} album={al} caption={al.year ? String(al.year) : ""} />
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}
