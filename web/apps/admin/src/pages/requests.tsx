// The request queue: every request for a title outside the library, with the actions that move
// one along, read again every 30 s while in view.
import { useDeferredValue, useState, type FormEvent } from "react";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { ok, type Schemas } from "@rabbit-ears/core";
import { Art, Dialog, ErrorLine, Field, messageOf, toast } from "@rabbit-ears/web-ui";
import {
  Card,
  Confirming,
  FormEnd,
  Grid,
  Header,
  Sub,
  Tag,
  When,
  type Col,
} from "../components/common";
import { useAdmin } from "../session";

type Request = Schemas["MediaRequest"];
type Status = Schemas["MediaRequestStatus"];

const REQUESTS_POLL_MS = 30_000;
const REASON_MAX = 500;
const PAGE = ["requests-page"];

const LABELS: Record<Status, string> = {
  pending: "Pending",
  approved: "Approved",
  processing: "Processing",
  failed: "Failed",
  declined: "Declined",
  available: "Available",
};
const TAGS: Record<Status, string | undefined> = {
  pending: "warn",
  approved: undefined,
  processing: "report",
  failed: "err",
  declined: "mute",
  available: "ok",
};
const ORDER = Object.keys(LABELS) as Status[];
// The statuses the caption counts: what is still open.
const OPEN: Status[] = ["pending", "approved", "processing", "failed"];
const DECLINABLE: Status[] = ["pending", "approved", "processing", "failed"];

const who = (r: Request) => (r.requesters ?? []).map((q) => q.name).join(", ");
const year = (r: Request) => r.releaseDate?.slice(0, 4);

function DeclineDialog({
  r,
  decline,
  close,
}: {
  r: Request;
  decline: (reason: string) => Promise<void>;
  close: () => void;
}) {
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string>();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await decline(reason.trim());
      close();
    } catch (x) {
      setErr(messageOf(x));
    }
  };
  return (
    <Dialog title="Decline request" onClose={close}>
      <p className="sub">
        {`${r.title}${year(r) ? ` (${year(r)})` : ""}, asked for by ${who(r) || "no one"}.`}
      </p>
      <form onSubmit={(e) => void submit(e)}>
        <Field
          label="Reason"
          hint={`Shown to the people who asked. ${REASON_MAX} characters at most.`}
        >
          <textarea
            className="in"
            rows={3}
            maxLength={REASON_MAX}
            placeholder="Why it was declined"
            value={reason}
            onChange={(e) => setReason(e.currentTarget.value)}
          />
        </Field>
        <ErrorLine message={err} />
        <FormEnd close={close} label="Decline" />
      </form>
    </Dialog>
  );
}

export default function RequestsPage() {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const [status, setStatus] = useState<Status | "">("");
  // The old rows stay while a new filter's answer comes.
  const shown = useDeferredValue(status);
  const [declining, setDeclining] = useState<Request>();
  const { data } = useSuspenseQuery({
    queryKey: [...PAGE, shown],
    staleTime: 0,
    // The server answers 403 while requests are off, so the list is read only while they are on.
    queryFn: async () => {
      const settings = await ok(api.GET("/settings"));
      if (!settings.requestsEnabled) return { settings, all: [], items: [] };
      const list = (s?: Status) =>
        ok(api.GET("/requests", { params: { query: s ? { status: s } : {} } })).then(
          (l) => l.items,
        );
      const all = await list();
      return { settings, all, items: shown ? await list(shown) : all };
    },
    refetchInterval: REQUESTS_POLL_MS,
  });
  const { settings, all, items } = data;
  const again = () => qc.invalidateQueries({ queryKey: PAGE });
  const change = async (r: Request, body: Schemas["MediaRequestUpdate"]) => {
    await ok(api.PATCH("/requests/{requestId}", { params: { path: { requestId: r.id } }, body }));
    await again();
  };
  const approve = (r: Request) => async () => {
    try {
      await change(r, { status: "approved" });
    } catch (x) {
      toast(messageOf(x));
    }
  };
  const cols: Col<Request>[] = [
    {
      name: "Title",
      cell: (r) => (
        <span className="who">
          <Art id={r.id} src={r.posterUrl} cls="th" />
          <span>
            <b>{r.title}</b>
            {year(r) ? <span className="sub">{year(r)}</span> : null}
          </span>
        </span>
      ),
      sort: (r) => r.title,
    },
    { name: "Kind", cell: (r) => (r.kind === "show" ? "Show" : "Movie") },
    {
      name: "Seasons",
      cell: (r) => (r.seasons.length ? r.seasons.map((s) => s.number).join(", ") : <Sub>-</Sub>),
      sort: (r) => r.seasons.length,
    },
    { name: "Requesters", cell: (r) => who(r) || <Sub>-</Sub>, sort: who },
    {
      name: "Status",
      cell: (r) => (
        <div>
          <Tag kind={TAGS[r.status]}>{LABELS[r.status]}</Tag>
          {r.importedAt && r.status !== "available" ? (
            <div className="sub">Imported, not found in the library</div>
          ) : null}
        </div>
      ),
      sort: (r) => ORDER.indexOf(r.status),
    },
    { name: "Reason", cell: (r) => r.reason || <Sub>-</Sub>, sort: (r) => r.reason ?? "" },
    { name: "Age", cell: (r) => <When iso={r.createdAt} />, sort: (r) => Date.parse(r.createdAt) },
    {
      name: "",
      cell: (r) => (
        <>
          {r.status === "pending" || r.status === "failed" ? (
            <button type="button" className="ib p" onClick={() => void approve(r)()}>
              {r.status === "failed" ? "Retry" : "Approve"}
            </button>
          ) : null}
          {DECLINABLE.includes(r.status) ? (
            <button type="button" className="ib" onClick={() => setDeclining(r)}>
              Decline
            </button>
          ) : null}
          <Confirming
            label="Delete"
            question={`Delete the request for ${r.title}? The people who asked lose it too.`}
            run={async () => {
              await ok(
                api.DELETE("/requests/{requestId}", { params: { path: { requestId: r.id } } }),
              );
              await again();
            }}
          />
        </>
      ),
    },
  ];
  if (!settings.requestsEnabled)
    return (
      <div className="stack">
        <Header title="Requests" caption="Off" />
        <p className="warn">
          Requests are off. Turn them on in <Link to="/settings">Settings</Link>.
        </p>
      </div>
    );
  const caption = OPEN.map((s) => [all.filter((r) => r.status === s).length, s] as const)
    .filter(([n]) => n)
    .map(([n, s]) => `${n} ${s}`)
    .join(" - ");
  return (
    <div className="stack">
      <Header title="Requests" caption={caption || "None open"} />
      {settings.requestsAutoApprove ? (
        <p className="sub">
          New requests are approved automatically. Change this in{" "}
          <Link to="/settings">Settings</Link>.
        </p>
      ) : null}
      <Card title="All requests">
        <div className="filters">
          <select
            className="in"
            aria-label="Status"
            value={status}
            onChange={(e) => setStatus(e.currentTarget.value as Status | "")}
          >
            <option value="">All statuses</option>
            {ORDER.map((s) => (
              <option key={s} value={s}>
                {LABELS[s]}
              </option>
            ))}
          </select>
        </div>
        <Grid
          cols={cols}
          items={items}
          empty={shown ? "None with this status." : "No requests yet."}
          rowKey={(r) => r.id}
        />
      </Card>
      {declining ? (
        <DeclineDialog
          r={declining}
          close={() => setDeclining(undefined)}
          decline={(reason) => change(declining, { status: "declined", ...(reason && { reason }) })}
        />
      ) : null}
    </div>
  );
}
