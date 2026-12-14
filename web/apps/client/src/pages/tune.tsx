// Tuned in. A video station plays its live stream in the player; off the air it shows its own
// screen and asks again when the next program starts. A music station plays in the music engine,
// and the page gives way to Now playing.
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { ok } from "@rabbit-ears/core";
import { caption, untilMs, type OnAir, type Station } from "@rabbit-ears/core/stations";
import { Icon, Logo } from "@rabbit-ears/web-ui";
import { musicFor } from "../music/engine";
import { useLifetime } from "../player/lifetime";
import { tuneStation } from "../player/playback";
import {
  CannotPlay,
  cannotPlayMessage,
  Player,
  stationPlay,
  type Prepared,
} from "../player/player";
import { useSession } from "../session";

type Phase =
  | { at: "loading" }
  | { at: "failed"; message: string }
  | { at: "live"; p: Prepared }
  | { at: "off"; station: Station; onAir: OnAir; resumesAt?: string };

/** The station's own screen between programs and off schedule. */
function OffAir({ s, onAir }: { s: Station; onAir: OnAir }) {
  const navigate = useNavigate();
  return (
    <div className="player offair">
      <div className="ph">
        <button
          className="pb"
          type="button"
          aria-label="Back"
          title="Back"
          onClick={() => void (history.length > 1 ? navigate(-1) : navigate("/"))}
        >
          <Icon name="back" size={24} />
        </button>
        <b className="t">{s.name}</b>
      </div>
      <div className="idbody">
        {s.imageUrl ? (
          <div className="art sq240" aria-hidden="true" data-art={s.imageUrl} />
        ) : (
          <Logo size={96} />
        )}
        <h1>{s.name}</h1>
        <p>{caption({ kind: s.kind, onAir })[0]}</p>
      </div>
    </div>
  );
}

export default function TunePage() {
  const stationId = useParams().id!;
  // Tunes in again: bumped when the next program's start has come, or the live stream ends.
  const [attempt, setAttempt] = useState(0);
  return (
    <TuneScreen
      key={`${stationId}/${attempt}`}
      stationId={stationId}
      retune={() => setAttempt((n) => n + 1)}
    />
  );
}

function TuneScreen({ stationId, retune }: { stationId: string; retune: () => void }) {
  const { api, profile } = useSession();
  const navigate = useNavigate();
  const video = useRef<HTMLVideoElement>(null);
  const [phase, setPhase] = useState<Phase>({ at: "loading" });

  useLifetime(() => {
    // Set on leaving: whatever finishes after that is dropped, and a session it started ended.
    let left = false;
    let prepared: Prepared | undefined;
    void (async () => {
      const station = await ok(
        api.GET("/stations/{stationId}", { params: { path: { stationId } } }),
      );
      if (left) return;
      if (station.kind === "music") {
        void musicFor(api, profile.id).tune(station);
        // In place of this entry: Back from Now playing must not land here and tune in again.
        void navigate("/now-playing", { replace: true });
        return;
      }
      const t = await tuneStation(api, stationId);
      // Left while tuning in: the session would play unseen.
      if (left) {
        if (t.state === "on_air") void t.session.end().catch(() => {});
        return;
      }
      if (t.state !== "on_air")
        return setPhase({ at: "off", station, onAir: t.onAir, resumesAt: t.resumesAt });
      prepared = stationPlay({ station, pb: t.session, retune });
      setPhase({ at: "live", p: prepared });
    })().catch((e: unknown) => !left && setPhase({ at: "failed", message: cannotPlayMessage(e) }));
    return () => {
      left = true;
      // A player that never opened leaves its session to this.
      if (prepared && !prepared.claimed) void prepared.pb.end().catch(() => {});
    };
  });

  // Off the air, asks again when the next program starts.
  const resumesAt = phase.at === "off" ? phase.resumesAt : undefined;
  useEffect(() => {
    const wait = untilMs(resumesAt);
    if (wait === undefined) return;
    const timer = setTimeout(retune, wait);
    // A hidden tab's timer fires late, and a sleeping device's not at all: back in view, a
    // start already passed asks at once.
    const seen = () =>
      document.visibilityState === "visible" && untilMs(resumesAt)! <= 1000 && retune();
    document.addEventListener("visibilitychange", seen);
    return () => (clearTimeout(timer), document.removeEventListener("visibilitychange", seen));
  }, [resumesAt, retune]);

  if (phase.at === "failed") return <CannotPlay message={phase.message} />;
  if (phase.at === "off") return <OffAir s={phase.station} onAir={phase.onAir} />;
  if (phase.at === "live") return <Player p={phase.p} video={video} />;
  return <p className="sub">Loading</p>;
}
