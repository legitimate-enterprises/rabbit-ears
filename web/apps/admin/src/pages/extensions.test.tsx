// Extensions: registered by previewing a manifest and approving it, updated the same way, and
// listed in the sidebar.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, json, none, page, renderAdmin, shell, until } from "../test-support";

const manifest = (extra = {}) => ({
  manifest: 1,
  id: "fake",
  name: "Fake Bridge",
  version: "1.1.0",
  description: "Pretends to be useful.",
  register: "/register",
  webhook: "/webhook",
  operations: ["listLibraries", "getItem"],
  events: ["library", "watch_state"],
  admin: {
    entry: "admin.js",
    nav: [
      { title: "Fake things", path: "things" },
      { title: "Fake settings", path: "settings" },
    ],
  },
  ...extra,
});

const op = (operationId: string, method: string, path: string, summary: string) => ({
  operationId,
  method,
  path,
  summary,
  admin: false,
});

const preview = (extra = {}) => ({
  manifest: manifest(),
  digest: "a".repeat(64),
  operations: [
    op("listLibraries", "GET", "/libraries", "Lists libraries."),
    op("getItem", "GET", "/items/{itemId}", "Reads one title."),
  ],
  unknownOperations: [],
  ...extra,
});

const extension = (extra = {}) => ({
  id: uid(5),
  slug: "fake",
  name: "Fake Bridge",
  version: "1.0.0",
  baseUrl: "http://fake.local:9000",
  serverUrl: "http://den.local",
  entry: "admin.js",
  nav: [{ title: "Fake things", path: "things" }],
  apiKeyId: uid(6),
  webhookId: uid(7),
  operations: ["listLibraries", "listUsers"],
  events: ["library", "playback"],
  createdAt: "",
  modifiedAt: "",
  ...extra,
});

const open = (extra = {}) =>
  renderAdmin("/extensions", shell({ "GET /extensions": page([extension()]), ...extra }));

const dialog = () => screen.getByRole("dialog");

