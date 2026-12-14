// A new server's setup: the three steps over a mocked API, signed out.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, health, json, me, renderAdmin, until } from "../test-support";

const token = () => localStorage.getItem("rabbit-ears.admin.token");
const library = { id: uid(5), name: "Movies", kind: "movies" };

/** A server that is set up once /setup answers, as the real one is. */
const server = (extra = {}) => {
  let setup = true;
  return {
    "GET /health": () => ({ ...health, setupRequired: setup }),
    "POST /setup": () => ((setup = false), { token: "tok", me: me() }),
    "GET /me": me(),
    "GET /attention": { identity: 0, unstreamable: 0, missing: 0, failed: 0 },
    ...extra,
  };
};

const open = (routes = server()) => renderAdmin("/", routes, { token: null });

async function createAdmin(u: ReturnType<typeof userEvent.setup>) {
  await u.type(await screen.findByLabelText("Name"), "Ada");
  await u.type(screen.getByLabelText("Email"), "ada@example.com");
  await u.type(screen.getByLabelText("Password"), "correct horse battery");
  await u.type(screen.getByLabelText("Confirm password"), "correct horse battery");
  await u.click(screen.getByRole("button", { name: "Create admin account" }));
}

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("first run", () => {
  it("offers no form to a visitor beyond the server's own network, which setup refuses", async () => {
    open({ "GET /health": { ...health, setupRequired: true, setupFromHere: false } } as never);
    expect(
      await screen.findByText(
        /First run must be opened from a device on the server's own network\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create admin account" })).toBeNull();
    expect(calls.map((c) => c.key)).toEqual(["GET /health"]);
  });

  it("validates the admin, names the server and adds a library, then opens the dashboard", async () => {
    open(
      server({
        "POST /libraries": library,
        [`POST /libraries/${uid(5)}/folders`]: { id: uid(1), libraryId: uid(5), path: "/m" },
        "GET /stats": {
          cpuPercent: 1,
          memoryUsedBytes: 1,
          memoryTotalBytes: 2,
          storageUsedBytes: 1,
          storageTotalBytes: 2,
          activeTranscodes: 0,
          maxTranscodes: 3,
        },
        "GET /libraries": { items: [] },
        "GET /tasks": { items: [] },
        "GET /sessions": { items: [] },
        "GET /conversions": { items: [] },
      }),
    );
    const u = userEvent.setup();
    const go = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Create admin account",
    });
    const steps = screen.getByRole("list", { name: "Setup steps" });
    expect(steps.textContent).toBe("1Create admin2Name server3Add a library");
    expect(steps.querySelector("[aria-current=step]")?.textContent).toBe("1Create admin");
    expect(go.disabled).toBe(true);
    await u.type(screen.getByLabelText("Name"), "Ada");
    await u.type(screen.getByLabelText("Email"), "ada@example.com");
    await u.type(screen.getByLabelText("Password"), "short");
    await u.type(screen.getByLabelText("Confirm password"), "short");
    expect(go.disabled).toBe(true);
    expect(screen.getByText("Use at least 12 characters.")).toBeTruthy();
    await u.clear(screen.getByLabelText("Password"));
    await u.type(screen.getByLabelText("Password"), "correct horse battery");
    expect(screen.getByText("Passwords do not match.")).toBeTruthy();
    expect(go.disabled).toBe(true);
    await u.clear(screen.getByLabelText("Confirm password"));
    await u.type(screen.getByLabelText("Confirm password"), "correct horse battery");
    expect(go.disabled).toBe(false);
    await u.click(go);

    expect(await screen.findByRole("heading", { name: "Name your server" })).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>("Server name").value).toBe("Rabbit Ears");
    await u.clear(screen.getByLabelText("Server name"));
    await u.type(screen.getByLabelText("Server name"), "Den");
    await u.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("heading", { name: "Add a library" })).toBeTruthy();
    expect(calls.find((c) => c.key === "POST /setup")?.body).toEqual({
      name: "Ada",
      email: "ada@example.com",
      password: "correct horse battery",
      serverName: "Den",
      deviceName: "Admin web",
      platform: "web",
    });
    expect(token()).toBe("tok");

    // Choosing TV renames a library still named for the other kind.
    await u.selectOptions(screen.getByLabelText("Kind"), "tv");
    expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe("TV");
    await u.type(screen.getByLabelText("Folder path"), "/m");
    await u.click(screen.getByRole("button", { name: "Add library" }));
    expect(await screen.findByRole("heading", { name: "Dashboard" })).toBeTruthy();
    expect(calls.find((c) => c.key === "POST /libraries")?.body).toEqual({
      name: "TV",
      kind: "tv",
      scanHour: 3,
      watchFiles: true,
    });
    expect(calls.find((c) => c.key === `POST /libraries/${uid(5)}/folders`)?.body).toEqual({
      path: "/m",
    });
  });

  it("skips the library and opens the dashboard", async () => {
    open(
      server({
        "GET /stats": {
          cpuPercent: 1,
          memoryUsedBytes: 1,
          memoryTotalBytes: 2,
          storageUsedBytes: 1,
          storageTotalBytes: 2,
          activeTranscodes: 0,
          maxTranscodes: 3,
        },
        "GET /libraries": { items: [] },
        "GET /tasks": { items: [] },
        "GET /sessions": { items: [] },
        "GET /conversions": { items: [] },
      }),
    );
    const u = userEvent.setup();
    await createAdmin(u);
    await u.click(await screen.findByRole("button", { name: "Continue" }));
    await u.click(await screen.findByRole("button", { name: "Skip for now" }));
    expect(await screen.findByRole("heading", { name: "Dashboard" })).toBeTruthy();
    expect(calls.some((c) => c.key === "POST /libraries")).toBe(false);
  });

  it("says an admin already exists when setup is refused as taken", async () => {
    open({
      "GET /health": { ...health, setupRequired: true },
      "POST /setup": () => json({ code: "conflict", message: "taken" }, 409),
    } as never);
    const u = userEvent.setup();
    await createAdmin(u);
    await u.click(await screen.findByRole("button", { name: "Continue" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "An admin already exists. Reload to sign in.",
    );
    expect(token()).toBeNull();
  });

  it("keeps the library when its folder is refused and sends only the folder again", async () => {
    let refuse = true;
    open(
      server({
        "POST /libraries": library,
        [`POST /libraries/${uid(5)}/folders`]: (b: unknown) =>
          refuse && (b as { path: string }).path === "/nope"
            ? json({ code: "bad_request", message: "path: not a folder" }, 400)
            : { id: uid(1), libraryId: uid(5), path: "/m" },
        "GET /stats": {
          cpuPercent: 1,
          memoryUsedBytes: 1,
          memoryTotalBytes: 2,
          storageUsedBytes: 1,
          storageTotalBytes: 2,
          activeTranscodes: 0,
          maxTranscodes: 3,
        },
        "GET /libraries": { items: [] },
        "GET /tasks": { items: [] },
        "GET /sessions": { items: [] },
        "GET /conversions": { items: [] },
      }),
    );
    const u = userEvent.setup();
    await createAdmin(u);
    await u.click(await screen.findByRole("button", { name: "Continue" }));
    await u.type(await screen.findByLabelText("Folder path"), "/nope");
    await u.click(screen.getByRole("button", { name: "Add library" }));
    expect((await screen.findByRole("alert")).textContent).toBe("path: not a folder");
    refuse = false;
    await u.clear(screen.getByLabelText("Folder path"));
    await u.type(screen.getByLabelText("Folder path"), "/m");
    await u.click(screen.getByRole("button", { name: "Add library" }));
    await until(() => screen.queryByRole("heading", { name: "Dashboard" }));
    expect(calls.filter((c) => c.key.startsWith("POST /libraries")).map((c) => c.key)).toEqual([
      "POST /libraries",
      `POST /libraries/${uid(5)}/folders`,
      `POST /libraries/${uid(5)}/folders`,
    ]);
  });
});
