// The server at a glance: who is playing, its gauges, its libraries, what ran lately and what
// is running. Everything but the libraries is read again every few seconds while in view.
import { useState } from "react";
import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { ok, paged, type Api, type Schemas } from "@rabbit-ears/core";
import { bytes, libraryStats, share, timeLeft } from "@rabbit-ears/core/admin-format";
import { clock, VERDICT } from "@rabbit-ears/core/format";
import { runNow } from "@rabbit-ears/core/scan";
import { Icon, messageOf, toast } from "@rabbit-ears/web-ui";
import { Bar, Card, Gauge, Header, Sub, Table, Tag, When } from "../components/common";
import {
  knownFor,
  playingTitle,
  scansOf,
  target,
  type Known,
} from "../components/dashboard-lookups";
import { POLL_MS } from "../poll";
import { useAdmin } from "../session";

const ENCODER: Record<Schemas["VideoEncoder"], string> = {
  hardware: "Hardware encoder",
  software: "Software encoder",
  none: "",
};

async function nowPlaying(api: Api, k: Known) {
  const q = (offset: number) => ({ params: { query: { limit: 200, offset } } });
  const sessions = await ok(api.GET("/sessions", { params: { query: { active: true } } }));
  // A session of an account or a device not seen yet is the cue to read both lists again.
  if (sessions.items.some((s) => !k.who.has(s.accountId) || !k.dev.has(s.deviceId))) {
    const [accounts, devices] = await Promise.all([
      paged((o) => ok(api.GET("/accounts", q(o)))),
      paged((o) => ok(api.GET("/devices", q(o)))),
    ]);
    k.who = new Map(accounts.map((a) => [a.id, a.name]));
    k.dev = new Map(devices.map((d) => [d.id, d.name]));
  }
  return Promise.all(
    sessions.items.map(async (s) => ({
      s,
      who: k.who.get(s.accountId) ?? "Unknown",
      device: k.dev.get(s.deviceId) ?? "Unknown",
      name: (await playingTitle(api, s.itemId, k.titles)) ?? `Item ${s.itemId}`,
    })),
  );
}

async function conversionRows(api: Api, k: Known) {
  const conversions = await ok(
    api.GET("/conversions", { params: { query: { active: true, limit: 200 } } }),
  );
  return Promise.all(
    conversions.items.map(async (c) => {
      let itemId = k.files.get(c.mediaFileId);
      if (!k.files.has(c.mediaFileId)) {
        const f = await ok(
          api.GET("/media-files/{mediaFileId}", {
            params: { path: { mediaFileId: c.mediaFileId } },
          }),
        );
        k.files.set(c.mediaFileId, (itemId = f.itemId));
      }
      const name =
        (await playingTitle(api, itemId, k.titles)) ??
        (itemId === undefined ? "Untitled" : `Item ${itemId}`);
      const left = timeLeft(c.secondsLeft);
      return {
        id: c.id,
        name,
        detail: [
          "Download",
          target(c),
          ...(c.status === "queued" ? ["Queued"] : []),
          ...(left ? [left] : []),
        ],
        progress: c.progress,
      };
    }),
  );
}

function Gauges({ s }: { s: Schemas["ServerStats"] }) {
  const pct = Math.round(s.cpuPercent);
  const [used, of] = share(s.memoryUsedBytes, s.memoryTotalBytes);
  const [stored, ofStored] = share(s.storageUsedBytes, s.storageTotalBytes);
  return (
    <div className="gauges">
      <Gauge name="CPU" value={String(pct)} unit="%" fraction={pct / 100} />
      <Gauge
        name="Memory"
        value={used}
        unit={of}
        fraction={s.memoryUsedBytes / s.memoryTotalBytes}
      />
      <Gauge
        name="Storage"
        value={stored}
        unit={ofStored}
        fraction={s.storageUsedBytes / s.storageTotalBytes}
        caption={`${bytes(s.storageTotalBytes - s.storageUsedBytes)} free`}
      />
      <Gauge
        name="Transcodes"
        value={String(s.activeTranscodes)}
        unit={` of ${s.maxTranscodes}`}
        fraction={s.activeTranscodes / (s.maxTranscodes || 1)}
        caption="Video transcodes running"
      />
    </div>
  );
}

function ScanButton({ task }: { task?: Schemas["Task"] }) {
  const { api } = useAdmin();
  const [state, setState] = useState<"idle" | "busy" | "queued">("idle");
  return (
    <button
      type="button"
      className="ib"
      disabled={!task || state !== "idle"}
      onClick={async () => {
        setState("busy");
        try {
          await runNow(api, task!);
          setState("queued");
        } catch (x) {
          setState("idle");
          toast(messageOf(x));
        }
      }}
    >
      {state === "queued" ? "Queued" : "Scan"}
    </button>
  );
}

