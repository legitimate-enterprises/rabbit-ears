import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { attribution, calls, page, renderAdmin, serverSettings, shell, ts } from "../test-support";

const key = (id: number, name: string, extra = {}) => ({
  id: uid(id),
  name,
  access: "read",
  accountId: uid(1),
  accountName: "Ada",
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

const open = (keys: unknown[]) =>
  renderAdmin(
    "/settings",
    shell({
      "GET /settings": serverSettings,
      "GET /attribution": attribution,
      "GET /api-keys": page(keys),
      "GET /webhooks": page([]),
      "GET /extensions": page([extension]),
    }),
  );
const region = () => screen.findByRole("region", { name: "API keys" });
const rowOf = (name: string) =>
  within(screen.getByRole("region", { name: "API keys" })).getByRole("row", {
    name: new RegExp(name),
  });
const sheet = () => document.querySelector<HTMLElement>(".dialog.sheet")!;

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("API keys card", () => {
  it("shows a scoped key as Scoped with its operation count", async () => {
    open([key(1, "Hook", { access: "scoped", operations: ["listLibraries", "listStations"] })]);
    await region();
    expect(rowOf("Hook").textContent).toContain("Scoped (2 operations)");
    await userEvent.click(within(rowOf("Hook")).getByRole("button", { name: "Edit" }));
    expect(sheet().textContent).toContain("Scoped (2 operations)");
    expect(within(sheet()).getByRole("button", { name: "Revoke" })).toBeTruthy();
  });

  it("says 1 operation, not 1 operations", async () => {
    open([key(3, "One", { access: "scoped", operations: ["listStations"] })]);
    await region();
    expect(rowOf("One").textContent).toContain("Scoped (1 operation)");
  });

  it("tags a managed key with its extension and offers no rotate or delete", async () => {
    open([
      key(2, "Sorter key", { access: "scoped", operations: ["listStations"], managedBy: uid(70) }),
    ]);
    await region();
    expect(rowOf("Sorter key").textContent).toContain("Managed by Sorter");
    await userEvent.click(within(rowOf("Sorter key")).getByRole("button", { name: "Edit" }));
    expect(sheet().textContent).toContain("Managed by Sorter");
    expect(sheet().querySelector(".dangers")).toBeNull();
    expect(within(sheet()).queryByRole("button", { name: /Rotate|Revoke|Delete/ })).toBeNull();
  });
});
