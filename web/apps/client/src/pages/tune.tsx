// Tuned in. A video station plays its live stream in the player; off the air it shows its own
// screen and asks again when the next program starts. A music station plays in the music engine,
// and the page gives way to Now playing.
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ApiError, ok } from "@rabbit-ears/core";
import { caption, tuneIn, untilMs, type OnAir, type Station } from "@rabbit-ears/core/stations";
import { Icon, Logo, messageOf, report } from "@rabbit-ears/web-ui";
import { useSession } from "../session";
import { seams as wired, type LiveSession, type StationSeams } from "../stations/seams";

type Phase =
  | { at: "loading" }
  | { at: "failed"; error: unknown }
  | { at: "live"; station: Station; session: LiveSession }
  | { at: "off"; station: Station; onAir: OnAir; resumesAt?: string };

/** The player's screen when its session could not start: why, and a way Home. */
function CannotPlay({ error }: { error: unknown }) {
  useEffect(() => report("player", error), [error]);
  const msg =
    error instanceof ApiError && error.status === 409
      ? "No way to play this on this device."
      : messageOf(error);
  return (
    <div className="player">
      <div className="fail">
        <p className="err" role="alert">
          {msg}
        </p>
        <Link className="btn s" to="/">
          Home
        </Link>
      </div>
    </div>
  );
}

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

export default function TunePage({ seams = wired }: { seams?: StationSeams }) {
  const stationId = useParams().id!;
  const { api } = useSession();
  const navigate = useNavigate();
  const [phase, setPhase] = useState<Phase>({ at: "loading" });
  // Asks again: bumped when the next program's start has come.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // Set on leaving: whatever finishes after that is dropped, and a session it started ended.
    let left = false;
    const fail = (error: unknown) => !left && setPhase({ at: "failed", error });
    void (async () => {
      const station = await ok(
        api.GET("/stations/{stationId}", { params: { path: { stationId } } }),
      );
      if (left) return;
      if (station.kind === "music") {
        seams.tuneMusic?.(station);
        // In place of this entry: Back from Now playing must not land here and tune in again.
        void navigate("/now-playing", { replace: true });
        return;
      }
      const start = seams.startLive;
      if (!start || !seams.LivePlayer) throw new Error("Live playback is not available.");
      const t = await tuneIn(api, stationId, () => start(api, stationId));
      // Left while tuning in: the session would play unseen.
      if (left) {
        if (t.state === "on_air") void t.session.end().catch(() => {});
        return;
      }
      setPhase(
        t.state === "on_air"
          ? { at: "live", station, session: t.session }
          : { at: "off", station, onAir: t.onAir, resumesAt: t.resumesAt },
      );
    })().catch(fail);
    return () => void (left = true);
  }, [api, stationId, attempt, seams, navigate]);

  // Off the air, asks again when the next program starts.
  const resumesAt = phase.at === "off" ? phase.resumesAt : undefined;
  useEffect(() => {
    const wait = untilMs(resumesAt);
    if (wait === undefined) return;
    const again = () => setAttempt((n) => n + 1);
    const timer = setTimeout(again, wait);
    // A hidden tab's timer fires late, and a sleeping device's not at all: back in view, a
    // start already passed asks at once.
    const seen = () =>
      document.visibilityState === "visible" && untilMs(resumesAt)! <= 1000 && again();
    document.addEventListener("visibilitychange", seen);
    return () => (clearTimeout(timer), document.removeEventListener("visibilitychange", seen));
  }, [resumesAt]);

  if (phase.at === "failed") return <CannotPlay error={phase.error} />;
  if (phase.at === "off") return <OffAir s={phase.station} onAir={phase.onAir} />;
  if (phase.at === "live") {
    const Player = seams.LivePlayer!;
    return <Player station={phase.station} session={phase.session} />;
  }
  return <p className="sub">Loading</p>;
}
