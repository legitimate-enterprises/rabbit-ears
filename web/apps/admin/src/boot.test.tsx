// The admin's way in and its frame: the auth gate, sign in, the sidebar and its attention poll.
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { leave } from "./session";
import { calls, health, json, me, renderAdmin, shell, until } from "./test-support";

const token = () => localStorage.getItem("rabbit-ears.admin.token");
let left: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  left = vi.spyOn(leave, "to").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  left.mockRestore();
});

describe("auth gate", () => {
  it("sends a signed-in non-admin to the client", async () => {
    renderAdmin(
      "/settings",
      shell({ "GET /me": { ...me(), account: { ...me().account, isAdmin: false } } }),
    );
    await until(() => left.mock.calls.length);
    expect(left).toHaveBeenCalledWith("/", true);
    expect(screen.queryByRole("navigation", { name: "Admin" })).toBeNull();
  });

  it("sends an admin whose browser has a kid's profile active, which the server refuses", async () => {
    renderAdmin("/settings", shell({ "GET /me": me(2) }));
    await until(() => left.mock.calls.length);
    expect(left).toHaveBeenCalledWith("/", true);
  });

  it("sends a locked device to the client's Who’s watching, which returns here", async () => {
    renderAdmin("/sso", shell({ "GET /me": me(1, { locked: true }) }));
    await until(() => left.mock.calls.length);
    expect(left).toHaveBeenCalledWith(`/who?then=${encodeURIComponent("/admin/sso")}`, true);
  });

  it("signs in as the admin app, and an SSO return lands on the page it began on", async () => {
    sessionStorage.setItem("rabbit-ears.sso.from", "/admin/sso");
    history.replaceState(null, "", "/admin/#sso=one-time");
    renderAdmin(
      "/#sso=one-time",
      shell({
        "GET /auth/sso-providers": [{ id: uid(3), name: "Keyhole" }],
        "POST /auth/sso/exchange": { token: "sso-tok", me: me() },
        "GET /admin/sso-providers": { items: [] },
      }),
      { token: null },
    );
    await until(() => token() === "sso-tok");
    expect(await screen.findByRole("heading", { name: "Single sign-on" })).toBeTruthy();
    expect(location.pathname).toBe("/admin/sso");
  });

  it("offers single sign-on that returns to the admin app", async () => {
    renderAdmin("/", shell({ "GET /auth/sso-providers": [{ id: uid(3), name: "Keyhole" }] }), {
      token: null,
    });
    const a = await screen.findByRole("link", { name: "Sign in with Keyhole" });
    expect(a.getAttribute("href")).toBe(`/api/v2/auth/sso/${uid(3)}/start?returnTo=admin`);
  });

  it("shows first run on a server not set up", async () => {
    renderAdmin("/", { "GET /health": { ...health, setupRequired: true } }, { token: null });
    expect(await screen.findByRole("heading", { name: "Create the admin account" })).toBeTruthy();
  });
});

describe("the frame", () => {
  it("opens the dashboard at the root, lists the pages, and titles the window", async () => {
    renderAdmin("/", shell());
    const nav = await screen.findByRole("navigation", { name: "Admin" });
    await until(() => location.pathname === "/admin/dashboard");
    expect(calls.map((c) => c.key)).toContain("POST /auth/media-cookie");
    expect(
      within(nav)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual([
      "Dashboard",
      "Libraries",
      "Stations",
      "Occasions",
      "Households",
      "Requests",
      "Single sign-on",
      "Tasks",
      "Logs",
      "Extensions",
      "Settings",
      "What’s new",
    ]);
    await until(
      () =>
        within(nav).getByRole("link", { name: "Dashboard" }).getAttribute("aria-current") ===
        "page",
    );
    // The title follows the route in an effect, after the links are drawn.
    await until(() => document.title === "Dashboard - Den Admin");
    expect(screen.getByText("Rabbit Ears 1.2.3")).toBeTruthy();
  });

  it("lists Needs attention with its count while something needs it, polling every 5 s", async () => {
    let failed = 0;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderAdmin(
      "/sso",
      shell({
        "GET /attention": () => ({ identity: 1, unstreamable: 0, missing: 0, failed }),
        "GET /admin/sso-providers": { items: [] },
      }),
    );
    const nav = await screen.findByRole("navigation", { name: "Admin" });
    await until(
      () =>
        within(nav).queryByRole("link", { name: /Needs attention/ })?.textContent ===
        "Needs attention1",
    );
    failed = 2;
    await act(() => vi.advanceTimersByTimeAsync(5000));
    await until(
      () =>
        within(nav).queryByRole("link", { name: /Needs attention/ })?.textContent ===
        "Needs attention3",
    );
  });

  it("signs out when the poll finds the device signed out", async () => {
    renderAdmin(
      "/sso",
      shell({
        "GET /attention": () => json({ code: "unauthorized", message: "x" }, 401),
        "GET /admin/sso-providers": { items: [] },
        "POST /auth/sign-out": () => new Response(null, { status: 204 }),
      }),
    );
    await screen.findByRole("heading", { name: "Sign in to Den" });
    expect(token()).toBeNull();
  });

  it("shows a page's failure with Try again, which reads it again", async () => {
    let fail = true;
    renderAdmin(
      "/sso",
      shell({
        "GET /admin/sso-providers": () =>
          fail ? json({ code: "internal", message: "Boom" }, 500) : { items: [] },
      }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe("Boom");
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Single sign-on" })).toBeTruthy();
  });
});
