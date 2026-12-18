// Preferences > Troubleshooting: what this browser knows, two reports, and three ways to clear.
import { Fragment, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { ok } from "@rabbit-ears/core";
import { Dialog, ErrorLine, messageOf, reporter } from "@rabbit-ears/web-ui";
import { SECTIONS_KEY } from "../device";
import { useSession, type Session } from "../session";
import type { Snapshot } from "../player/capabilities";
import { deviceSnapshot } from "../player/device";
import { Heading } from "./ui";

/** The server keeps this much of a report's detail. */
const DETAIL = 4000;

type Line = [label: string, value: string];

const capabilityLines = (s: Snapshot): Line[] => [
  ["Network", s.network.discoveredLocally ? "Home network" : "Away"],
  [
    "Video",
    s.decoder.videoCodecs.map((c) => `${c.codec} ${c.maxWidth}×${c.maxHeight}`).join(", ") ||
      "None",
  ],
  ["HDR", s.display.hdrFormats.join(", ") || "SDR"],
  ["Display", `${s.display.width}×${s.display.height}`],
  ["Audio", `${s.audioRoute.channels} channels`],
];

export function detailLines({ health, me, profile }: Session, snap?: Snapshot): Line[] {
  const errors = reporter.recent.map((e) => `${e.at} ${e.context}: ${e.message}`);
  return [
    ["App version", `${health.version} (the web app is the server’s)`],
    ...(health.serverName ? [["Server name", health.serverName] as Line] : []),
    ["Server URL", location.origin],
    ["Server version", health.version],
    ["API version", health.version],
    ["Device", `${me.device.name} (${me.device.id})`],
    ...(me.household ? [["Household", me.household.name] as Line] : []),
    ["Profile", profile.name],
    ...(snap ? capabilityLines(snap) : []),
    ["Recent errors", errors.join("\n") || "None"],
  ];
}

/** The page as plain text, ending in the full capability snapshot. */
export const report = (s: Session, snap?: Snapshot) =>
  detailLines(s, snap)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n") + (snap ? `\nCapabilities: ${JSON.stringify(snap)}` : "");

function Confirm({
  title,
  body,
  label,
  close,
  run,
}: {
  title: string;
  body: string;
  label: string;
  close: () => void;
  run: () => void;
}) {
  return (
    <Dialog title={title} onClose={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          close();
          run();
        }}
      >
        <p className="sub">{body}</p>
        <div className="end">
          <button className="btn s" type="button" onClick={close}>
            Cancel
          </button>
          <button className="btn p danger" type="submit">
            {label}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export default function Troubleshooting() {
  const s = useSession();
  const navigate = useNavigate();
  const [snap, setSnap] = useState<Snapshot>();
  // A browser that cannot read its capabilities reports without them.
  const [read] = useState(() => deviceSnapshot().catch(() => undefined));
  useEffect(() => void read.then(setSnap), [read]);
  const [status, setStatus] = useState("");
  const [err, setErr] = useState<string>();
  const [asking, setAsking] = useState<"clear" | "reset">();
  const [connected, setConnected] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setConnected(navigator.onLine);
    window.addEventListener("online", on);
    window.addEventListener("offline", on);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", on);
    };
  }, []);

  const say = (m: string) => (setErr(undefined), setStatus(m));
  const fail = (x: unknown) => (setStatus(""), setErr(messageOf(x)));
  const text = async () => report(s, await read);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(await text());
      say("Copied");
    } catch (x) {
      fail(x);
    }
  };
  const send = async () => {
    try {
      const detail = (await text()).slice(0, DETAIL);
      await ok(
        s.api.POST("/client-errors", {
          body: {
            appVersion: s.health.version,
            osVersion: navigator.userAgent,
            entries: [
              {
                at: new Date().toISOString(),
                message: "Troubleshooting details",
                context: "troubleshooting",
                level: "troubleshooting",
                detail,
              },
            ],
          },
        }),
      );
      say("Sent to your server");
    } catch (x) {
      fail(x);
    }
  };
  const clear = () => {
    try {
      localStorage.removeItem(SECTIONS_KEY);
    } catch {
      /* storage blocked: nothing kept */
    }
    void navigate("/");
    void s.reload();
  };
  const reset = () => {
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch {
      /* storage blocked: nothing kept */
    }
    void navigate("/");
    s.signOut();
  };

  return (
    <>
      <Heading>Troubleshooting</Heading>
      <h3 className="sec">Details</h3>
      <div className="details">
        {detailLines(s, snap).map(([k, v]) => (
          <div className="row" key={k}>
            <b>{k}</b>
            <span className="sub">
              {v.split("\n").map((l, i) => (
                <Fragment key={i}>
                  {i ? <br /> : null}
                  {l}
                </Fragment>
              ))}
            </span>
          </div>
        ))}
      </div>
      <h3 className="sec">Reports</h3>
      <div className="end">
        {navigator.clipboard ? (
          <button className="btn s" type="button" onClick={() => void copy()}>
            Copy details
          </button>
        ) : null}
        <button className="btn s" type="button" onClick={() => void send()}>
          Send to server log
        </button>
      </div>
      <p className="sub" role="status">
        {status}
      </p>
      <ErrorLine message={err} />
      <div className="dangers">
        <h3 className="sec">Danger</h3>
        <div className="row">
          <span>
            <b>Clear cached data</b>
            <br />
            <span className="sub">
              {connected
                ? "Listings and the section list this browser kept."
                : "Needs a connection to your server"}
            </span>
          </span>
          <button
            className="btn s danger"
            type="button"
            disabled={!connected}
            onClick={() => setAsking("clear")}
          >
            Clear cached data…
          </button>
        </div>
        <div className="row">
          <span>
            <b>Reset</b>
            <br />
            <span className="warn">Nuke everything; the factory reset button.</span>
            <br />
            <span className="sub">Removes everything this browser keeps, then signs out.</span>
          </span>
          <button className="btn s danger" type="button" onClick={() => setAsking("reset")}>
            Reset…
          </button>
        </div>
      </div>
      {asking === "clear" ? (
        <Confirm
          title="Clear cached data?"
          body="This removes what this browser kept from your server and loads it again. You stay signed in, and your preferences stay."
          label="Clear"
          close={() => setAsking(undefined)}
          run={clear}
        />
      ) : null}
      {asking === "reset" ? (
        <Confirm
          title="Reset this browser?"
          body="This removes everything Rabbit Ears keeps on this browser, preferences included, and signs out."
          label="Reset"
          close={() => setAsking(undefined)}
          run={reset}
        />
      ) : null}
    </>
  );
}
