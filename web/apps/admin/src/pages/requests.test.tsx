// The Requests page over a mocked API: the queue, its actions and its two notices.
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, json, renderAdmin, shell, until } from "../test-support";

const settings = (extra = {}) => ({
  serverName: "Den",
  requestsEnabled: true,
  requestsAutoApprove: false,
  ...extra,
});
const request = (
  id: number,
  title: string,
  status: string,
  extra: Record<string, unknown> = {},
) => ({
  id: uid(id),
  kind: "movie",
  tmdbId: id,
  title,
  releaseDate: "2026-05-01",
  status,
  seasons: [],
  mine: false,
  requesters: [{ accountId: uid(1), name: "Dana", requestedAt: "2026-01-01T00:00:00Z" }],
  createdAt: new Date(Date.now() - 2 * 3600e3).toISOString(),
  modifiedAt: "2026-01-01T00:00:00Z",
  ...extra,
});

let list: Record<string, unknown>[];
let current: Record<string, unknown>;
const open = (extra = {}) =>
  renderAdmin(
    "/requests",
    shell({
      "GET /settings": () => current,
      "GET /requests": (_b: unknown, url: URL) => {
        const status = url.searchParams.get("status");
        return { items: status ? list.filter((r) => r.status === status) : list };
      },
      ...extra,
    }),
  );
const region = () => screen.findByRole("region", { name: "All requests" });
const row = async (title: string) =>
  within((await screen.findByText(title, { selector: "b" })).closest("tr") as HTMLElement);
const count = (key: string) => calls.filter((c) => c.key === key).length;

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  list = [];
  current = settings();
});
afterEach(() => vi.useRealTimers());

