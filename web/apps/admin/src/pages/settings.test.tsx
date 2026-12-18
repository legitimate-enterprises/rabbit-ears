import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bytes } from "@rabbit-ears/core/admin-format";
import { uid } from "@rabbit-ears/core/uid";
import { calls, json, none, page, renderAdmin, shell, until } from "../test-support";

const serverSettings = {
  serverName: "Den",
  tasksPaused: false,
  dataDir: "/Volumes/Media/.rabbit-ears",
  port: 8477,
  databasePath: "/Volumes/Media/.rabbit-ears/rabbit-ears.db",
  storage: {
    transcodeCacheBytes: 1_200_000_000,
    transcodeCacheCapBytes: 20_000_000_000,
    diskFreeBytes: 5_800_000_000_000,
    diskTotalBytes: 20_000_000_000_000,
  },
  hardware: {
    cpuModel: "Apple M2 Max",
    cores: 12,
    memoryBytes: 32_000_000_000,
    videoToolbox: true,
  },
  metadata: { hasTmdbKey: true, ownTmdbKey: true },
  requestsEnabled: false,
  requestsAutoApprove: false,
  email: { enabled: false, port: 465, encryption: "tls", hasPassword: false },
  maxTranscodes: 3,
  transcodeCacheCapBytes: 20_000_000_000,
  readAheadSeconds: 300,
};
const attribution = {
  provider: "TMDB",
  text: "This product uses the TMDB API but is not endorsed or certified by TMDB.",
  url: "https://www.themoviedb.org",
};
const refusal = (message: string, fields?: unknown[]) =>
  json({ code: "bad_request", message, fields }, 400);

const open = (extra = {}) =>
  renderAdmin(
    "/settings",
    shell({
      "GET /settings": serverSettings,
      "GET /attribution": attribution,
      "PUT /settings": (b: unknown) => ({ ...serverSettings, ...(b as object) }),
      "PUT /me/password": none,
      "DELETE /transcode-cache": none,
      "POST /metadata/refresh": () => new Response(null, { status: 202 }),
      "GET /api-keys": page([]),
      ...extra,
    }),
  );