export default function DashboardPage() {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const k = knownFor(api);
  const { data: stats } = useSuspenseQuery({
    queryKey: ["stats"],
    staleTime: 0,
    queryFn: () => ok(api.GET("/stats")),
    refetchInterval: POLL_MS,
  });
  const { data: libs } = useSuspenseQuery({
    queryKey: ["libraries"],
    staleTime: 0,
    queryFn: () => ok(api.GET("/libraries")),
  });
  const { data: tasks } = useSuspenseQuery({
    queryKey: ["tasks"],
    staleTime: 0,
    queryFn: () => ok(api.GET("/tasks", { params: { query: { limit: 200 } } })),
    refetchInterval: POLL_MS,
  });
  const { data: playing } = useSuspenseQuery({
    queryKey: ["sessions-active"],
    staleTime: 0,
    queryFn: () => nowPlaying(api, k),
    refetchInterval: POLL_MS,
  });
  // The dashboard opens without the conversions when they fail to load; the poll asks again.
  const { data: converting = [] } = useQuery({
    queryKey: ["conversions-active"],
    staleTime: 0,
    queryFn: () => conversionRows(api, k),
    refetchInterval: POLL_MS,
  });
  const scans = scansOf(tasks.items);
  const running = tasks.items.filter((t) => t.lastRun?.status === "running");
  const recent = tasks.items
    .flatMap((t) => (t.lastRun ? [{ t, r: t.lastRun }] : []))
    .sort((a, b) => Date.parse(b.r.startedAt) - Date.parse(a.r.startedAt))
    .slice(0, 8);
  const stop = async (id: string) => {
    try {
      await ok(api.DELETE("/sessions/{sessionId}", { params: { path: { sessionId: id } } }));
      await qc.invalidateQueries({ queryKey: ["sessions-active"] });
    } catch (x) {
      toast(messageOf(x));
    }
  };
  return (
    <div className="stack">
      <Header
        title="Dashboard"
        caption={new Date().toLocaleString([], { dateStyle: "full", timeStyle: "short" })}
      >
        <a className="ib p" href="/" target="_blank" rel="noopener">
          Open web client
          <Icon name="out" size={12} />
        </a>
      </Header>
      <Card title="Now playing">
        <Table
          cols={["Who", "Playing", "Device", "Stream", "Position", ""]}
          empty="Nothing playing."
          rows={playing.map(({ s, who, name, device }) => {
            const verdict = s.plan[s.currentEntry]?.verdict ?? "direct_play";
            return [
              who,
              name,
              device,
              <span key="stream">
                <Tag kind={verdict === "direct_play" ? "ok" : "warn"}>{VERDICT[verdict]}</Tag>{" "}
                <Sub>
                  {[ENCODER[s.videoEncoder], s.transcodeReason].filter(Boolean).join(" · ")}
                </Sub>
              </span>,
              <Sub key="at">{clock(s.positionMs / 1000)}</Sub>,
              <button
                key="stop"
                type="button"
                className="ib"
                aria-label="Stop"
                title="Stop"
                onClick={() => void stop(s.id)}
              >
                <Icon name="stop" size={14} />
              </button>,
            ];
          })}
        />
      </Card>
      <Gauges s={stats} />
      <div className="cols">
        <Card title="Libraries">
          <Table
            cols={["Library", "Contents", "Last scan", ""]}
            empty="No libraries yet."
            rows={libs.items.map((l) => [
              l.name,
              <Sub key="c">{libraryStats(l.kind, l.stats)}</Sub>,
              <When key="w" iso={l.lastScannedAt} />,
              <ScanButton key="s" task={scans.get(l.id)} />,
            ])}
          />
        </Card>
        <Card title="Recent activity">
          {recent.length ? (
            recent.map(({ t, r }) => (
              <div key={t.id}>
                <When iso={r.startedAt} /> <b>{t.name}</b> {r.status}
                {r.summary ? <div className="sub">{r.summary}</div> : null}
              </div>
            ))
          ) : (
            <p className="sub">No activity yet.</p>
          )}
        </Card>
      </div>
      <Card title="Running tasks">
        {running.length || converting.length ? (
          <>
            {running.map((t) => {
              const left = timeLeft(t.lastRun!.secondsLeft);
              return (
                <div key={t.id}>
                  <div>
                    {t.name}
                    {left ? (
                      <>
                        {" "}
                        <Sub>· {left}</Sub>
                      </>
                    ) : null}
                  </div>
                  <Bar fraction={t.lastRun!.progress} />
                </div>
              );
            })}
            {converting.map((c) => (
              <div key={c.id}>
                <div>
                  {c.name} <Sub>· {c.detail.join(" · ")}</Sub>
                </div>
                <Bar fraction={c.progress} />
              </div>
            ))}
          </>
        ) : (
          <p className="sub">Nothing running.</p>
        )}
      </Card>
    </div>
  );
}