describe("requests", () => {
  it("lists every request with its facts and counts the open ones under the title", async () => {
    list = [
      request(1, "Lantern", "pending", {
        requesters: [
          { accountId: uid(1), name: "Dana", requestedAt: "" },
          { accountId: uid(2), name: "Sam", requestedAt: "" },
        ],
      }),
      request(2, "Salt Harbor", "approved", {
        kind: "show",
        seasons: [
          { number: 1, available: false },
          { number: 3, available: false },
        ],
      }),
      request(3, "Quiet", "failed", { reason: "Release not found." }),
      request(4, "Nine", "declined", { reason: "Better edition soon." }),
    ];
    open();
    expect(await screen.findByText("1 pending - 1 approved - 1 failed")).toBeTruthy();
    const r = within(await region());
    expect(r.getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Title",
      "Kind",
      "Seasons",
      "Requesters",
      "Status",
      "Reason",
      "Age",
      "",
    ]);
    const lantern = await row("Lantern");
    for (const text of ["2026", "Movie", "Dana, Sam", "Pending", "2h ago"])
      expect(lantern.getByText(text)).toBeTruthy();
    const salt = await row("Salt Harbor");
    expect(salt.getByText("Show")).toBeTruthy();
    expect(salt.getByText("1, 3")).toBeTruthy();
    expect(salt.getByText("Approved")).toBeTruthy();
    expect((await row("Quiet")).getByText("Release not found.")).toBeTruthy();
    expect((await row("Nine")).getByText("Declined")).toBeTruthy();
  });

  it("says when nothing is open", async () => {
    list = [request(1, "Nine", "declined")];
    open();
    await row("Nine");
    expect(document.querySelector(".head")?.textContent).toContain("None open");
  });

  it("passes the chosen status to the server", async () => {
    list = [request(1, "Lantern", "pending"), request(2, "Quiet", "failed")];
    open();
    await row("Lantern");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Status" }), "failed");
    await until(() => calls.some((c) => c.key === "GET /requests" && c.query === "?status=failed"));
    await until(() => !screen.queryByText("Lantern", { selector: "b" }));
    expect(screen.getByText("Quiet", { selector: "b" })).toBeTruthy();
    // The counts under the title still cover every request.
    expect(document.querySelector(".head")?.textContent).toContain("1 pending");
  });

  it("reads again every 30 s while in view", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    list = [request(1, "Lantern", "pending")];
    open();
    await row("Lantern");
    const before = count("GET /requests");
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await until(() => count("GET /requests") > before);
  });

  it("Approve approves a pending request; a failed one offers Retry, which does the same", async () => {
    list = [request(1, "Lantern", "pending"), request(2, "Quiet", "failed", { reason: "x" })];
    const patched: string[] = [];
    open({
      [`PATCH /requests/${uid(1)}`]: (b: unknown) => (
        patched.push(`1:${JSON.stringify(b)}`),
        list[0]
      ),
      [`PATCH /requests/${uid(2)}`]: (b: unknown) => (
        patched.push(`2:${JSON.stringify(b)}`),
        list[1]
      ),
    });
    await userEvent.click((await row("Lantern")).getByRole("button", { name: "Approve" }));
    await until(() => patched.length === 1);
    expect(patched[0]).toBe(`1:${JSON.stringify({ status: "approved" })}`);
    expect((await row("Quiet")).queryByRole("button", { name: "Approve" })).toBeNull();
    await userEvent.click((await row("Quiet")).getByRole("button", { name: "Retry" }));
    await until(() => patched.length === 2);
    expect(patched[1]).toBe(`2:${JSON.stringify({ status: "approved" })}`);
  });

  it("offers each status only the actions that fit it", async () => {
    list = ["pending", "approved", "processing", "failed", "declined", "available"].map((s, i) =>
      request(i + 1, `T-${s}`, s),
    );
    open();
    const names = async (s: string) =>
      (await row(`T-${s}`)).getAllByRole("button").map((b) => b.textContent);
    expect(await names("pending")).toEqual(["Approve", "Decline", "Delete"]);
    expect(await names("approved")).toEqual(["Decline", "Delete"]);
    expect(await names("processing")).toEqual(["Decline", "Delete"]);
    expect(await names("failed")).toEqual(["Retry", "Decline", "Delete"]);
    expect(await names("declined")).toEqual(["Delete"]);
    expect(await names("available")).toEqual(["Delete"]);
  });

  it("Decline asks for a reason, at most 500 characters, and sends it", async () => {
    list = [request(1, "Lantern", "pending")];
    let body: unknown;
    open({ [`PATCH /requests/${uid(1)}`]: (b: unknown) => ((body = b), list[0]) });
    await userEvent.click((await row("Lantern")).getByRole("button", { name: "Decline" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Decline request" }));
    const why = dialog.getByLabelText<HTMLTextAreaElement>("Reason");
    expect(why.maxLength).toBe(500);
    await userEvent.type(why, "Better edition soon.");
    await userEvent.click(dialog.getByRole("button", { name: "Decline" }));
    await until(() => body !== undefined);
    expect(body).toEqual({ status: "declined", reason: "Better edition soon." });
    await until(() => !screen.queryByRole("dialog"));
  });

  it("Cancel leaves the request alone", async () => {
    list = [request(1, "Lantern", "pending")];
    open();
    await userEvent.click((await row("Lantern")).getByRole("button", { name: "Decline" }));
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.some((c) => c.key.startsWith("PATCH"))).toBe(false);
  });

  it("Delete asks first, then deletes", async () => {
    list = [request(1, "Lantern", "declined")];
    open({
      [`DELETE /requests/${uid(1)}`]: () => {
        list = [];
        return new Response(null, { status: 204 });
      },
    });
    await userEvent.click((await row("Lantern")).getByRole("button", { name: "Delete" }));
    const asked = within(await screen.findByRole("dialog", { name: "Are you sure?" }));
    expect(count(`DELETE /requests/${uid(1)}`)).toBe(0);
    await userEvent.click(asked.getByRole("button", { name: "Yes" }));
    await until(() => count(`DELETE /requests/${uid(1)}`) === 1);
    await until(() => !screen.queryByText("Lantern", { selector: "b" }));
  });

  it.each([
    ["processing", true],
    ["approved", true],
    ["available", false],
  ])("a %s request that was imported says so only when %s", async (status, shown) => {
    list = [request(1, "Orbit", status, { importedAt: "2026-01-02T00:00:00Z" })];
    open();
    await row("Orbit");
    expect(!!screen.queryByText("Imported, not found in the library")).toBe(shown);
  });

  it("with requests off, links to Settings and lists nothing", async () => {
    current = settings({ requestsEnabled: false });
    open();
    const notice = await screen.findByText(/Requests are off\./);
    expect(notice.tagName).toBe("P");
    expect(notice.className).toBe("warn");
    expect(within(notice).getByRole("link", { name: "Settings" }).getAttribute("href")).toBe(
      "/admin/settings",
    );
    expect(document.querySelector(".head")?.textContent).toContain("Off");
    expect(screen.queryByRole("table")).toBeNull();
    expect(count("GET /requests")).toBe(0);
  });

  it("notes automatic approval", async () => {
    current = settings({ requestsAutoApprove: true });
    open();
    const note = await screen.findByText(/New requests are approved automatically\./);
    expect(within(note).getByRole("link", { name: "Settings" })).toBeTruthy();
  });

  it("says nothing of automatic approval while it is off", async () => {
    open();
    await region();
    expect(screen.queryByText(/approved automatically/)).toBeNull();
  });

  it("shows a refusal to a change", async () => {
    list = [request(1, "Lantern", "pending")];
    open({
      [`PATCH /requests/${uid(1)}`]: () =>
        json({ code: "forbidden", message: "Not allowed." }, 403),
    });
    await userEvent.click((await row("Lantern")).getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("Not allowed.")).toBeTruthy();
  });
});
