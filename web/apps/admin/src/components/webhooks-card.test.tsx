import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { attribution, calls, page, renderAdmin, serverSettings, shell, ts } from "../test-support";

const hook = (id: number, name: string, extra = {}) => ({
  id: uid(id),
  name,
  url: `https://example.com/${id}`,
  enabled: true,
  kinds: ["playback"],
  lastError: "",
  createdAt: ts,
  modifiedAt: ts,
  ...extra,
});
const extension = {
  id: uid(70),
  slug: "sorter",
  name: "Sorter",
  version: "1.0.0",
  baseUrl: "http://sorter.local",
  serverUrl: "http://den.local",
  nav: [],
  apiKeyId: uid(71),
  webhookId: uid(72),
  operations: [],
  events: [],
  createdAt: ts,
  modifiedAt: ts,
};

const open = (extra = {}) =>
  renderAdmin(
    "/settings",
    shell({
      "GET /settings": serverSettings,
      "GET /attribution": attribution,
      "GET /api-keys": page([]),
      "GET /extensions": page([extension]),
      ...extra,
    }),
  );
const card = () => within(screen.getByRole("region", { name: "Webhooks" }));
const ready = () => screen.findByRole("region", { name: "Webhooks" });
const rowOf = (name: string) =>
  within(screen.getByRole("region", { name: "Webhooks" })).getByRole("row", {
    name: new RegExp(name),
  });
const dialogBox = () => [...document.querySelectorAll<HTMLElement>(".dialog")].at(-1)!;

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("webhooks card", () => {
  it("lists webhooks with their last status", async () => {
    open({
      "GET /webhooks": page([
        hook(1, "Fine", { lastAttemptAt: ts, lastStatus: 204 }),
        hook(2, "Broken", { lastAttemptAt: ts, lastStatus: 500, lastError: "status 500" }),
        hook(3, "Fresh"),
        hook(5, "Swamped", { lastError: "queue full" }),
      ]),
    });
    await ready();
    expect(rowOf("Fine").textContent).toContain("Delivered (204)");
    expect(rowOf("Broken").textContent).toContain("Failed: status 500");
    expect(rowOf("Fresh").textContent).toContain("Not sent yet");
    // A dropped event shows though nothing was sent yet.
    expect(rowOf("Swamped").textContent).toContain("Failed: queue full");
    expect(rowOf("Swamped").textContent).not.toContain("Not sent yet");
  });

  it("creates a webhook with the chosen kinds and shows its secret once, with a copy button", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    open({
      "GET /webhooks": page([]),
      "POST /webhooks": (b: unknown) => ({
        webhook: hook(4, "Mine", b as object),
        secret: "whsec_abc",
      }),
    });
    await ready();
    await userEvent.click(card().getByRole("button", { name: "New Webhook" }));
    const d = within(dialogBox());
    await userEvent.type(d.getByLabelText("Name"), "Mine");
    await userEvent.type(d.getByLabelText("URL"), "https://example.com/hook");
    await userEvent.click(d.getByRole("checkbox", { name: "playback" }));
    await userEvent.click(d.getByRole("checkbox", { name: "station" }));
    await userEvent.click(d.getByRole("button", { name: "Create Webhook" }));
    await screen.findByRole("dialog", { name: "Copy your signing secret now" });
    expect(calls.find((c) => c.key === "POST /webhooks")!.body).toEqual({
      name: "Mine",
      url: "https://example.com/hook",
      enabled: true,
      kinds: [
        "watch_state",
        "watch_together",
        "playlist",
        "library",
        "household",
        "progress",
        "request",
      ],
    });
    expect(dialogBox().textContent).toContain("whsec_abc");
    await userEvent.click(within(dialogBox()).getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("whsec_abc");
    await userEvent.click(within(dialogBox()).getByRole("button", { name: "Done" }));
    expect(document.querySelector(".dialog")).toBeNull();
  });

  it("reports a test delivery's status, or why it failed", async () => {
    open({
      "GET /webhooks": page([hook(1, "Fine"), hook(2, "Down")]),
      [`POST /webhooks/${uid(1)}/test`]: { status: 204 },
      [`POST /webhooks/${uid(2)}/test`]: { status: 0, error: "connection refused" },
    });
    await ready();
    await userEvent.click(within(rowOf("Fine")).getByRole("button", { name: "Test" }));
    await within(rowOf("Fine")).findByText("Delivered (204)");
    await userEvent.click(within(rowOf("Down")).getByRole("button", { name: "Test" }));
    await within(rowOf("Down")).findByText("Failed: connection refused");
  });

  it("edits a webhook, replacing its fields", async () => {
    open({
      "GET /webhooks": page([hook(1, "Fine")]),
      [`PUT /webhooks/${uid(1)}`]: (b: unknown) => hook(1, "Renamed", b as object),
    });
    await ready();
    await userEvent.click(within(rowOf("Fine")).getByRole("button", { name: "Edit" }));
    const d = within(dialogBox());
    const name = d.getByLabelText("Name");
    await userEvent.clear(name);
    await userEvent.type(name, "Renamed");
    await userEvent.click(d.getByRole("checkbox", { name: "station" }));
    await userEvent.click(d.getByRole("button", { name: "Save" }));
    await vi.waitFor(() =>
      expect(calls.some((c) => c.key === `PUT /webhooks/${uid(1)}`)).toBe(true),
    );
    expect(calls.find((c) => c.key.startsWith("PUT /webhooks"))!.body).toEqual({
      name: "Renamed",
      url: "https://example.com/1",
      enabled: true,
      kinds: ["playback", "station"],
    });
  });

  it("rotates a secret and deletes a webhook, each after asking", async () => {
    open({
      "GET /webhooks": page([hook(1, "Fine")]),
      [`POST /webhooks/${uid(1)}/rotate`]: { webhook: hook(1, "Fine"), secret: "whsec_new" },
      [`DELETE /webhooks/${uid(1)}`]: () => new Response(null, { status: 204 }),
    });
    await ready();
    const asked = () => within(screen.getByRole("dialog", { name: "Are you sure?" }));
    await userEvent.click(within(rowOf("Fine")).getByRole("button", { name: "Edit" }));
    await userEvent.click(within(dialogBox()).getByRole("button", { name: "Rotate" }));
    await userEvent.click(asked().getByRole("button", { name: "Yes" }));
    await screen.findByRole("dialog", { name: "Copy your signing secret now" });
    expect(dialogBox().textContent).toContain("whsec_new");
    await userEvent.click(within(dialogBox()).getByRole("button", { name: "Done" }));
    await userEvent.click(within(rowOf("Fine")).getByRole("button", { name: "Edit" }));
    await userEvent.click(within(dialogBox()).getByRole("button", { name: "Delete" }));
    await userEvent.click(asked().getByRole("button", { name: "Yes" }));
    await vi.waitFor(() =>
      expect(calls.some((c) => c.key === `DELETE /webhooks/${uid(1)}`)).toBe(true),
    );
  });

  it("tags a managed webhook with its extension and offers no edit", async () => {
    open({ "GET /webhooks": page([hook(1, "Sorter hook", { managedBy: uid(70) })]) });
    await ready();
    const row = rowOf("Sorter hook");
    expect(row.textContent).toContain("Managed by Sorter");
    expect(within(row).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(row).getByRole("button", { name: "Test" })).toBeTruthy();
  });
});
