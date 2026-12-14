// The card over a paused player while everyone is waited for: shown only once a hold has lasted
// HOLD_SHOW_MS, ticked for everyone as all start, then faded; gone at once when the start is
// cancelled.
import "@rabbit-ears/web-ui/together.css";
import { useEffect, useState } from "react";
import type { HoldRow, Together } from "@rabbit-ears/core/together";

/** Each hold status's details, as every client words them. */
const DETAILS: Record<HoldRow["status"], string> = {
  opening: "opening the player",
  starting: "starting the stream",
  buffering: "buffering",
  ready: "ready",
  not_responding: "not responding",
};

const Ring = () => (
  <circle cx="16" cy="16" r="15" fill="none" stroke="rgba(255,255,255,.12)" strokeWidth="3" />
);
/** The launch splash's marks: a thin ring, a spinning half ring, a ticked amber circle. */
function Mark({ status }: { status: HoldRow["status"] }) {
  const spin = status === "starting" || status === "buffering";
  return (
    <svg className="mark" viewBox="0 0 32 32" aria-hidden="true">
      {status === "ready" ? (
        <>
          <circle cx="16" cy="16" r="16" fill="var(--amber)" />
          <path
            d="M9.5 16.5l4.5 4.5 8.5-10"
            fill="none"
            stroke="#1C1C1E"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : (
        <Ring />
      )}
      {spin ? (
        <path
          className="spin"
          d="M31 16A15 15 0 0 1 1 16"
          fill="none"
          stroke="var(--amber)"
          strokeWidth="3"
          strokeLinecap="round"
        />
      ) : null}
    </svg>
  );
}

/** How long a hold lasts before the card shows, and how long the card stays ticked as all start. */
const HOLD_SHOW_MS = 1000;
const HOLD_DONE_MS = 500;

interface View {
  shown: boolean;
  done: boolean;
  rows: HoldRow[];
}

/** The card's rule, painted with every shared state the player hears. */
function holdPainter(set: (v: View) => void) {
  let v: View = { shown: false, done: false, rows: [] };
  let holdId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const put = (next: Partial<View>) => set((v = { ...v, ...next }));
  const paint = (wt: Together) => {
    const hold = wt.status === "ended" ? undefined : wt.hold;
    if (hold) {
      if (hold.id !== holdId && (!v.shown || v.done)) {
        clearTimeout(timer);
        put({ shown: false, done: false });
        timer = setTimeout(() => put({ shown: true }), HOLD_SHOW_MS);
      }
      holdId = hold.id;
      return put({ rows: hold.devices });
    }
    holdId = undefined;
    clearTimeout(timer);
    if (!v.shown || v.done) return;
    if (!wt.playing) return put({ shown: false });
    put({ done: true, rows: v.rows.map((d) => ({ ...d, status: "ready" })) });
    timer = setTimeout(() => put({ shown: false, done: false }), HOLD_DONE_MS + 300);
  };
  return { paint, stop: () => clearTimeout(timer) };
}

/** The card and its paint, which takes every shared state the player hears, the latest last. */
export function useHoldCard() {
  const [view, setView] = useState<View>({ shown: false, done: false, rows: [] });
  const [card] = useState(() => holdPainter(setView));
  useEffect(() => card.stop, [card]);
  return {
    paint: card.paint,
    el: (
      <div className={`wthold${view.done ? " done" : ""}`} role="status" hidden={!view.shown}>
        <div className="card">
          <div className="title">Waiting for everyone</div>
          <div className="sub">Playback starts when everyone is ready.</div>
          <div className="rows">
            {view.rows.map((d, i) => (
              <div key={i} className={`row${d.status === "not_responding" ? " gone" : ""}`}>
                <Mark status={d.status} />
                <span className="who">
                  {d.name}
                  {d.deviceName ? <span className="dev">{` · ${d.deviceName}`}</span> : null}
                </span>
                <span className="what">{`(${DETAILS[d.status]})`}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    ),
  };
}
