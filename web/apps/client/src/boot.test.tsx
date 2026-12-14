// The client's way in: sign in, single sign-on, invites, resets, Who’s watching and the device
// lock, against a mocked API.
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@rabbit-ears/core";
import { uid } from "@rabbit-ears/core/uid";
import { profileTabs } from "./device";
import { music, musicFor } from "./music/engine";
import { acct, calls, health, json, me, page, renderApp, shell, until } from "./test-support";

const token = () => localStorage.getItem("rabbit-ears.admin.token");

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  sessionStorage.clear();
});

describe("sign in", () => {
  it("signs in, stores the device token, and says when the password is wrong", async () => {
    let right = false;
    renderApp(
      "/",
      shell({
        "POST /auth/sign-in": () =>
          right ? { token: "tok", me: me() } : json({ code: "unauthorized", message: "x" }, 401),
      }),
      { token: null },
    );
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText("Email"), "h@example.com");
    await u.type(screen.getByLabelText("Password"), "pw");
    await u.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Email or password is wrong.",
    );
    right = true;
    await u.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { name: "Who’s watching?" })).toBeTruthy();
    expect(token()).toBe("tok");
    expect(location.pathname).toBe("/who");
    const sent = calls.find((c) => c.key === "POST /auth/sign-in")!.body as { platform: string };
    expect(sent.platform).toBe("web");
    const keys = calls.map((c) => c.key);
    expect(keys.indexOf("POST /auth/media-cookie")).toBeGreaterThan(
      keys.lastIndexOf("POST /auth/sign-in"),
    );
  });

  it("has the server set the media cookie before drawing a signed-in page", async () => {
    let set!: (r: Response) => void;
    renderApp(
      "/",
      shell({ "POST /auth/media-cookie": () => new Promise<Response>((r) => (set = r)) }),
    );
    await until(() => calls.some((c) => c.key === "POST /auth/media-cookie"));
    await until(() => calls.some((c) => c.key === "GET /me"));
    expect(screen.queryByRole("button", { name: /Helga/ })).toBeNull();
    act(() => set(new Response(null, { status: 204 })));
    expect(await screen.findByRole("button", { name: /Helga/ })).toBeTruthy();
  });

  it("names the server on sign in and in the window's title", async () => {
    renderApp("/", shell(), { token: null });
    expect(await screen.findByRole("heading", { name: "Sign in to Den" })).toBeTruthy();
    expect(document.title).toBe("Den");
  });

  it("asks which household after a sign-in into several, and moves only to another one", async () => {
    const households = [
      { id: uid(1), name: "Helga's" },
      { id: uid(7), name: "Wren's" },
    ];
    renderApp(
      "/",
      shell({
        "POST /auth/sign-in": { token: "tok", me: me(), households },
        "PUT /me/household": {},
      }),
      { token: null },
    );
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText("Email"), "h@example.com");
    await u.type(screen.getByLabelText("Password"), "pw");
    await u.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("heading", { name: "Which household is this browser in?" });
    await u.click(screen.getByRole("radio", { name: /Wren's/ }));
    await u.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("heading", { name: "Who’s watching?" });
    const moved = calls.find((c) => c.key === "PUT /me/household");
    expect(moved?.body).toEqual({ householdId: uid(7) });
  });

  it("exchanges an #sso= code and carries on as a password sign-in does", async () => {
    sessionStorage.setItem("rabbit-ears.sso.from", "/link?code=ABCD-EFGH");
    renderApp(
      "/#sso=one-time",
      shell({
        "GET /auth/sso-providers": [],
        "POST /auth/sso/exchange": { token: "sso-tok", me: me() },
      }),
      { token: null },
    );
    await until(() => token() === "sso-tok");
    expect(calls.find((c) => c.key === "POST /auth/sso/exchange")!.body).toMatchObject({
      code: "one-time",
      platform: "web",
    });
    // Signing in for /link returns to it.
    await until(() => location.pathname === "/link");
    expect(location.search).toBe("?code=ABCD-EFGH");
  });

  it("explains an #sso_error= and offers a button per provider, which returns to the client", async () => {
    renderApp(
      "/#sso_error=no_account",
      shell({ "GET /auth/sso-providers": [{ id: uid(9), name: "Keyhole" }] }),
      { token: null },
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(/No account here is linked/);
    expect(location.hash).toBe("");
    const button = await screen.findByRole("link", { name: "Sign in with Keyhole" });
    expect(button.getAttribute("href")).toBe(`/api/v2/auth/sso/${uid(9)}/start?returnTo=viewer`);
  });

  it("goes to the invite a typed code names", async () => {
    renderApp("/", shell({ "GET /join/{code}": {} }), { token: null });
    const u = userEvent.setup();
    await u.click(await screen.findByText("Have an invite code?"));
    await u.type(screen.getByLabelText("Invite code"), "abcd2345");
    expect(screen.getByLabelText<HTMLInputElement>("Invite code").value).toBe("ABCD-2345");
    await u.click(screen.getByRole("button", { name: "Continue" }));
    await until(() => location.pathname === "/join/ABCD-2345");
  });

  it("accepts an invite, checking the password before it is sent", async () => {
    renderApp(
      "/join/ABCD-2345",
      shell({
        "GET /join/ABCD-2345": { name: "Wren", invitedBy: "Helga" },
        "POST /join/ABCD-2345": { token: "joined", me: me() },
      }),
      { token: null },
    );
    const u = userEvent.setup();
    await screen.findByRole("heading", { name: "Helga invited you to Den" });
    await u.type(screen.getByLabelText("Password"), "short");
    await u.type(screen.getByLabelText("Confirm password"), "short");
    await u.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByText("Use at least 12 characters.")).toBeTruthy();
    expect(calls.some((c) => c.key === "POST /join/ABCD-2345")).toBe(false);
    await u.clear(screen.getByLabelText("Password"));
    await u.clear(screen.getByLabelText("Confirm password"));
    await u.type(screen.getByLabelText("Password"), "a long enough one");
    await u.type(screen.getByLabelText("Confirm password"), "a long enough one");
    await u.click(screen.getByRole("button", { name: "Create account" }));
    await until(() => token() === "joined");
    await until(() => location.pathname === "/who");
  });

  it("says when a reset link is cut short", async () => {
    renderApp("/reset/short", shell(), { token: null });
    expect(
      await screen.findByRole("heading", { name: "This reset link is no longer valid." }),
    ).toBeTruthy();
  });

  it("sends a device the server no longer knows back to sign in", async () => {
    renderApp("/", shell({ "GET /me": () => json({ code: "unauthorized", message: "x" }, 401) }));
    await screen.findByRole("heading", { name: "Sign in to Den" });
    expect(token()).toBeNull();
  });
});