const ready = () => screen.findByRole("heading", { name: "Settings", level: 1 });
const card = (name: string) => within(screen.getByRole("region", { name }));
const puts = () => calls.filter((c) => c.key === "PUT /settings").map((c) => c.body);
const select = (label: string) => screen.getByRole<HTMLSelectElement>("combobox", { name: label });
const sheet = () => document.querySelector<HTMLElement>(".dialog.sheet")!;
const asked = () => within(screen.getByRole("dialog", { name: "Are you sure?" }));
const answer = (t: "Yes" | "No") => userEvent.click(asked().getByRole("button", { name: t }));

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("settings", () => {
  it("orders the cards, ending with the server's facts, none of them editable", async () => {
    open();
    await ready();
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label"))).toEqual([
      "Server",
      "Profiles",
      "Transcoding",
      "Email",
      "Metadata sources",
      "Requests",
      "Admin account",
      "API keys",
      "Danger zone",
      "About this server",
    ]);
    expect(screen.getByRole("region", { name: "Danger zone" }).classList).toContain("danger");
    expect(card("Server").queryByText("Version")).toBeNull();
    const about = screen.getByRole("region", { name: "About this server" });
    expect(about.querySelector("input, select, button, textarea")).toBeNull();
    expect(about.querySelector("p.sub")).toBeNull();
    const rows = [...about.querySelectorAll(".set")].map((r) => [
      r.querySelector("b")?.textContent,
      [...r.children].slice(1).map((c) => c.textContent),
    ]);
    expect(rows).toEqual([
      ["Version", ["Rabbit Ears 1.2.3"]],
      ["Port", ["RABBIT_EARS_PORT", "8477"]],
      ["Public address", ["RABBIT_EARS_URL", "Not set"]],
      ["Database", ["RABBIT_EARS_DB", "/Volumes/Media/.rabbit-ears/rabbit-ears.db"]],
      ["Data folder", ["RABBIT_EARS_DATA", "/Volumes/Media/.rabbit-ears"]],
      ["Disk", ["5.8 TB free of 20 TB"]],
      ["Processor", ["Apple M2 Max · 12 cores"]],
      ["Memory", ["32 GB"]],
      ["Video encoder", ["Apple VideoToolbox"]],
    ]);
    expect(about.textContent).toContain("Detected when the server starts");
  });

  it("shows a public address and software-only encoding as the server reports them", async () => {
    open({
      "GET /settings": {
        ...serverSettings,
        publicUrl: "https://media.example.com",
        hardware: { ...serverSettings.hardware, videoToolbox: false },
      },
    });
    await ready();
    expect(card("About this server").getByText("https://media.example.com")).toBeTruthy();
    expect(card("About this server").getByText("Software only").classList).toContain("warn");
  });

  it("links the attribution only for an http or https address", async () => {
    open();
    await ready();
    expect(card("Metadata sources").getByRole("link", { name: "TMDB" }).getAttribute("href")).toBe(
      "https://www.themoviedb.org",
    );
  });

  it("does not link an attribution address that is not http or https", async () => {
    open({
      "GET /attribution": { provider: "TMDB", text: "Uses TMDB.", url: "javascript:alert(1)" },
    });
    await ready();
    expect(card("Metadata sources").queryByRole("link")).toBeNull();
    expect(screen.getByRole("region", { name: "Metadata sources" }).textContent).toContain(
      "Uses TMDB. TMDB",
    );
  });

  describe("transcoding", () => {
    it("sets the transcode limit from 1 to 8", async () => {
      open();
      await ready();
      const menu = select("Simultaneous transcodes");
      expect([...menu.options].map((o) => o.textContent)).toEqual([
        "1",
        "2",
        "3",
        "4",
        "5",
        "6",
        "7",
        "8",
      ]);
      expect(menu.value).toBe("3");
      await userEvent.selectOptions(menu, "5");
      await screen.findByText("Saved");
      expect(puts()).toEqual([{ serverName: "Den", maxTranscodes: 5 }]);
      expect(menu.value).toBe("5");
    });

    it("sets the cache limit in its own units, and shows one the menu lacks", async () => {
      open();
      await ready();
      const menu = select("Cache limit");
      expect([...menu.options].map((o) => o.textContent)).toEqual(
        [5e9, 10e9, 20e9, 50e9, 100e9].map(bytes),
      );
      expect(menu.selectedOptions[0].textContent).toBe("20 GB");
      expect(card("Transcoding").getByText(/1\.2 GB used now\./)).toBeTruthy();
      await userEvent.selectOptions(menu, "50000000000");
      await until(() => puts().length);
      expect(puts()).toEqual([{ serverName: "Den", transcodeCacheCapBytes: 50_000_000_000 }]);
    });

    it("shows a cache limit and a read-ahead the menus lack, as they are", async () => {
      open({
        "GET /settings": {
          ...serverSettings,
          transcodeCacheCapBytes: 7_500_000_000,
          readAheadSeconds: 45,
        },
      });
      await ready();
      expect(select("Cache limit").selectedOptions[0].textContent).toBe("7.5 GB");
      expect(select("Read-ahead").selectedOptions[0].textContent).toBe("45 seconds");
    });

    it("sets the read-ahead", async () => {
      open();
      await ready();
      expect(select("Read-ahead").selectedOptions[0].textContent).toBe("5 minutes");
      await userEvent.selectOptions(select("Read-ahead"), "600");
      await until(() => puts().length);
      expect(puts()).toEqual([{ serverName: "Den", readAheadSeconds: 600 }]);
      expect(select("Read-ahead").selectedOptions[0].textContent).toBe("10 minutes");
    });

    it("puts a transcode limit back and says why when the server refuses it", async () => {
      open({ "PUT /settings": () => refusal("maxTranscodes is out of range") });
      await ready();
      await userEvent.selectOptions(select("Simultaneous transcodes"), "8");
      await screen.findByText("maxTranscodes is out of range");
      expect(select("Simultaneous transcodes").value).toBe("3");
    });
  });

  describe("metadata", () => {
    const metadataKey = () => screen.getByLabelText<HTMLInputElement>("TMDB API key");
    const button = (n: string) => card("Metadata sources").queryByRole("button", { name: n });

    it("says when no TMDB key is set", async () => {
      open({ "GET /settings": { ...serverSettings, metadata: { hasTmdbKey: false } } });
      await ready();
      expect(card("Metadata sources").getByText("Not configured").classList).toContain("err");
      expect(button("Remove key")).toBeNull();
    });

    it("saves a TMDB key, never shows it, and offers to remove it", async () => {
      open({
        "GET /settings": { ...serverSettings, metadata: { hasTmdbKey: false } },
        "PUT /settings": () => ({ ...serverSettings, metadata: { hasTmdbKey: true } }),
      });
      await ready();
      expect(metadataKey().type).toBe("password");
      expect(metadataKey().value).toBe("");
      await userEvent.type(metadataKey(), " abc123 ");
      await userEvent.click(button("Save")!);
      await card("Metadata sources").findByText("Key set");
      expect(puts()).toEqual([{ serverName: "Den", tmdbKey: "abc123" }]);
      expect(metadataKey().value).toBe("");
      expect(card("Metadata sources").getByText("Saved")).toBeTruthy();
      expect(button("Remove key")).toBeTruthy();
    });

    it("removes the stored TMDB key", async () => {
      open({ "PUT /settings": () => ({ ...serverSettings, metadata: { hasTmdbKey: false } }) });
      await ready();
      await userEvent.click(button("Remove key")!);
      await card("Metadata sources").findByText("Not configured");
      expect(puts()).toEqual([{ serverName: "Den", tmdbKey: "" }]);
      expect(card("Metadata sources").getByText("Removed")).toBeTruthy();
      expect(button("Remove key")).toBeNull();
    });

    it("shows a rejected TMDB key's error on the field", async () => {
      open({
        "PUT /settings": () =>
          refusal("invalid request", [{ field: "tmdbKey", message: "TMDB rejected this key" }]),
      });
      await ready();
      await userEvent.type(metadataKey(), "wrong");
      await userEvent.click(button("Save")!);
      const described = await waitFor(() => {
        const el = document.getElementById(metadataKey().getAttribute("aria-describedby")!)!;
        expect(el.textContent).toBe("TMDB rejected this key");
        return el;
      });
      expect(within(described).getByRole("alert").hidden).toBe(false);
      expect(metadataKey().getAttribute("aria-invalid")).toBe("true");
      expect(card("Metadata sources").getByText("Key set")).toBeTruthy();
    });

    it("does not send an empty TMDB key as a removal, and says to enter one", async () => {
      open();
      await ready();
      await userEvent.click(button("Save")!);
      expect((await card("Metadata sources").findByText("Enter a key.")).getAttribute("role")).toBe(
        "alert",
      );
      expect(puts()).toEqual([]);
    });

    it("sets the metadata source and mode side by side", async () => {
      let metadata = { hasTmdbKey: true, source: "local", mode: "only" };
      open({
        "GET /settings": { ...serverSettings, metadata },
        "PUT /settings": (b: unknown) => {
          const { metadataSource: source, metadataMode: mode } = b as Record<string, string>;
          metadata = { hasTmdbKey: true, source, mode };
          return { ...serverSettings, metadata };
        },
      });
      await ready();
      expect(select("Metadata source").value).toBe("local");
      expect(select("Metadata mode").value).toBe("only");
      await userEvent.selectOptions(select("Metadata source"), "remote");
      await card("Metadata sources").findByText("Saved");
      expect(puts()).toEqual([
        { serverName: "Den", metadataSource: "remote", metadataMode: "only" },
      ]);
      expect(select("Metadata source").value).toBe("remote");
    });

    it.each([
      ["local", "only", false],
      ["local", "preferred", true],
      ["remote", "only", true],
      ["remote", "preferred", true],
    ])(
      "says a missing TMDB key leaves movies and TV local: %s %s shows it %s",
      async (source, mode, shown) => {
        open({
          "GET /settings": {
            ...serverSettings,
            metadata: { hasTmdbKey: false, source, mode },
          },
        });
        await ready();
        expect(!!card("Metadata sources").queryByText(/No TMDB key is set/)).toBe(shown);
      },
    );

    it("says nothing of a missing key when one is set", async () => {
      open({
        "GET /settings": {
          ...serverSettings,
          metadata: { hasTmdbKey: true, source: "remote", mode: "only" },
        },
      });
      await ready();
      expect(card("Metadata sources").queryByText(/No TMDB key is set/)).toBeNull();
    });

    it("says the TMDB key is not used while metadata is Local only, and drops it once that changes", async () => {
      open({
        "GET /settings": {
          ...serverSettings,
          metadata: { hasTmdbKey: true, source: "local", mode: "only" },
        },
        "PUT /settings": () => ({
          ...serverSettings,
          metadata: { hasTmdbKey: true, source: "local", mode: "preferred" },
        }),
      });
      await ready();
      expect(
        card("Metadata sources").getByText("Not used while metadata is Local only."),
      ).toBeTruthy();
      await userEvent.selectOptions(select("Metadata mode"), "preferred");
      await card("Metadata sources").findByText("Saved");
      expect(
        card("Metadata sources").queryByText("Not used while metadata is Local only."),
      ).toBeNull();
    });
  });

  describe("requests", () => {
    const sw = (n: string) => card("Requests").getByRole<HTMLInputElement>("switch", { name: n });

    it("is disabled until the admin's own TMDB key is saved, and so is auto-approve until requests are on", async () => {
      open({
        "GET /settings": {
          ...serverSettings,
          metadata: { hasTmdbKey: true, ownTmdbKey: false },
        },
      });
      await ready();
      expect(sw("Requests").disabled).toBe(true);
      expect(card("Requests").getByText("Save your own TMDB key first")).toBeTruthy();
      expect(sw("Approve requests automatically").disabled).toBe(true);
      expect(card("Requests").getByText("Turn on requests first")).toBeTruthy();
    });

    it("turns requests on once a key is saved, which frees auto-approve", async () => {
      open();
      await ready();
      expect(card("Requests").queryByText("Save your own TMDB key first")).toBeNull();
      expect(sw("Approve requests automatically").disabled).toBe(true);
      await userEvent.click(sw("Requests"));
      await card("Requests").findByText("Saved");
      expect(puts()).toEqual([{ serverName: "Den", requestsEnabled: true }]);
      expect(sw("Requests").checked).toBe(true);
      expect(sw("Approve requests automatically").disabled).toBe(false);
      expect(card("Requests").queryByText("Turn on requests first")).toBeNull();
    });

    it("turns on approving requests automatically", async () => {
      open({ "GET /settings": { ...serverSettings, requestsEnabled: true } });
      await ready();
      await userEvent.click(sw("Approve requests automatically"));
      await until(() => puts().length === 1);
      expect(puts()).toEqual([{ serverName: "Den", requestsAutoApprove: true }]);
      expect(sw("Approve requests automatically").checked).toBe(true);
    });

    it("keeps auto-approve as it was set while requests are off", async () => {
      open({ "GET /settings": { ...serverSettings, requestsAutoApprove: true } });
      await ready();
      expect(sw("Approve requests automatically").checked).toBe(true);
      expect(sw("Approve requests automatically").disabled).toBe(true);
    });

    it("puts the switch back and says why when the server refuses", async () => {
      open({ "PUT /settings": () => refusal("requestsEnabled needs a TMDB key") });
      await ready();
      await userEvent.click(sw("Requests"));
      await card("Requests").findByText("requestsEnabled needs a TMDB key");
      expect(sw("Requests").checked).toBe(false);
    });
  });

  it("turns Gravatar pictures on from the Profiles card", async () => {
    open({ "GET /settings": { ...serverSettings, gravatar: false } });
    await ready();
    const sw = screen.getByRole<HTMLInputElement>("switch", { name: "Gravatar" });
    expect(sw.checked).toBe(false);
    await userEvent.click(sw);
    await card("Profiles").findByText("Saved");
    expect(puts()).toEqual([{ serverName: "Den", gravatar: true }]);
    expect(sw.checked).toBe(true);
  });

  it("saves the server name as it is committed, and the sidebar and title follow", async () => {
    open({ "GET /settings": { ...serverSettings, tasksPaused: true } });
    await ready();
    const name = screen.getByRole<HTMLInputElement>("textbox", { name: "Server name" });
    expect(name.value).toBe("Den");
    await userEvent.clear(name);
    await userEvent.type(name, "Basement");
    expect(puts()).toEqual([]);
    await userEvent.tab();
    await card("Server").findByText("Saved");
    expect(puts()).toEqual([{ serverName: "Basement" }]);
    await until(() => document.title === "Settings - Basement Admin");
    expect(document.querySelector("aside .brand")?.textContent).toBe("BasementAdmin");
  });

  it("asks for a server name rather than save an empty one", async () => {
    open();
    await ready();
    const name = screen.getByRole<HTMLInputElement>("textbox", { name: "Server name" });
    await userEvent.clear(name);
    await userEvent.tab();
    expect(card("Server").getByText("A name is required.")).toBeTruthy();
    expect(puts()).toEqual([]);
  });

  describe("email", () => {
    type Email = typeof serverSettings.email & { host?: string; from?: string; username?: string };
    // Merges an update as the server does: the password comes back only as hasPassword.
    const saving = (email: Email) => ({
      "PUT /settings": (b: unknown) => {
        const { password, ...rest } = (b as { email: Email & { password?: string } }).email;
        Object.assign(email, rest, password ? { hasPassword: true } : {});
        return { ...serverSettings, email: { ...email } };
      },
    });
    const sw = () => screen.getByRole<HTMLInputElement>("switch", { name: "Send email" });
    const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
    const emails = () => puts().map((p) => (p as { email: unknown }).email);
    const commit = async (label: string, value: string) => {
      await userEvent.clear(field(label));
      if (value) await userEvent.type(field(label), value);
      await userEvent.tab();
    };

    it("shows only the switch while off, and turns on once the server and From are saved", async () => {
      const email: Email = { ...serverSettings.email };
      open(saving(email));
      await ready();
      expect(sw().checked).toBe(false);
      expect(screen.queryByLabelText("Mail server host")).toBeNull();
      expect(card("Email").queryByText("What gets sent")).toBeNull();
      await userEvent.click(sw());
      await card("Email").findByText("Fill in the mail server and From to start sending.");
      expect(emails()).toEqual([]);
      expect(card("Email").getByText("What gets sent")).toBeTruthy();
      await commit("Mail server host", "smtp.example.com");
      await until(() => emails().length === 1);
      await commit("Port", "587");
      await until(() => emails().length === 2);
      await userEvent.selectOptions(
        screen.getByRole("combobox", { name: "Encryption" }),
        "starttls",
      );
      await until(() => emails().length === 3);
      await commit("Username", "ada");
      await until(() => emails().length === 4);
      await commit("From", "tv@example.com");
      await until(() => emails().length === 5);
      expect(emails()).toEqual([
        { host: "smtp.example.com", port: 465 },
        { host: "smtp.example.com", port: 587 },
        { encryption: "starttls" },
        { username: "ada" },
        { from: "tv@example.com", enabled: true },
      ]);
      expect(email.enabled).toBe(true);
      await waitFor(() => expect(card("Email").queryByText(/Fill in the mail server/)).toBeNull());
      await userEvent.click(sw());
      await until(() => emails().length === 6);
      expect(emails().at(-1)).toEqual({ enabled: false });
      expect(screen.queryByLabelText("Mail server host")).toBeNull();
    });

    it("keeps what was typed when the switch is turned off and on again", async () => {
      open(saving({ ...serverSettings.email }));
      await ready();
      await userEvent.click(sw());
      await commit("Mail server host", "smtp.example.com");
      await until(() => emails().length === 1);
      await userEvent.click(sw());
      await userEvent.click(sw());
      expect(field("Mail server host").value).toBe("smtp.example.com");
    });

    it("puts the switch back and says why when the server refuses it", async () => {
      const email = { ...serverSettings.email, enabled: true, host: "h", from: "f@x.y" };
      open({
        "GET /settings": { ...serverSettings, email },
        "PUT /settings": () => refusal("email.host is unreachable"),
      });
      await ready();
      await userEvent.click(sw());
      await screen.findByText("email.host is unreachable");
      expect(sw().checked).toBe(true);
      expect(field("Mail server host")).toBeTruthy();
    });

    it("sends a typed password once and never shows it", async () => {
      const email: Email = { ...serverSettings.email, enabled: true, host: "h", from: "f@x.y" };
      open({
        "GET /settings": { ...serverSettings, email, publicUrl: "https://tv.example.com" },
        ...saving(email),
      });
      await ready();
      expect(field("Password").value).toBe("");
      expect(field("Password").placeholder).toBe("");
      await commit("Password", "s3cret");
      await until(() => field("Password").placeholder === "Saved. Type to replace.");
      expect(emails()).toEqual([{ password: "s3cret" }]);
      expect(field("Password").value).toBe("");
      await commit("Password", "");
      expect(emails()).toHaveLength(1);
      expect(card("Email").queryByText(/Links in email need a public address/)).toBeNull();
    });

    it("saves a row on Enter too, and not when its text did not change", async () => {
      const email: Email = { ...serverSettings.email, enabled: true, host: "h", from: "f@x.y" };
      open({ "GET /settings": { ...serverSettings, email }, ...saving(email) });
      await ready();
      await userEvent.click(field("Username"));
      await userEvent.tab();
      expect(emails()).toEqual([]);
      await userEvent.type(field("Username"), "ada{Enter}");
      await until(() => emails().length === 1);
      expect(emails()).toEqual([{ username: "ada" }]);
    });

    it("warns without a public address and sends a test to the admin", async () => {
      const email = { ...serverSettings.email, enabled: true, host: "h", from: "f@x.y" };
      let answerWith = (): Response => none();
      open({
        "GET /settings": { ...serverSettings, email },
        "POST /settings/email/test": () => answerWith(),
      });
      await ready();
      expect(
        card("Email").getByText("Links in email need a public address. Set RABBIT_EARS_URL."),
      ).toBeTruthy();
      expect(
        card("Email").getByText("Sends one message to your own address, ada@example.com"),
      ).toBeTruthy();
      await userEvent.click(card("Email").getByRole("button", { name: "Send Test Email" }));
      await card("Email").findByText("Sent. Check your inbox.");
      answerWith = () =>
        json({ code: "conflict", message: "could not send: 535 bad credentials" }, 409);
      await userEvent.click(card("Email").getByRole("button", { name: "Send Test Email" }));
      await card("Email").findByText("could not send: 535 bad credentials");
      expect(card("Email").queryByText("Sent. Check your inbox.")).toBeNull();
    });
  });

  describe("admin account", () => {
    it("changes the admin's own password and refuses a mismatch or a short one", async () => {
      open();
      await ready();
      expect(card("Admin account").getByText("Signed in as ada@example.com")).toBeTruthy();
      await userEvent.click(card("Admin account").getByRole("button", { name: "Change password" }));
      const form = card("Admin account");
      await userEvent.type(form.getByLabelText("Current password"), "old password here");
      await userEvent.type(form.getByLabelText("New password"), "short");
      await userEvent.type(form.getByLabelText("Confirm new password"), "short");
      await userEvent.click(form.getByRole("button", { name: "Change password" }));
      expect((await form.findByRole("alert")).textContent).toBe("Use at least 12 characters.");
      await userEvent.clear(form.getByLabelText("New password"));
      await userEvent.type(form.getByLabelText("New password"), "correct horse battery");
      await userEvent.clear(form.getByLabelText("Confirm new password"));
      await userEvent.type(form.getByLabelText("Confirm new password"), "correct horse batterx");
      await userEvent.click(form.getByRole("button", { name: "Change password" }));
      expect((await form.findByRole("alert")).textContent).toBe("The passwords do not match.");
      expect(calls.find((c) => c.key === "PUT /me/password")).toBeUndefined();
      await userEvent.clear(form.getByLabelText("Confirm new password"));
      await userEvent.type(form.getByLabelText("Confirm new password"), "correct horse battery");
      await userEvent.click(form.getByRole("button", { name: "Change password" }));
      await form.findByText("Password changed. Your other devices are signed out.");
      expect(calls.find((c) => c.key === "PUT /me/password")?.body).toEqual({
        currentPassword: "old password here",
        newPassword: "correct horse battery",
      });
    });

    it("shows the server's refusal, and Cancel goes back to the idle row", async () => {
      open({
        "PUT /me/password": () => json({ code: "forbidden", message: "wrong password" }, 403),
      });
      await ready();
      await userEvent.click(card("Admin account").getByRole("button", { name: "Change password" }));
      const form = card("Admin account");
      await userEvent.type(form.getByLabelText("Current password"), "nope");
      await userEvent.type(form.getByLabelText("New password"), "correct horse battery");
      await userEvent.type(form.getByLabelText("Confirm new password"), "correct horse battery");
      await userEvent.click(form.getByRole("button", { name: "Change password" }));
      await form.findByText("wrong password");
      await userEvent.click(form.getByRole("button", { name: "Cancel" }));
      expect(form.getByText("Signed in as ada@example.com")).toBeTruthy();
    });
  });

  describe("API keys", () => {
    const key = (id: number, name: string, extra = {}) => ({
      id: uid(id),
      name,
      access: "read",
      accountId: uid(1),
      accountName: "Ada",
      createdAt: "2026-01-01T00:00:00Z",
      modifiedAt: "2026-01-01T00:00:00Z",
      ...extra,
    });
    const live = key(11, "Home Assistant", {
      lastUsedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
    });
    const lapsed = key(12, "Old importer", { expiresAt: "2020-11-01T12:00:00Z" });
    const rowOf = (name: string) => screen.getByRole("row", { name: new RegExp(name) });
    const buttons = (el: HTMLElement) =>
      within(el)
        .getAllByRole("button")
        .map((b) => b.textContent);
    const edit = (name: string) =>
      userEvent.click(within(rowOf(name)).getByRole("button", { name: "Edit" }));
    const dialogBox = () => [...document.querySelectorAll<HTMLElement>(".dialog")].at(-1)!;

    it("lists keys with their access and who made them, an expired one greyed, each with Edit only", async () => {
      open({ "GET /api-keys": page([live, key(13, "Provisioning", { access: "admin" }), lapsed]) });
      await ready();
      const cells = within(rowOf("Home Assistant"))
        .getAllByRole("cell")
        .map((c) => c.textContent);
      expect(cells.slice(0, 5)).toEqual(["Home Assistant", "Read only", "Ada", "Never", "4m ago"]);
      expect(rowOf("Home Assistant").querySelector("time")?.title).toBeTruthy();
      expect(buttons(rowOf("Home Assistant"))).toEqual(["Edit"]);
      expect(within(rowOf("Provisioning")).getByText("Admin").classList).toContain("warn");
      expect(rowOf("Old importer").classList).toContain("expired");
      expect(rowOf("Home Assistant").classList).not.toContain("expired");
      expect(rowOf("Old importer").textContent).toContain("Expired ");
      expect(buttons(rowOf("Old importer"))).toEqual(["Edit"]);
      expect(card("API keys").getByRole("heading").textContent).toBe("API keys3New API Key");
    });

    it("sorts by a clicked header, dates chronologically and never-expiring last", async () => {
      open({
        "GET /api-keys": page([
          key(21, "Bravo", {
            expiresAt: "2099-02-01T00:00:00Z",
            lastUsedAt: "2026-03-01T00:00:00Z",
          }),
          key(22, "Alpha"),
          key(23, "Charlie", {
            expiresAt: "2099-01-01T00:00:00Z",
            lastUsedAt: "2026-02-01T00:00:00Z",
          }),
        ]),
      });
      await ready();
      const order = () =>
        within(screen.getByRole("region", { name: "API keys" }))
          .getAllByRole("row")
          .slice(1)
          .map((r) => within(r).getAllByRole("cell")[0].textContent);
      const sortBy = (n: string) =>
        userEvent.click(card("API keys").getByRole("button", { name: n }));
      await sortBy("Name");
      expect(order()).toEqual(["Alpha", "Bravo", "Charlie"]);
      await sortBy("Expires");
      expect(order()).toEqual(["Charlie", "Bravo", "Alpha"]);
      await sortBy("Last used");
      expect(order()).toEqual(["Alpha", "Charlie", "Bravo"]);
    });

    it("opens a side sheet titled for the key, showing its details and closing without changes", async () => {
      open({ "GET /api-keys": page([live]) });
      await ready();
      await edit("Home Assistant");
      expect(sheet().querySelector("h1")?.textContent).toBe("Edit Home Assistant");
      expect(sheet().textContent).toContain("Read only");
      expect(sheet().textContent).toContain("Ada");
      expect(buttons(sheet())).toEqual(expect.arrayContaining(["Rotate", "Revoke"]));
      expect(sheet().querySelector(".dangers")).not.toBeNull();
      await userEvent.click(within(sheet()).getByRole("button", { name: "Close" }));
      expect(document.querySelector(".dialog")).toBeNull();
    });

    it("offers an expired key only Delete", async () => {
      open({ "GET /api-keys": page([lapsed]) });
      await ready();
      await edit("Old importer");
      expect(sheet().querySelector("h1")?.textContent).toBe("Edit Old importer");
      expect(buttons(sheet().querySelector<HTMLElement>(".dangers")!)).toEqual(["Delete"]);
    });

    it("creates a key from the dialog and shows its secret once", async () => {
      const writeText = vi.fn(() => Promise.resolve());
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      let listed: unknown[] = [];
      open({
        "GET /api-keys": () => page(listed),
        "POST /api-keys": (b: unknown) => {
          listed = [key(14, "Backup", b as object)];
          return { apiKey: listed[0], secret: "re_secret" };
        },
      });
      await ready();
      await userEvent.click(card("API keys").getByRole("button", { name: "New API Key" }));
      expect(dialogBox().querySelector("h1")?.textContent).toBe("New API Key");
      expect(dialogBox().textContent).toContain("No key can change passwords or PINs");
      const d = within(dialogBox());
      await userEvent.type(d.getByLabelText("Name"), "Backup");
      await userEvent.click(d.getByRole("radio", { name: /Read and write/ }));
      const expires = d.getByLabelText("Expires");
      expect([...(expires as HTMLSelectElement).options].map((o) => o.text)).toEqual([
        "Never",
        "In 30 days",
        "In 90 days",
        "In 1 year",
      ]);
      await userEvent.selectOptions(expires, "30");
      await userEvent.click(d.getByRole("button", { name: "Create Key" }));
      await screen.findByRole("dialog", { name: "Copy your key now" });
      const sent = calls.find((c) => c.key === "POST /api-keys")!.body as Record<string, string>;
      expect(sent.name).toBe("Backup");
      expect(sent.access).toBe("write");
      const days = (Date.parse(sent.expiresAt) - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(29.9);
      expect(days).toBeLessThanOrEqual(30);
      expect(dialogBox().textContent).toContain("re_secret");
      await userEvent.click(within(dialogBox()).getByRole("button", { name: "Copy" }));
      expect(writeText).toHaveBeenCalledWith("re_secret");
      await userEvent.click(within(dialogBox()).getByRole("button", { name: "Done" }));
      expect(document.querySelector(".dialog")).toBeNull();
      await within(card("API keys").getByRole("table")).findByText("Read and write");
    });

    it("sends no expiry for a key that never expires, and shows the server's refusal", async () => {
      let refuse = true;
      open({
        "POST /api-keys": (b: unknown) =>
          refuse
            ? refusal("name is taken")
            : { apiKey: key(15, "Forever", b as object), secret: "re_x" },
      });
      await ready();
      await userEvent.click(card("API keys").getByRole("button", { name: "New API Key" }));
      await userEvent.type(within(dialogBox()).getByLabelText("Name"), "Forever");
      await userEvent.click(within(dialogBox()).getByRole("button", { name: "Create Key" }));
      await within(dialogBox()).findByText("name is taken");
      refuse = false;
      await userEvent.click(within(dialogBox()).getByRole("button", { name: "Create Key" }));
      await screen.findByRole("dialog", { name: "Copy your key now" });
      expect(calls.filter((c) => c.key === "POST /api-keys").at(-1)?.body).toEqual({
        name: "Forever",
        access: "read",
      });
    });

    it("rotates only after asking, then shows the new secret", async () => {
      open({
        "GET /api-keys": page([live]),
        [`POST /api-keys/${uid(11)}/rotate`]: { apiKey: live, secret: "re_rotated" },
      });
      await ready();
      await edit("Home Assistant");
      await userEvent.click(within(sheet()).getByRole("button", { name: "Rotate" }));
      expect(
        asked().getByText(/^Home Assistant gets a new key and the current one stops/),
      ).toBeTruthy();
      await answer("No");
      expect(calls.find((c) => c.key.endsWith("/rotate"))).toBeUndefined();
      await userEvent.click(within(sheet()).getByRole("button", { name: "Rotate" }));
      await answer("Yes");
      await screen.findByRole("dialog", { name: "Copy your key now" });
      expect(dialogBox().textContent).toContain("re_rotated");
      expect(document.querySelector(".dialog.sheet")).toBeNull();
    });

    it("revokes a live key and deletes an expired one after asking", async () => {
      let listed = [live, lapsed];
      open({
        "GET /api-keys": () => page(listed),
        [`DELETE /api-keys/${uid(11)}`]: () => {
          listed = [lapsed];
          return none();
        },
        [`DELETE /api-keys/${uid(12)}`]: () => {
          listed = [];
          return none();
        },
      });
      await ready();
      await edit("Home Assistant");
      await userEvent.click(within(sheet()).getByRole("button", { name: "Revoke" }));
      expect(
        asked().getByText("Revoke Home Assistant? Anything using it stops working at once."),
      ).toBeTruthy();
      await answer("No");
      expect(calls.find((c) => c.key.startsWith("DELETE /api-keys"))).toBeUndefined();
      await userEvent.click(within(sheet()).getByRole("button", { name: "Revoke" }));
      await answer("Yes");
      await until(() => !screen.queryByRole("row", { name: /Home Assistant/ }));
      await edit("Old importer");
      await userEvent.click(within(sheet()).getByRole("button", { name: "Delete" }));
      expect(asked().getByText("Delete Old importer?")).toBeTruthy();
      await answer("Yes");
      await card("API keys").findByText("No API keys yet.");
    });
  });

  it("danger zone actions confirm in the page before acting", async () => {
    const confirm = vi.spyOn(window, "confirm");
    open();
    await ready();
    const zone = card("Danger zone");
    await userEvent.click(zone.getByRole("button", { name: "Clear cache" }));
    expect(calls.find((c) => c.key === "DELETE /transcode-cache")).toBeUndefined();
    await answer("No");
    expect(document.querySelector(".dialog")).toBeNull();
    expect(calls.find((c) => c.key === "DELETE /transcode-cache")).toBeUndefined();
    await userEvent.click(zone.getByRole("button", { name: "Clear cache" }));
    await answer("Yes");
    await zone.findByText("Cleared");
    expect(calls.find((c) => c.key === "DELETE /transcode-cache")).toBeTruthy();
    await userEvent.click(zone.getByRole("button", { name: "Refresh all" }));
    await answer("Yes");
    await zone.findByText("Queued");
    expect(calls.find((c) => c.key === "POST /metadata/refresh")).toBeTruthy();
    expect(confirm).not.toHaveBeenCalled();
  });
});
