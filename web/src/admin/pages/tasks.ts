import type { Ctx } from "../app";
import { ok } from "../../shared/api";
import { bar, card, grid, header, when, type Col, type Order } from "../common";
import { h, sub, tag } from "../../shared/dom";
import { every, local, timeLeft } from "../format";
import { runNow } from "../scan";

export async function tasks(ctx: Ctx): Promise<HTMLElement[]> {
  const root = h("div.stack");
  const order: Order = { by: -1, dir: 1 };
  await fill(ctx, root, order);
  ctx.every(() => {
    if (!document.hidden) void fill(ctx, root, order).catch(() => {});
  }, 5000);
  return [root];
}

// Only the newest request may draw: an older answer can land after a newer one.
let latest = 0;

async function fill(ctx: Ctx, root: HTMLElement, order: Order) {
  const mine = ++latest;
  const { api } = ctx;
  const [{ items: list }, settings] = await Promise.all([
    ok(api.GET("/tasks", { params: { query: { limit: 200 } } })),
    ok(api.GET("/settings")),
  ]);
  const paused = settings.tasksPaused;
  const togglePause = async () => {
    await ok(
      api.PUT("/settings", { body: { serverName: settings.serverName, tasksPaused: !paused } }),
    );
    void fill(ctx, root, order);
  };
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
  const running = list.filter((t) => t.lastRun?.status === "running");
  const failed = list.filter((t) => t.lastRun?.status === "failed");
  const go = (t: (typeof list)[number]) => async () => {
    await runNow(api, t);
    void fill(ctx, root, order);
  };
  const status = (t: (typeof list)[number]) =>
    !t.lastRun
      ? sub("Never")
      : t.lastRun.status === "running"
        ? tag("Running", "warn")
        : t.lastRun.status === "succeeded"
          ? tag("OK", "ok")
          : tag("Failed", "err");
  // Missing values sort last when ascending.
  const NONE = 1e15;
  const cols: Col<(typeof list)[number]>[] = [
    {
      name: "Task",
      cell: (t) =>
        h("div", h("b", t.name), t.lastRun?.error ? h("div.sub", t.lastRun.error) : null),
      sort: (t) => t.name,
    },
    {
      name: "Schedule",
      cell: (t) => sub(every(t.intervalSeconds)),
      sort: (t) => t.intervalSeconds ?? NONE,
    },
    {
      name: "Next run",
      cell: (t) => sub(t.runRequestedAt ? "Queued" : t.enabled ? local(t.nextRunAt) : "Disabled"),
      sort: (t) =>
        t.runRequestedAt ? 0 : t.enabled && t.nextRunAt ? Date.parse(t.nextRunAt) : NONE,
    },
    {
      name: "Last run",
      cell: status,
      sort: (t) => t.lastRun?.status ?? "~",
    },
    {
      name: "Details",
      cell: (t) =>
        t.lastRun
          ? h(
              "div",
              h("span", when(t.lastRun.startedAt)),
              t.lastRun.summary ? h("div.sub", t.lastRun.summary) : null,
            )
          : null,
      sort: (t) => (t.lastRun ? Date.parse(t.lastRun.startedAt) : NONE),
    },
    {
      name: "",
      cell: (t) =>
        h(
          "button.ib",
          { disabled: t.lastRun?.status === "running", onclick: go(t) },
          t.lastRun?.status === "failed" ? "Retry" : "Run now",
        ),
    },
  ];
  if (mine !== latest) return;
  root.replaceChildren(
    header(
      "Tasks",
      `${running.length} running - ${list.length} scheduled - ${failed.length} failed${paused ? " - Paused" : ""}`,
      h("button.ib", { onclick: togglePause }, paused ? "Resume all" : "Pause all"),
    ),
    ...(paused
      ? [h("p.sub", "Scheduled and file-change runs wait until you resume. Run now still runs.")]
      : []),
    card(
      "Running",
      ...(running.length
        ? running.map((t) => {
            const left = timeLeft(t.lastRun!.secondsLeft);
            return h(
              "div",
              h("div", h("b", t.name), left ? " " : null, left ? sub(left) : null),
              bar(t.lastRun!.progress),
            );
          })
        : [h("p.sub", "Nothing running.")]),
    ),
    card("Scheduled", grid(cols, list, "No tasks.", order).el),
    card(
      "History",
      ...(runs.length
        ? runs.map(({ t, r }) =>
            h(
              "div",
              when(r.startedAt),
              " ",
              h("b", t.name),
              ` - ${r.status}${r.error ? ` - ${r.error}` : ""}`,
              r.summary ? h("div.sub", r.summary) : null,
            ),
          )
        : [h("p.sub", "No runs yet.")]),
    ),
  );
}