describe("a server not set up", () => {
  it("sends the viewer to the admin app, which sets it up", async () => {
    renderApp("/", { "GET /health": { ...health, setupRequired: true } }, { token: null });
    const link = await screen.findByRole("link", { name: "Open the admin console" });
    expect(link.getAttribute("href")).toBe("/admin/");
  });

  it("says first run is opened from the server's network when this device is not on it", async () => {
    renderApp(
      "/",
      { "GET /health": { ...health, setupRequired: true, setupFromHere: false } },
      { token: null },
    );
    expect(await screen.findByText(/must be opened from a device on the server’s own network/));
  });
});

describe("who's watching", () => {
  const pinned = () =>
    me(1, {
      profiles: [
        acct(1, "Helga", "adult", { isAdmin: true }),
        acct(2, "Jason", "kid", { hasPin: true }),
        acct(3, "Wren", "adult", { pending: true }),
      ],
    });

  it("locks the device, lists the household without invited adults, and unlocks a PIN profile", async () => {
    let pin = "";
    renderApp(
      "/who?then=%2Fmovies",
      shell({
        "GET /me": pinned(),
        "POST /profiles/{profileId}/unlock": () => json({}, 200),
        [`POST /profiles/${uid(2)}/unlock`]: (b: unknown) =>
          (pin = (b as { pin: string }).pin) === "1234"
            ? json({}, 200)
            : json({ code: "forbidden", message: "x" }, 403),
      }),
    );
    const u = userEvent.setup();
    await screen.findByRole("heading", { name: "Who’s watching?" });
    await until(() => calls.some((c) => c.key === "POST /me/lock"));
    expect(screen.queryByText("Wren")).toBeNull();
    expect(screen.getByRole("img", { name: "PIN required" })).toBeTruthy();
    await u.click(screen.getByText("Jason"));
    const field = await screen.findByLabelText("Jason’s PIN");
    await u.type(field, "9999");
    expect((await screen.findByRole("alert")).textContent).toBe("Wrong PIN.");
    expect(screen.getByRole("img", { name: "PIN, 0 of 4 digits entered" })).toBeTruthy();
    await u.type(field, "1234");
    await until(() => location.pathname === "/movies");
    expect(pin).toBe("1234");
  });

  it("stops this tab's music", async () => {
    musicFor(createApi({ baseUrl: "http://x/api/v2" }), uid(1));
    renderApp("/who", shell());
    await screen.findByRole("heading", { name: "Who’s watching?" });
    expect(music()).toBeUndefined();
  });

  it("locks once per visit: the pick's reload does not lock the device again", async () => {
    renderApp("/who?then=%2Fstations", shell({ [`POST /profiles/${uid(1)}/unlock`]: {} }));
    const u = userEvent.setup();
    await u.click(await screen.findByText("Helga"));
    await until(() => location.pathname === "/stations");
    await new Promise((r) => setTimeout(r, 50));
    const keys = calls.map((c) => c.key);
    expect(keys.filter((k) => k === "POST /me/lock")).toHaveLength(1);
    expect(keys.lastIndexOf("POST /me/lock")).toBeLessThan(
      keys.indexOf(`POST /profiles/${uid(1)}/unlock`),
    );
  });

  it("follows live events again once a pick unlocks the device", async () => {
    let locked = false;
    renderApp(
      "/who?then=%2Fstations",
      shell({
        "POST /me/lock": () => ((locked = true), json({}, 200)),
        [`POST /profiles/${uid(1)}/unlock`]: () => ((locked = false), json({}, 200)),
        "GET /events": () =>
          locked ? json({ code: "device_locked", message: "x" }, 403) : new Promise(() => {}),
      }),
    );
    const u = userEvent.setup();
    await until(() => calls.some((c) => c.key === "GET /events"));
    await u.click(await screen.findByText("Helga"));
    await until(() => location.pathname === "/stations");
    const unlocked = calls.findIndex((c) => c.key === `POST /profiles/${uid(1)}/unlock`);
    await until(() => calls.slice(unlocked).some((c) => c.key === "GET /events"));
  });

  it("returns only to a path of this app", async () => {
    renderApp("/who?then=%2F%2Fevil.example", shell({ [`POST /profiles/${uid(1)}/unlock`]: {} }));
    const u = userEvent.setup();
    await u.click(await screen.findByText("Helga"));
    await until(() => calls.some((c) => c.key === `POST /profiles/${uid(1)}/unlock`));
    await until(() => location.pathname === "/");
  });
});

