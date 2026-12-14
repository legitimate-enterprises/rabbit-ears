// The server's log: filtered by level, source, platform, time and text, newest first, a page at
// a time, with details on the entries that have them. Today's first page follows the log live.
import {
  Fragment,
  useDeferredValue,
  useEffect,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";
import { useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { ok, type Schemas } from "@rabbit-ears/core";
import { local } from "@rabbit-ears/core/admin-format";
import { Input, messageOf, toast } from "@rabbit-ears/web-ui";
import { Card, Header, Tag } from "../components/common";
import { useAdmin } from "../session";

type Entry = Schemas["LogEntry"];

const LEVELS: [string, string][] = [
  ["", "All"],
  ["info", "Info"],
  ["warn", "Warning"],
  ["error", "Error"],
  ["troubleshooting", "Troubleshooting"],
];
const SOURCES: [string, string][] = [
  ["", "All"],
  ["scan", "Scanner"],
  ["tmdb", "Metadata"],
  ["playback", "Playback"],
  ["transcode", "Transcode"],
  ["task", "Tasks"],
  ["auth", "Auth"],
  ["http", "HTTP"],
  ["server", "Server"],
  ["client", "Clients"],
];
const PLATFORMS: [string, string][] = [
  ["", "All platforms"],
  ["web", "Web"],
  ["ios", "iOS"],
  ["macos", "macOS"],
  ["tvos", "Apple TV"],
  ["android", "Android"],
  ["roku", "Roku"],
];
export const platformName = (p: string) => PLATFORMS.find(([v]) => v === p)?.[1] ?? p;
const WINDOWS: [string, string, number][] = [
  ["today", "Today", 0],
  ["hour", "Last hour", 3600e3],
  ["week", "Last 7 days", 7 * 86400e3],
  ["month", "Last 30 days", 30 * 86400e3],
];
const LEVEL_TAG: Record<string, [string, string]> = {
  debug: ["Debug", ""],
  info: ["Info", ""],
  warn: ["Warning", "warn"],
  error: ["Error", "err"],
  troubleshooting: ["Troubleshooting", "report"],
};
const PAGE = 100;
const POLL_MS = 5000;
const KINDS: Record<Schemas["LogRefKind"], string> = {
  profile: "Profile",
  household: "Household",
  device: "Device",
  device_link: "Device link",
  library: "Library",
  session: "Session",
  task: "Task",
  conversion: "Conversion",
  sso_provider: "Single sign-on provider",
  api_key: "API key",
};

type Filters = { level: string; source: string; platform: string; time: string; q: string };

// The parts are text and references the server made; text is only ever text.
const message = (e: Entry): ReactNode =>
  e.parts?.map((p, i) =>
    p.ref ? (
      <span key={i} className="ref" title={`${KINDS[p.ref.kind] ?? p.ref.kind} · ${p.ref.id}`}>
        {p.ref.name || p.ref.id.slice(0, 8)}
      </span>
    ) : (
      <Fragment key={i}>{p.text ?? ""}</Fragment>
    ),
  ) ?? e.message;

const queryOf = (f: Filters) => {
  const w = WINDOWS.find(([v]) => v === f.time)!;
  // The start of the local day for Today.
  const since = w[2] ? new Date(Date.now() - w[2]) : new Date(new Date().setHours(0, 0, 0, 0));
  return {
    ...(f.level && { level: f.level as Schemas["LogLevel"] }),
    ...(f.source && { source: f.source }),
    ...(f.platform && { platform: f.platform as Schemas["Platform"] }),
    since: since.toISOString(),
    ...(f.q.trim() && { q: f.q.trim() }),
  };
};

function Select({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: [string, string][];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <select
      className="in"
      aria-label={label}
      value={value}
      onChange={(e: ChangeEvent<HTMLSelectElement>) => onChange(e.currentTarget.value)}
    >
      {options.map(([v, t]) => (
        <option key={v} value={v}>
          {t}
        </option>
      ))}
    </select>
  );
}

function Row({
  e,
  time,
  open,
  toggle,
}: {
  e: Entry;
  time: string;
  open: boolean;
  toggle: () => void;
}) {
  const [label, kind] = LEVEL_TAG[e.level] ?? [e.level, ""];
  const c = e.client;
  const detail = !!(e.ffmpegCommand || e.transcodeReason || c);
  return (
    <>
      <tr>
        <td className="mono">
          {time === "today" || time === "hour" ? new Date(e.at).toLocaleTimeString() : local(e.at)}
        </td>
        <td>
          <Tag kind={kind || undefined}>{label}</Tag>
        </td>
        <td>{c ? `${platformName(c.platform)} app` : e.source}</td>
        <td>
          {message(e)}
          {detail ? (
            <>
              {" "}
              <button type="button" className="ib" aria-expanded={open} onClick={toggle}>
                {open ? "Hide details" : "Show details"}
              </button>
            </>
          ) : null}
        </td>
      </tr>
      {detail && open ? (
        <tr className="detail">
          <td colSpan={4}>
            {e.ffmpegCommand ? <pre>{e.ffmpegCommand}</pre> : null}
            {e.transcodeReason ? <p className="sub">{e.transcodeReason}</p> : null}
            {c ? (
              <>
                <p className="sub">{`Rabbit Ears ${c.appVersion} on ${c.osVersion} · In ${c.context}`}</p>
                <p className="sub">
                  {`Device: ${c.deviceName ?? "removed"} · Profile: ${c.profileName ?? "removed"}`}
                </p>
                {c.detail ? (
                  e.level === "troubleshooting" ? (
                    <pre className="report">{c.detail}</pre>
                  ) : (
                    <pre>{c.detail}</pre>
                  )
                ) : null}
              </>
            ) : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}

export default function LogsPage() {
  const { api } = useAdmin();
  const [f, setF] = useState<Filters>({
    level: "",
    source: "",
    platform: "",
    time: "today",
    q: "",
  });
  // The text applies 300 ms after its last keystroke; the rest apply as chosen.
  const [text, setText] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setF((x) => (x.q === text ? x : { ...x, q: text })), 300);
    return () => clearTimeout(t);
  }, [text]);
  // The old entries stay while a new filter's answer comes.
  const shown = useDeferredValue(f);
  const logs = useSuspenseInfiniteQuery({
    queryKey: ["logs", shown],
    staleTime: 0,
    queryFn: ({ pageParam }) =>
      ok(
        api.GET("/logs", {
          params: { query: { ...queryOf(shown), limit: PAGE, offset: pageParam } },
        }),
      ),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextOffset,
    // Live tail: only the first page refreshes, and only while it is what is shown.
    refetchInterval: (q) =>
      shown.time === "today" && !text && (q.state.data?.pages.length ?? 1) === 1 ? POLL_MS : false,
  });
  const entries = logs.data.pages.flatMap((p) => p.items);
  const more = logs.hasNextPage;
  const [open, setOpen] = useState(new Set<string>());
  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  const download = async () => {
    try {
      const body = await ok(
        api.GET("/logs/download", { params: { query: queryOf(shown) }, parseAs: "text" }),
      );
      const href = URL.createObjectURL(new Blob([body], { type: "text/plain" }));
      const a = Object.assign(document.createElement("a"), {
        href,
        download: "rabbit-ears-logs.txt",
      });
      a.click();
      URL.revokeObjectURL(href);
    } catch (x) {
      toast(messageOf(x));
    }
  };
  return (
    <div className="stack">
      <Header title="Logs" caption="">
        <button type="button" className="ib" onClick={() => void download()}>
          Download
        </button>
      </Header>
      <Card title="Log entries">
        <div className="filters">
          <Select
            label="Level"
            options={LEVELS}
            value={f.level}
            onChange={(level) => setF({ ...f, level })}
          />
          <Select
            label="Source"
            options={SOURCES}
            value={f.source}
            onChange={(source) => setF({ ...f, source })}
          />
          <Select
            label="Platform"
            options={PLATFORMS}
            value={f.platform}
            onChange={(platform) => setF({ ...f, platform })}
          />
          <Select
            label="Time"
            options={WINDOWS.map(([v, t]) => [v, t])}
            value={f.time}
            onChange={(time) => setF({ ...f, time })}
          />
          <Input
            type="search"
            placeholder="Search messages"
            aria-label="Search messages"
            value={text}
            onChange={(e) => setText(e.currentTarget.value)}
          />
          <span className="sub">{`${entries.length}${more ? "+" : ""} ${entries.length === 1 ? "entry" : "entries"}`}</span>
        </div>
        <div>
          {entries.length ? (
            <table>
              <thead>
                <tr>
                  {["Time", "Level", "Source", "Message"].map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <Row
                    key={e.id}
                    e={e}
                    time={shown.time}
                    open={open.has(e.id)}
                    toggle={() => toggle(e.id)}
                  />
                ))}
              </tbody>
            </table>
          ) : (
            <p className="sub">No entries match.</p>
          )}
          {more ? (
            <button type="button" className="ib" onClick={() => void logs.fetchNextPage()}>
              Load older
            </button>
          ) : null}
        </div>
      </Card>
    </div>
  );
}
