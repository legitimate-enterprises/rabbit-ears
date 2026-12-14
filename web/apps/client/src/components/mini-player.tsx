// The bar under every page while a song or a music station plays. The shell mounts it after every
// page but the bare ones; music pauses under /play and /tune, which are bare.
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { clock } from "@rabbit-ears/core/format";
import { caption } from "@rabbit-ears/core/stations";
import { Icon, Logo } from "@rabbit-ears/web-ui";
import { AlbumArt } from "../music/tiles";
import { music, resetMusic, useMusic, type Music } from "../music/engine";
import { useSession } from "../session";

const clockOf = (a: HTMLAudioElement) => ({ now: a.currentTime, length: a.duration });
const soundOf = (a: HTMLAudioElement) => (a.muted ? 0 : a.volume);

/** The element's position and length, as it plays. */
function useClock(a: HTMLAudioElement) {
  const [t, setT] = useState(() => clockOf(a));
  useEffect(() => {
    const read = () => setT(clockOf(a));
    a.addEventListener("timeupdate", read);
    a.addEventListener("loadedmetadata", read);
    return () => {
      a.removeEventListener("timeupdate", read);
      a.removeEventListener("loadedmetadata", read);
    };
  }, [a]);
  return t;
}

/** The element's volume, 0 while muted. */
function useSound(a: HTMLAudioElement) {
  const [v, setV] = useState(() => soundOf(a));
  useEffect(() => {
    const read = () => setV(soundOf(a));
    a.addEventListener("volumechange", read);
    return () => a.removeEventListener("volumechange", read);
  }, [a]);
  return v;
}

const Ib = ({ label, icon, on }: { label: string; icon: string; on: () => void }) => (
  <button type="button" className="pb" aria-label={label} title={label} onClick={on}>
    <Icon name={icon} size={18} />
  </button>
);

function Mini({ m }: { m: Music }) {
  const a = m.audio;
  const t = useClock(a);
  const sound = useSound(a);
  const st = m.station;
  const s = st ? st.onAir.now?.song : m.q.current;
  const length = Number.isFinite(t.length) ? t.length : (s?.durationMs ?? 0) / 1000;
  const pct = length ? `${(t.now / length) * 100}%` : "0%";
  return (
    <div className="mini" role="region" aria-label="Music player">
      <Link className="np" to="/now-playing" title="Now playing">
        <span>
          {s ? (
            <AlbumArt id={s.albumId} src={s.posterUrl} cls="sq40" />
          ) : (
            <div className="art sq40 ident">
              <Logo size={20} />
            </div>
          )}
        </span>
        <span>
          <b>{s?.title ?? st!.s.name}</b>
          <span className={`sub${m.error ? " err" : ""}`}>
            {m.error ||
              (st
                ? s
                  ? `${s.artistName} · ${st.s.name}`
                  : caption({ kind: "music", onAir: st.onAir })[0]
                : `${s!.artistName} · ${s!.albumTitle}`)}
          </span>
        </span>
      </Link>
      <div className="mctl">
        {st ? (
          <Ib label="Stop" icon="stop" on={() => m.end()} />
        ) : (
          <>
            <Ib label="Previous" icon="prev" on={() => void m.prev()} />
            <Ib
              label={m.playing ? "Pause" : "Play"}
              icon={m.playing ? "pause" : "play"}
              on={() => m.toggle()}
            />
            <Ib label="Next" icon="next" on={() => void m.next()} />
            <Ib label="Stop" icon="stop" on={() => m.end()} />
          </>
        )}
      </div>
      <div className="mtime">
        <span className="tm">{clock(t.now)}</span>
        {st ? (
          <div className="bar">
            <div style={{ width: pct }} />
          </div>
        ) : (
          <input
            className="seekbar"
            type="range"
            min={0}
            max={Math.round(length)}
            step={1}
            value={Math.round(t.now)}
            aria-label="Seek"
            aria-valuetext={`${clock(t.now)} of ${clock(length)}`}
            style={{ "--p": pct } as React.CSSProperties}
            onChange={(e) => m.seek(Number(e.target.value))}
          />
        )}
        <span className="tm">{clock(length)}</span>
      </div>
      <button
        type="button"
        className="pb"
        aria-label={a.muted ? "Unmute" : "Mute"}
        title={a.muted ? "Unmute" : "Mute"}
        onClick={() => m.toggleMute()}
      >
        <Icon name="vol" size={18} />
      </button>
      <input
        className="volume"
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={sound}
        aria-label="Volume"
        onChange={(e) => m.setVolume(Number(e.target.value))}
      />
    </div>
  );
}

export function MiniPlayer() {
  const { profile } = useSession();
  const m = useMusic();
  const mine = m?.profileId === profile.id;
  // Another profile's queue is not this one's.
  useEffect(() => {
    if (m && !mine) resetMusic();
  }, [m, mine]);
  // Leaving for the video player or a station's tuner, which have no bar, pauses the music.
  useEffect(
    () => () => {
      if (/^\/(play|tune)\//.test(location.pathname)) music()?.pause();
    },
    [],
  );
  if (!m || !mine || (!m.station && !m.q.current)) return null;
  return <Mini m={m} />;
}
