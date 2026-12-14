// Now playing, opened from the mini player: the song and the Up next queue, or a station's.
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { NEXT_UP } from "@rabbit-ears/core/copy";
import { audioDetails, join, minutes, plural } from "@rabbit-ears/core/format";
import type { Schemas } from "@rabbit-ears/core";
import type { Song } from "@rabbit-ears/core/queue";
import { caption, programTitle } from "@rabbit-ears/core/stations";
import { Icon, Logo } from "@rabbit-ears/web-ui";
import { BackLink } from "../components/tile";
import { useMusic, type Music } from "../music/engine";
import { FavoriteStar } from "../components/favorite-star";
import { IconBtn } from "../music/parts";
import { SongRow, time, useReorder } from "../music/rows";
import { AddToPlaylist, AddToStation } from "../components/add-to-playlist";
import { AlbumArt } from "../music/tiles";
import { useSession } from "../session";

/** Title in a two-line slot, artist and album one line each, so nothing below moves between songs. */
const SongText = ({
  s,
}: {
  s: Pick<Song, "title" | "artistId" | "artistName" | "albumId" | "albumTitle">;
}) => (
  <div className="np-text">
    <h1>{s.title}</h1>
    <Link className="amber" to={`/artist/${s.artistId}`}>
      {s.artistName}
    </Link>
    <Link className="amber" to={`/album/${s.albumId}`}>
      {s.albumTitle}
    </Link>
  </div>
);

