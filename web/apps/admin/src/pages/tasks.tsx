// Background tasks: what runs now, what is scheduled and what ran, read again every few seconds
// while in view, with Run now per task and one switch that pauses the schedule.
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { TRY_AGAIN } from "@rabbit-ears/core/copy";
import { ok, type Schemas } from "@rabbit-ears/core";
import { every, local, timeLeft } from "@rabbit-ears/core/admin-format";
import { runNow } from "@rabbit-ears/core/scan";
import { messageOf, toast } from "@rabbit-ears/web-ui";
import { Bar, Card, Grid, Header, Sub, Tag, When, type Col } from "../components/common";
import { POLL_MS } from "../poll";
import { useAdmin } from "../session";

type Task = Schemas["Task"];

// Missing values sort last when ascending.
const NONE = 1e15;

const status = (t: Task) =>
  !t.lastRun ? (
    <Sub>Never</Sub>
  ) : t.lastRun.status === "running" ? (
    <Tag kind="warn">Running</Tag>
  ) : t.lastRun.status === "succeeded" ? (
    <Tag kind="ok">OK</Tag>
  ) : (
    <Tag kind="err">Failed</Tag>
  );

export default function TasksPage() {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const { data } = useSuspenseQuery({
    queryKey: ["tasks-page"],
    staleTime: 0,
    queryFn: async () => {
      const [{ items: list }, settings] = await Promise.all([
        ok(api.GET("/tasks", { params: { query: { limit: 200 } } })),
        ok(api.GET("/settings")),
      ]);
      const runs = (
        await Promise.all(
          list.map(async (t) =>
            (
              await ok(
                api.GET("/tasks/{taskId}/runs", {
                  params: { path: { taskId: t.id }, query: { limit: 5 } },
                }),
              )
            ).items.map((r) => ({ t, r })),
          ),
        )
      )
        .flat()
        .sort((a, b) => Date.parse(b.r.startedAt) - Date.parse(a.r.startedAt))
        .slice(0, 20);
      return { list, settings, runs };
    },
    refetchInterval: POLL_MS,
  });
  const { list, settings, runs } = data;
  const paused = settings.tasksPaused;
  const again = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["tasks-page"] }),
      qc.invalidateQueries({ queryKey: ["tasks"] }),
      qc.invalidateQueries({ queryKey: ["settings"] }),
    ]);
  const togglePause = async () => {
    try {
      await ok(
        api.PUT("/settings", { body: { serverName: settings.serverName, tasksPaused: !paused } }),
      );
      await again();
    } catch (x) {
      toast(messageOf(x));
    }
  };
  const running = list.filter((t) => t.lastRun?.status === "running");
  const failed = list.filter((t) => t.lastRun?.status === "failed");
  const go = (t: Task) => async () => {
    try {
      await runNow(api, t);
      await again();
    } catch (x) {
      toast(messageOf(x));
    }
  };
  const cols: Col<Task>[] = [
    {
      name: "Task",
      cell: (t) => (
        <div>
          <b>{t.name}</b>
          {t.lastRun?.error ? <div className="sub">{t.lastRun.error}</div> : null}
        </div>
      ),
      sort: (t) => t.name,
    },
    {
      name: "Schedule",
      cell: (t) => <Sub>{every(t.intervalSeconds)}</Sub>,
      sort: (t) => t.intervalSeconds ?? NONE,
    },
    {
      name: "Next run",
      cell: (t) => (
        <Sub>{t.runRequestedAt ? "Queued" : t.enabled ? local(t.nextRunAt) : "Disabled"}</Sub>
      ),
      sort: (t) =>
        t.runRequestedAt ? 0 : t.enabled && t.nextRunAt ? Date.parse(t.nextRunAt) : NONE,
    },
    { name: "Last run", cell: status, sort: (t) => t.lastRun?.status ?? "~" },
    {
      name: "Details",
      cell: (t) =>
        t.lastRun ? (
          <div>
            <span>
              <When iso={t.lastRun.startedAt} />
            </span>
            {t.lastRun.summary ? <div className="sub">{t.lastRun.summary}</div> : null}
          </div>
        ) : null,
      sort: (t) => (t.lastRun ? Date.parse(t.lastRun.startedAt) : NONE),
    },
    {
      name: "",
      cell: (t) => (
        <button
          type="button"
          className="ib"
          disabled={t.lastRun?.status === "running"}
          onClick={() => void go(t)()}
        >
          {t.lastRun?.status === "failed" ? TRY_AGAIN : "Run now"}
        </button>
      ),
    },
  ];
  return (
    <div className="stack">
      <Header
        title="Tasks"
        caption={`${running.length} running - ${list.length} scheduled - ${failed.length} failed${paused ? " - Paused" : ""}`}
      >
        <button type="button" className="ib" onClick={() => void togglePause()}>
          {paused ? "Resume all" : "Pause all"}
        </button>
      </Header>
      {paused ? (
        <p className="sub">
          Scheduled and file-change runs wait until you resume. Run now still runs.
        </p>
      ) : null}
      <Card title="Running">
        {running.length ? (
          running.map((t) => {
            const left = timeLeft(t.lastRun!.secondsLeft);
            return (
              <div key={t.id}>
                <div>
                  <b>{t.name}</b>
                  {left ? (
                    <>
                      {" "}
                      <Sub>{left}</Sub>
                    </>
                  ) : null}
                </div>
                <Bar fraction={t.lastRun!.progress} />
              </div>
            );
          })
        ) : (
          <p className="sub">Nothing running.</p>
        )}
      </Card>
      <Card title="Scheduled">
        <Grid cols={cols} items={list} empty="No tasks." rowKey={(t) => t.id} />
      </Card>
      <Card title="History">
        {runs.length ? (
          runs.map(({ t, r }) => (
            <div key={r.id}>
              <When iso={r.startedAt} /> <b>{t.name}</b>
              {` - ${r.status}${r.error ? ` - ${r.error}` : ""}`}
              {r.summary ? <div className="sub">{r.summary}</div> : null}
            </div>
          ))
        ) : (
          <p className="sub">No runs yet.</p>
        )}
      </Card>
    </div>
  );
}
