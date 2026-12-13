// The Friends page against a mocked API: what it shows, what each action sends,
// and that nothing it shows tells the sender who holds an email.
import { beforeEach, describe, expect, it } from "vitest";
import { setToken } from "../shared/api";
import { boot } from "../app";
import { type Handler, at, calls, json, mockFetch, none, root, until } from "../shared/testSupport";
import { uid } from "../api/uid";
import { friendsFor } from "./pages/friends";

const ts = "2026-01-01T00:00:00Z";
const acct = (id: number, name: string, kind = "adult") => ({
  id: uid(id),
  kind,
  name,
  isAdmin: false,
  hasPin: false,
  pinLocked: false,
  pending: false,
  filterMode: "ratings",
  createdAt: ts,
  modifiedAt: ts,
});
const me = (active = 1) => ({
  device: { id: uid(1) },
  account: acct(1, "Helga"),
  activeProfileId: uid(active),
  household: { id: uid(1), name: "Helga", adultId: uid(1), createdAt: ts },
  profiles: [acct(1, "Helga"), acct(2, "Jason", "kid")],
});
const incoming = {
  id: uid(80),
  fromProfileId: uid(30),
  fromName: "Nora",
  fromColor: "#2E6B5B",
  createdAt: ts,
  expiresAt: "2026-01-31T00:00:00Z",
};
const sent = (id: number, email: string) => ({
  id: uid(id),
  email,
  createdAt: ts,
  expiresAt: "2026-01-31T00:00:00Z",
});
const text = (els: Iterable<Element>) => [...els].map((e) => e.textContent);
const button = (r: ParentNode, label: string) =>
  [...r.querySelectorAll<HTMLElement>("button, a")].find((b) => b.textContent === label);
const routes = (extra: Record<string, Handler | unknown> = {}) => ({
  "GET /health": { status: "ok", version: "1.0.0", setupRequired: false },
  "GET /me": me(),
  "GET /friend-requests": {
    incoming: [incoming],
    outgoing: [sent(90, "bea@example.com"), sent(91, "nobody@example.com")],
  },
  "GET /friends": {
    items: [
      {
        ...acct(31, "Marcus"),
        email: "marcus@example.com",
        friendsSince: new Date(Date.now() - 38.5 * 86_400_000).toISOString(),
      },
    ],
  },
  [`POST /friend-requests/${uid(80)}/accept`]: none,
  [`DELETE /friend-requests/${uid(80)}`]: none,
  [`DELETE /friend-requests/${uid(90)}`]: none,
  [`DELETE /friends/${uid(31)}`]: none,
  ...extra,
});
const reads = () => calls.filter((c) => c.key === "GET /friend-requests").length;

beforeEach(async () => {
  window.onhashchange = null;
  calls.length = 0;
  document.body.replaceChildren();
  localStorage.clear();
  setToken("tok");
  history.replaceState(null, "", "/");
  location.hash = "";
  await new Promise((r) => setTimeout(r, 0));
});

describe("friendsFor", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");
  const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
  it("counts whole days, then whole years of 365 days", () => {
    expect(friendsFor(ago(0), now)).toBe("Friends today");
    expect(friendsFor(ago(0.99), now)).toBe("Friends today");
    expect(friendsFor(ago(1), now)).toBe("Friends 1d");
    expect(friendsFor(ago(364), now)).toBe("Friends 364d");
    expect(friendsFor(ago(365), now)).toBe("Friends 1y");
    expect(friendsFor(ago(800), now)).toBe("Friends 2y");
  });
});