describe("the page load", () => {
  it("stays as the remembered profile, which has no PIN", async () => {
    renderApp("/movies", shell());
    await screen.findByRole("navigation", { name: "Library" });
    expect(location.pathname).toBe("/movies");
  });

  it("asks the remembered profile’s PIN when Skip PIN is off", async () => {
    localStorage.setItem(
      `rabbit-ears.remember.${uid(1)}`,
      JSON.stringify({ profile: true, skipPin: false }),
    );
    renderApp(
      "/movies",
      shell({ "GET /me": me(1, { profiles: [acct(1, "Helga", "adult", { hasPin: true })] }) }),
    );
    await screen.findByLabelText("Helga’s PIN");
    expect(location.pathname).toBe("/who");
    expect(new URLSearchParams(location.search).get("then")).toBe("/movies");
  });

  it("starts at Who’s watching when Remember profile is off", async () => {
    localStorage.setItem(`rabbit-ears.remember.${uid(1)}`, JSON.stringify({ profile: false }));
    renderApp("/movies", shell());
    await screen.findByRole("heading", { name: "Who’s watching?" });
  });

  it("sends a locked device to Who’s watching whatever the path", async () => {
    renderApp("/stations", shell({ "GET /me": me(1, { locked: true }) }));
    await screen.findByRole("heading", { name: "Who’s watching?" });
    expect(new URLSearchParams(location.search).get("then")).toBe("/stations");
  });

  it("leaves Who’s watching for a pick made in another tab", async () => {
    renderApp("/who?then=%2Fstations", shell());
    await screen.findByRole("heading", { name: "Who’s watching?" });
    await act(async () => profileTabs.onmessage?.(new MessageEvent("message")));
    await until(() => location.pathname === "/stations");
  });
});

describe("the shell", () => {
  it("shows only the sections the server has libraries for, and the page's place in them", async () => {
    renderApp("/movie/abc", shell());
    const nav = await screen.findByRole("navigation", { name: "Library" });
    await waitFor(() =>
      expect([...nav.querySelectorAll("a")].map((a) => a.textContent)).toEqual([
        "Home",
        "Movies",
        "Stations",
      ]),
    );
    expect(nav.querySelector("[aria-current=page]")?.textContent).toBe("Movies");
  });

  it("sends a section the server has no library for to Home", async () => {
    renderApp("/music", shell());
    await until(() => location.pathname === "/" && calls.some((c) => c.key === "GET /libraries"));
  });

  it("moves an old address to where it now is", async () => {
    renderApp("/household/add-kid", shell());
    await until(() => location.pathname === "/preferences/household/add-kid");
  });

  it("keeps kids out of a form only an adult may open", async () => {
    renderApp("/station-new", shell({ "GET /me": me(2) }));
    await until(() => location.pathname === "/");
  });

  it("offers Admin to an admin acting as themselves, which leaves for the admin app", async () => {
    renderApp("/", shell({ "GET /items": page([]) }));
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: /Helga/ }));
    expect(screen.getByRole("menuitem", { name: "Admin" }).getAttribute("href")).toBe("/admin/");
  });

  it("signs out from the profile menu", async () => {
    renderApp("/", shell({ "POST /auth/sign-out": () => new Response(null, { status: 204 }) }));
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: /Helga/ }));
    await u.click(screen.getByRole("menuitem", { name: "Sign out" }));
    await screen.findByRole("heading", { name: "Sign in to Den" });
    expect(token()).toBeNull();
  });

  it("searches as the viewer types, each search replacing the last", async () => {
    renderApp("/", shell({ "GET /search": { movies: [], shows: [], episodes: [] } }));
    const u = userEvent.setup();
    await u.type(await screen.findByRole("searchbox", { name: "Search" }), "dune");
    await until(() => location.pathname === "/search" && location.search === "?q=dune", 2000);
  });
});