function DetailsPanel({ audio }: { audio: Schemas["AudioDetails"] }) {
  return (
    <section className="np-details" aria-label="Audio details">
      {audioDetails(audio).map((g) => (
        <div key={g.title}>
          <h2>{g.title}</h2>
          <dl>
            {g.rows.map((r) => (
              <div key={r.label} className="dr">
                <dt>{r.label}</dt>
                <dd>
                  {r.lossless && <span className="tag">Lossless</span>}
                  {r.tone ? <b className={r.tone}>{r.value}</b> : r.value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </section>
  );
}

/** The art, or the file details in its place; a click anywhere on it, or its info button, flips it. */
function ArtSquare({
  song,
  audio,
  open,
  flip,
}: {
  song: Pick<Song, "albumId" | "posterUrl">;
  audio?: Schemas["AudioDetails"];
  open: boolean;
  flip: () => void;
}) {
  const art = <AlbumArt id={song.albumId} src={song.posterUrl} cls="sq360" />;
  if (!audio) return <div className="np-art">{art}</div>;
  return (
    <div className="np-art flip" onClick={flip}>
      {open ? <DetailsPanel audio={audio} /> : art}
      <button type="button" className="np-info" aria-label="File details" aria-pressed={open}>
        <Icon name="info" size={16} />
      </button>
    </div>
  );
}

function SongNow({ m }: { m: Music }) {
  const s = m.q.current!;
  const { profile } = useSession();
  // Whether the art shows the file details; a visit to the page starts on the art.
  const [open, setOpen] = useState(false);
  const up = m.q.upNext.map((song, k) => ({ song, i: m.q.index + 1 + k }));
  // After a move by key, the focus follows the row.
  const focusAt = useRef(-1);
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (focusAt.current < 0) return;
    list.current?.children[focusAt.current]?.querySelector<HTMLElement>(".tr")?.focus();
    focusAt.current = -1;
  });
  const reorder = useReorder(up.length, (from, to) => {
    focusAt.current = to;
    m.move(up[from].i, up[to].i);
  });
  const last = up.at(-1)?.song;
  const adult = profile.kind === "adult";
  return (
    <>
      <span>
        <BackLink to={m.q.fromHref}>{m.q.from}</BackLink>
      </span>
      <div className="np-page">
        <section aria-label="Now playing">
          <ArtSquare song={s} audio={m.pb?.stream.audio} open={open} flip={() => setOpen(!open)} />
          <SongText s={s} />
          <div className="actions">
            <IconBtn
              label="Shuffle"
              icon="shuffle"
              pressed={m.q.shuffle}
              onClick={() => m.toggleShuffle()}
            />
            <IconBtn
              label="Repeat"
              icon="repeat"
              pressed={m.q.repeat}
              onClick={() => m.toggleRepeat()}
            />
            <FavoriteStar kind="song" id={s.id} />
            {adult ? <AddToPlaylist what={s.id} kind="music" /> : null}
            {adult ? <AddToStation what={s.id} kind="music" /> : null}
          </div>
          {m.error ? (
            <p className="err" role="alert">
              {m.error}
            </p>
          ) : null}
        </section>
        <section aria-label={NEXT_UP}>
          <div className="qhead">
            <h2>{NEXT_UP}</h2>
            <span className="sub">
              {join(`Playing from ${m.q.from}`, plural(up.length, "song"), minutes(m.q.upNextMs()))}
            </span>
            {up.length ? (
              <button type="button" className="link" onClick={() => m.clear()}>
                Clear
              </button>
            ) : null}
          </div>
          {up.length ? (
            <ol className="tracks" ref={list}>
              {up.map(({ song, i }, k) => (
                <SongRow
                  key={`${i}-${song.id}`}
                  art={<AlbumArt id={song.albumId} src={song.posterUrl} cls="sq36" />}
                  title={song.title}
                  sub={song.artistName}
                  ms={song.durationMs}
                  onPlay={() => void m.jump(i)}
                  onRemove={() => m.remove(i)}
                  reorder={reorder.props(k)}
                />
              ))}
            </ol>
          ) : (
            <p className="sub">Nothing up next.</p>
          )}
          {last ? (
            <p className="sub">
              Drag a song to reorder. The queue {m.q.repeat ? "starts over" : "ends"} after{" "}
              {last.title}.
            </p>
          ) : null}
        </section>
      </div>
    </>
  );
}

/** Now playing on a music station: one Stop, and Up next read only, from what the server says follows. */
function StationNow({ m }: { m: Music }) {
  const { s: st, onAir } = m.station!;
  const s = onAir.now?.song;
  const songs = onAir.upNext.filter((p) => p.song);
  return (
    <>
      <span>
        <BackLink to="/music?view=stations">Stations</BackLink>
      </span>
      <div className="np-page">
        <section aria-label="Now playing">
          {s ? (
            <AlbumArt id={s.albumId} src={s.posterUrl} cls="sq360" />
          ) : (
            <div className="art sq360 ident">
              <Logo size={64} />
              <b>{st.name}</b>
            </div>
          )}
          {s ? (
            <SongText s={s} />
          ) : (
            <div>
              <h1>{st.name}</h1>
              <p className="sub">{caption({ kind: "music", onAir })[0]}</p>
            </div>
          )}
          {m.error ? (
            <p className="err" role="alert">
              {m.error}
            </p>
          ) : null}
          <div className="actions">
            <IconBtn label="Stop" icon="stop" onClick={() => m.end()} />
          </div>
        </section>
        <section aria-label={NEXT_UP}>
          <div className="qhead">
            <h2>{NEXT_UP}</h2>
            <span className="sub">On {st.name}</span>
          </div>
          {songs.length ? (
            <ol className="tracks">
              {songs.map((p, k) => (
                <li key={k} className="qrow">
                  <div className="tr">
                    <AlbumArt id={p.song!.albumId} src={p.song!.posterUrl} cls="sq36" />
                    <b>
                      {programTitle(p)}
                      <span className="sub">{p.song!.artistName}</span>
                    </b>
                    <span className="t">{time(p.durationMs)}</span>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="sub">Nothing up next.</p>
          )}
          <p className="sub">
            The station sets the order. Songs cannot be skipped, reordered or removed.
          </p>
        </section>
      </div>
    </>
  );
}

export default function NowPlayingPage() {
  const m = useMusic();
  const navigate = useNavigate();
  const playing = !!(m?.station || m?.q.current);
  // A visit that began with something playing leaves for Music when the queue runs out.
  const [began] = useState(playing);
  useEffect(() => {
    if (began && !playing) void navigate("/music");
  }, [began, playing, navigate]);
  if (!m || !playing)
    return began ? null : (
      <>
        <p className="sub">Nothing is playing. </p>
        <Link to="/music">Open Music</Link>
      </>
    );
  return m.station ? <StationNow m={m} /> : <SongNow m={m} />;
}