describe("friends", () => {
  it("is a section of an adult's Preferences, and a kid has neither the section nor the page", async () => {
    await at("#/preferences");
    const adult = root();
    await boot(adult, { fetch: mockFetch(routes()) });
    await until(() => adult.querySelector("nav[aria-label='Preferences sections']"));
    const nav = adult.querySelector("nav[aria-label='Preferences sections']")!;
    expect(nav.querySelector("a[href='#/preferences/friends']")!.textContent).toMatch(/^Friends/);
    const menu = adult.querySelector("[role=menu][aria-label=Profile]")!;
    expect(text(menu.querySelectorAll("[role=menuitem]"))).not.toContain("Friends");

    document.body.replaceChildren();
    window.onhashchange = null;
    calls.length = 0;
    await at("#/preferences/friends");
    const kid = root();
    await boot(kid, {
      fetch: mockFetch(routes({ "GET /me": me(2), "GET /items": { items: [] } })),
    });
    await until(() => kid.querySelector(".prefs"));
    expect(location.hash).toBe("#/preferences/playback");
    expect(kid.querySelector("a[href='#/preferences/friends']")).toBeNull();
    expect(text(kid.querySelectorAll("[role=menuitem]"))).not.toContain("Friends");
    expect(calls.map((c) => c.key).filter((k) => k.includes("/friend"))).toEqual([]);
  });

  it("shows requests by name, friends, and sent requests collapsed and all alike", async () => {
    await at("#/preferences/friends");
    const r = root();
    await boot(r, { fetch: mockFetch(routes()) });
    await until(
      () => r.querySelector(".pane h2")?.textContent === "Friends" && r.querySelector("li"),
    );
    expect(text(r.querySelectorAll(".pane h3"))).toEqual(["Requests", "Friends"]);
    const req = r.querySelector("section[aria-label=Requests] li")!;
    expect(req.querySelector("b")!.textContent).toBe("Nora");
    expect(req.querySelector(".sub")!.textContent).toBe("Wants to be friends");
    expect(req.textContent).not.toContain("@");
    expect(text(r.querySelectorAll("section[aria-label=Friends] li b"))).toEqual(["Marcus"]);
    // Name and age on the first line, the age just before the menu; the email under them.
    const friend = r.querySelector("section[aria-label=Friends] li")!;
    const [line, email] = friend.querySelector(".friend")!.children;
    expect(text(line.children)).toEqual(["Marcus", "Friends 38d"]);
    expect(email.textContent).toBe("marcus@example.com");
    expect(friend.querySelector(".friend + .dropwrap > button")!.textContent).toBe("…");
    const details = r.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")!.textContent).toBe("Sent (2)");
    const [a, b] = details.querySelectorAll("li");
    // Nothing but the address tells two sent requests apart.
    expect(a.innerHTML.replace("bea@example.com", "x")).toBe(
      b.innerHTML.replace("nobody@example.com", "x"),
    );
    expect(a.querySelector(".sub")!.textContent).toMatch(/^Sent .+ · Expires .+$/);
  });

  it("pictures a request's sender with the Gravatar the server sends", async () => {
    await at("#/preferences/friends");
    const r = root();
    const nora = { ...incoming, fromAvatarUrl: `/api/v2/profiles/${uid(30)}/avatar` };
    await boot(r, {
      fetch: mockFetch(routes({ "GET /friend-requests": { incoming: [nora], outgoing: [] } })),
    });
    await until(() => r.querySelector("section[aria-label=Requests] .avatar"));
    const av = r.querySelector("section[aria-label=Requests] .avatar")!;
    expect(av.getAttribute("data-art")).toBe(nora.fromAvatarUrl);
  });

  it("leaves out Requests and Sent when there are none, and says how to add a friend", async () => {
    await at("#/preferences/friends");
    const r = root();
    await boot(r, {
      fetch: mockFetch(
        routes({
          "GET /friend-requests": { incoming: [], outgoing: [] },
          "GET /friends": { items: [] },
        }),
      ),
    });
    await until(() => r.querySelector(".pane h3"));
    expect(text(r.querySelectorAll(".pane h3"))).toEqual(["Friends"]);
    expect(r.querySelector("details")).toBeNull();
    expect(r.querySelector("section[aria-label=Friends] .sub")!.textContent).toBe(
      "No friends yet. Add someone by their email to share playlists and watch together.",
    );
  });

  it("accepts a request and reads the lists again", async () => {
    await at("#/preferences/friends");
    const r = root();
    await boot(r, { fetch: mockFetch(routes()) });
    await until(() => button(r, "Accept"));
    const before = reads();
    button(r, "Accept")!.click();
    await until(() => reads() > before);
    expect(calls.some((c) => c.key === `POST /friend-requests/${uid(80)}/accept`)).toBe(true);
  });

  it("says a sender can no longer be added on 409 and drops the row", async () => {
    await at("#/preferences/friends");
    const r = root();
    await boot(r, {
      fetch: mockFetch(
        routes({
          [`POST /friend-requests/${uid(80)}/accept`]: () =>
            json({ code: "conflict", message: "gone" }, 409),
        }),
      ),
    });
    await until(() => button(r, "Accept"));
    button(r, "Accept")!.click();
    await until(() => document.querySelector(".toast"));
    expect(document.querySelector(".toast")!.textContent).toBe(
      "This person can no longer be added.",
    );
    expect(r.querySelector("section[aria-label=Requests]")).toBeNull();
  });

  it("declines at once, without asking", async () => {
    await at("#/preferences/friends");
    const r = root();
    await boot(r, { fetch: mockFetch(routes()) });
    await until(() => button(r, "Decline"));
    button(r, "Decline")!.click();
    expect(r.querySelector("section[aria-label=Requests] li")).toBeNull();
    expect(document.querySelector(".scrim")).toBeNull();
    await until(() => calls.some((c) => c.key === `DELETE /friend-requests/${uid(80)}`));
  });

  it("withdraws a sent request without asking", async () => {
    await at("#/preferences/friends");
    const r = root();
    await boot(r, { fetch: mockFetch(routes()) });
    await until(() => button(r, "Withdraw"));
    button(r, "Withdraw")!.click();
    await until(() => calls.some((c) => c.key === `DELETE /friend-requests/${uid(90)}`));
  });

  it("removes a friend after the confirmation", async () => {
    await at("#/preferences/friends");
    const r = root();
    await boot(r, { fetch: mockFetch(routes()) });
    await until(() => r.querySelector("[aria-label='More for Marcus']"));
    r.querySelector<HTMLElement>("[aria-label='More for Marcus']")!.click();
    button(r, "Remove Friend")!.click();
    const d = document.querySelector<HTMLElement>("[role=dialog]")!;
    expect(d.querySelector("h1")!.textContent).toBe("Remove Marcus?");
    expect(d.querySelector("p")!.textContent).toBe(
      "They won't be told. Playlists you've shared stay shared until you stop sharing them.",
    );
    expect(text(d.querySelectorAll("button"))).toEqual(["Cancel", "Remove"]);
    d.querySelector("form")!.requestSubmit();
    await until(() => calls.some((c) => c.key === `DELETE /friends/${uid(31)}`));
    await until(() => !document.querySelector(".scrim"));
  });

  it("sends a request with the one answer for every 202, and maps 400 and 429", async () => {
    let status = 202;
    await at("#/preferences/friends");
    const r = root();
    await boot(r, {
      fetch: mockFetch(
        routes({
          "POST /friend-requests": () =>
            status === 202
              ? json(sent(92, "x@example.com"), 202)
              : json({ code: "x", message: "server words" }, status),
        }),
      ),
    });
    await until(() => button(r, "Add Friend"));
    const open = () => {
      button(r, "Add Friend")!.click();
      const d = document.querySelector<HTMLElement>("[role=dialog]")!;
      const email = d.querySelector<HTMLInputElement>("input[type=email]")!;
      const send = button(d, "Send Request") as HTMLButtonElement;
      return { d, email, send };
    };
    const type = (e: HTMLInputElement, v: string) => {
      e.value = v;
      e.dispatchEvent(new Event("input"));
    };
    const { d, email, send } = open();
    expect(d.querySelector("h1")!.textContent).toBe("Add Friend");
    expect(email.placeholder).toBe("name@example.com");
    expect(d.textContent).toContain(
      "Friends can share playlists and watch together with you. They don't join your household.",
    );
    expect(send.disabled).toBe(true);
    type(email, "not an email");
    expect(send.disabled).toBe(true);
    type(email, " bea@example.com ");
    expect(send.disabled).toBe(false);

    status = 400;
    d.querySelector("form")!.requestSubmit();
    await until(() => d.querySelector(".err:not([hidden])"));
    expect(d.querySelector(".err")!.textContent).toBe("Enter a valid email address.");
    status = 429;
    d.querySelector("form")!.requestSubmit();
    await until(() => d.querySelector(".err")!.textContent!.startsWith("You've"));
    expect(d.querySelector(".err")!.textContent).toBe(
      "You've sent a lot of requests today. Try again later.",
    );
    status = 202;
    d.querySelector("form")!.requestSubmit();
    await until(() => document.querySelector(".toast"));
    expect(document.querySelector(".toast")!.textContent).toBe(
      "If they're on this server, they'll get your friend request.",
    );
    expect(document.querySelector("[role=dialog]")).toBeNull();
    const posted = calls.filter((c) => c.key === "POST /friend-requests").map((c) => c.body);
    expect(posted.at(-1)).toEqual({ email: "bea@example.com" });
  });

  it("reads the lists again when the window regains focus", async () => {
    await at("#/preferences/friends");
    const r = root();
    await boot(r, { fetch: mockFetch(routes()) });
    await until(() => r.querySelector("li"));
    const before = reads();
    window.dispatchEvent(new Event("focus"));
    await until(() => reads() > before);
    calls.length = 0;
    await at("#/");
    window.dispatchEvent(new Event("focus"));
    await new Promise((r) => setTimeout(r, 20));
    expect(reads()).toBe(0);
  });
});
