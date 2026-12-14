// An album: its songs in order, then more by its artist.
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router";
import { ok } from "@rabbit-ears/core";
import { minutes, plural } from "@rabbit-ears/core/format";
import { BackLink } from "../components/tile";
import { useMusic } from "../music/engine";
import { FavoriteStar } from "../components/favorite-star";
import { MusicMore } from "../music/more";
import { Meta } from "../components/detail-parts";
import { usePlay } from "../music/play";
import { PlayRow } from "../music/play-row";
import { albumsOf, songsOf } from "../music/queries";
import { SongRow } from "../music/rows";
import { AlbumArt, AlbumTile } from "../music/tiles";
import { useSession } from "../session";

export default function AlbumPage() {
  const albumId = useParams().id!;
  const { api } = useSession();
  const play = usePlay();
  const current = useMusic()?.q.current?.id;
  const { data } = useSuspenseQuery({
    queryKey: ["music", "album", albumId],
    queryFn: async () => {
      const album = await ok(api.GET("/music/albums/{albumId}", { params: { path: { albumId } } }));
      const [songs, byArtist] = await Promise.all([
        songsOf(api, { albumId }),
        albumsOf(api, { artistId: album.artistId, sort: "year" }),
      ]);
      return { album, songs, byArtist };
    },
    meta: { live: ["library"] },
  });
  const { album: al, songs, byArtist } = data;
  const href = `/album/${al.id}`;
  const others = byArtist.filter((m) => m.id !== al.id);
  return (
    <>
      <BackLink to={`/artist/${al.artistId}`}>{al.artistName}</BackLink>
      <div className="detail">
        <AlbumArt id={al.id} src={al.posterUrl} cls="sq240" />
        <div className="info">
          <h1 className="big">{al.title}</h1>
          <Meta>
            <Link className="amber" to={`/artist/${al.artistId}`}>
              <b>{al.artistName}</b>
            </Link>
            {al.year ? String(al.year) : undefined}
            {plural(al.songCount, "song")}
            {minutes(al.durationMs)}
            {al.lossless && <span className="tag">Lossless</span>}
          </Meta>
          <PlayRow songs={async () => songs} from={al.title} href={href}>
            <FavoriteStar kind="album" id={al.id} />
            <MusicMore what={al.id} goArtist={al.artistId} />
          </PlayRow>
          {al.overview ? <p className="synopsis">{al.overview}</p> : null}
        </div>
      </div>
      <section aria-label="Songs">
        <ol className="tracks">
          {songs.map((s, i) => (
            <SongRow
              key={s.id}
              id={s.id}
              n={String(s.trackNumber ?? i + 1)}
              title={s.title}
              // A guest performer is named; the album artist is already in the header.
              sub={s.artistId !== al.artistId ? s.artistName : undefined}
              ms={s.durationMs}
              playing={s.id === current}
              onPlay={() => play(songs, i, al.title, href)}
              end={
                <>
                  <FavoriteStar kind="song" id={s.id} open />
                  <MusicMore what={s.id} goArtist={s.artistId} />
                </>
              }
            />
          ))}
        </ol>
      </section>
      {others.length ? (
        <section aria-label={`More by ${al.artistName}`}>
          <h2 className="sec">More by {al.artistName}</h2>
          <div className="strip sq">
            {others.map((o) => (
              <AlbumTile key={o.id} album={o} caption={o.year ? String(o.year) : ""} />
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}