const previewIt = async (u: ReturnType<typeof userEvent.setup>) => {
  await u.click(await screen.findByRole("button", { name: "Add extension" }));
  await u.type(within(dialog()).getByLabelText("Extension URL"), "http://fake.local:9000");
  await u.click(within(dialog()).getByRole("button", { name: "Preview" }));
  await within(dialog()).findByText("Fake Bridge");
};

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("extensions", () => {
  it("lists the extensions and shows each one's entries in the sidebar before Settings", async () => {
    open();
    await screen.findByRole("heading", { name: "Extensions", level: 1 });
    const row = screen.getByRole("row", { name: /Fake Bridge/ });
    expect(within(row).getByText("1.0.0")).toBeTruthy();
    const side = within(screen.getByRole("navigation", { name: "Admin" }));
    const links = side.getAllByRole("link").map((l) => l.textContent);
    expect(links.slice(links.indexOf("Extensions"), links.indexOf("Settings") + 1)).toEqual([
      "Extensions",
      "Fake things",
      "Settings",
    ]);
    expect(side.getByRole("link", { name: "Fake things" }).getAttribute("href")).toBe(
      "/admin/x/fake/things",
    );
  });

  it("previews what an extension is, asks, and shows its manifest to approve", async () => {
    open({ "POST /extensions/preview": preview() });
    const u = userEvent.setup();
    await previewIt(u);
    expect(calls.find((c) => c.key === "POST /extensions/preview")?.body).toEqual({
      url: "http://fake.local:9000",
    });
    const d = within(dialog());
    expect(d.getByText("1.1.0")).toBeTruthy();
    expect(d.getByText("Pretends to be useful.")).toBeTruthy();
    const ops = d.getAllByRole("row").map((r) => r.textContent);
    expect(ops).toContain("GET/librariesLists libraries.");
    expect(ops).toContain("GET/items/{itemId}Reads one title.");
    expect(d.getByText("watch_state")).toBeTruthy();
    expect(d.getByText("Fake settings")).toBeTruthy();
    expect(d.getByText("/admin/x/fake/settings")).toBeTruthy();
    expect(d.getByRole<HTMLButtonElement>("button", { name: "Approve" }).disabled).toBe(false);
  });

  it("lists operations that cannot be granted as errors and refuses approval", async () => {
    open({ "POST /extensions/preview": preview({ unknownOperations: ["dropEverything"] }) });
    const u = userEvent.setup();
    await previewIt(u);
    const d = within(dialog());
    await u.type(d.getByLabelText("Pairing code"), "TEST-CODE");
    expect(d.getByRole("alert").textContent).toContain("dropEverything");
    expect(d.getByRole<HTMLButtonElement>("button", { name: "Approve" }).disabled).toBe(true);
  });

  it("approves with the digest, the pairing code and the page's origin, then reads the list again", async () => {
    open({
      "POST /extensions/preview": preview(),
      "POST /extensions": extension({ version: "1.1.0" }),
    });
    const u = userEvent.setup();
    await previewIt(u);
    const d = within(dialog());
    expect(d.getByLabelText<HTMLInputElement>("Server URL").value).toBe(location.origin);
    await u.type(d.getByLabelText("Pairing code"), "TEST-CODE");
    await u.click(d.getByRole("button", { name: "Approve" }));
    await until(() => !screen.queryByRole("dialog"));
    expect(calls.find((c) => c.key === "POST /extensions")?.body).toEqual({
      url: "http://fake.local:9000",
      serverUrl: location.origin,
      pairingCode: "TEST-CODE",
      digest: "a".repeat(64),
    });
    await until(() => calls.filter((c) => c.key === "GET /extensions").length >= 2);
  });

  it("shows a refusal on the dialog and keeps it open", async () => {
    open({
      "POST /extensions/preview": preview(),
      "POST /extensions": () =>
        json({ code: "extension_refused", message: "The extension refused the pairing code" }, 502),
    });
    const u = userEvent.setup();
    await previewIt(u);
    await u.type(within(dialog()).getByLabelText("Pairing code"), "nope");
    await u.click(within(dialog()).getByRole("button", { name: "Approve" }));
    expect((await within(dialog()).findByRole("alert")).textContent).toBe(
      "The extension refused the pairing code",
    );
  });

  it("shows an update as the operations and kinds it adds and removes, and approves its digest", async () => {
    open({
      "POST /extensions/preview": preview({
        manifest: manifest({
          name: "Fake Bridge 2",
          admin: {
            entry: "admin2.js",
            nav: [
              { title: "Fake things", path: "things" },
              { title: "Fake settings", path: "settings" },
            ],
          },
        }),
      }),
      [`PUT /extensions/${uid(5)}`]: extension({ version: "1.1.0" }),
    });
    const u = userEvent.setup();
    await u.click(
      within(await screen.findByRole("row", { name: /Fake Bridge/ })).getByRole("button", {
        name: "Manage",
      }),
    );
    await u.click(within(dialog()).getByRole("button", { name: "Check for update" }));
    const d = within(dialog());
    await d.findByText("1.0.0 to 1.1.0");
    expect(calls.find((c) => c.key === "POST /extensions/preview")?.body).toEqual({
      url: "http://fake.local:9000",
    });
    expect(d.getByText("Operations added").nextSibling?.textContent).toBe("getItem");
    expect(d.getByText("Operations removed").nextSibling?.textContent).toBe("listUsers");
    expect(d.getByText("Event kinds added").nextSibling?.textContent).toBe("watch_state");
    expect(d.getByText("Event kinds removed").nextSibling?.textContent).toBe("playback");
    expect(d.getByText("Name").nextSibling?.textContent).toBe("Fake Bridge to Fake Bridge 2");
    expect(d.getByText("Page entry").nextSibling?.textContent).toBe("admin.js to admin2.js");
    expect(d.getByText("Sidebar entries added").nextSibling?.textContent).toBe(
      "Fake settings (settings)",
    );
    expect(d.queryByText("Sidebar entries removed")).toBeNull();
    await u.click(d.getByRole("button", { name: "Approve" }));
    await until(() => !screen.queryByRole("dialog"));
    expect(calls.find((c) => c.key === `PUT /extensions/${uid(5)}`)?.body).toEqual({
      digest: "a".repeat(64),
    });
  });

  it("says nothing changed when the manifest is as registered, and removes an extension", async () => {
    open({
      "POST /extensions/preview": preview({
        manifest: manifest({
          version: "1.0.0",
          operations: ["listUsers", "listLibraries"],
          events: ["playback", "library"],
          admin: { entry: "admin.js", nav: [{ title: "Fake things", path: "things" }] },
        }),
      }),
      [`DELETE /extensions/${uid(5)}`]: none,
    });
    const u = userEvent.setup();
    await u.click(
      within(await screen.findByRole("row", { name: /Fake Bridge/ })).getByRole("button", {
        name: "Manage",
      }),
    );
    await u.click(within(dialog()).getByRole("button", { name: "Check for update" }));
    await within(dialog()).findByText("No changes.");
    await u.click(
      within(dialog().querySelector<HTMLElement>(".dangers")!).getByRole("button", {
        name: "Remove",
      }),
    );
    await u.click(
      within(screen.getByRole("dialog", { name: "Are you sure?" })).getByRole("button", {
        name: "Yes",
      }),
    );
    await until(() => calls.some((c) => c.key === `DELETE /extensions/${uid(5)}`));
  });

  it("forgets the preview when the manifest changed under an approval, so it is read again", async () => {
    const changed = () =>
      json({ code: "manifest_changed", message: "The manifest changed since the preview" }, 400);
    open({
      "POST /extensions/preview": preview(),
      "POST /extensions": changed,
      [`PUT /extensions/${uid(5)}`]: changed,
    });
    const u = userEvent.setup();
    await previewIt(u);
    await u.type(within(dialog()).getByLabelText("Pairing code"), "TEST-CODE");
    await u.click(within(dialog()).getByRole("button", { name: "Approve" }));
    expect((await within(dialog()).findByRole("alert")).textContent).toBe(
      "The manifest changed since the preview",
    );
    expect(within(dialog()).queryByLabelText("Pairing code")).toBeNull();
    await u.click(within(dialog()).getByRole("button", { name: "Preview" }));
    await within(dialog()).findByLabelText("Pairing code");
    expect(calls.filter((c) => c.key === "POST /extensions/preview")).toHaveLength(2);
    await u.click(within(dialog()).getByRole("button", { name: "Cancel" }));

    await u.click(screen.getByRole("button", { name: "Manage" }));
    await u.click(within(dialog()).getByRole("button", { name: "Check for update" }));
    await u.click(await within(dialog()).findByRole("button", { name: "Approve" }));
    expect((await within(dialog()).findByRole("alert")).textContent).toBe(
      "The manifest changed since the preview",
    );
    expect(within(dialog()).getByRole("button", { name: "Check for update" })).toBeTruthy();
  });
});
