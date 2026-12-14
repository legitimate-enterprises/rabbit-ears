// Preferences' Friends against a mocked API: what it shows, what each action sends, and that
// nothing a sent request shows tells the sender who holds an email.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { acct, calls, json, none, page, renderApp, shell } from "../test-support";
import { friendsFor } from "./friends";

const ts = "2026-01-01T00:00:00Z";
const later = "2026-01-31T00:00:00Z";
const incoming = {
  id: uid(80),
  fromProfileId: uid(30),
  fromName: "Nora",
  fromColor: "#2E6B5B",
  createdAt: ts,
  expiresAt: later,
};
const sent = (id: number, email: string) => ({
  id: uid(id),
  email,
  createdAt: ts,
  expiresAt: later,
});
const marcus = {
  ...acct(31, "Marcus"),
  email: "marcus@example.com",
  friendsSince: new Date(Date.now() - 38.5 * 86_400_000).toISOString(),
};

const open = (extra = {}) =>
  renderApp(
    "/preferences/friends",
    shell({
      "GET /friend-requests": {
        incoming: [incoming],
        outgoing: [sent(90, "bea@example.com"), sent(91, "nobody@example.com")],
      },
      "GET /friends": page([marcus]),
      [`POST /friend-requests/${uid(80)}/accept`]: none,
      [`DELETE /friend-requests/${uid(80)}`]: none,
      [`DELETE /friend-requests/${uid(90)}`]: none,
      [`DELETE /friends/${uid(31)}`]: none,
      ...extra,
    }),
  );
const reads = () => calls.filter((c) => c.key === "GET /friend-requests").length;

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("friendsFor", () => {
  it("counts whole days, then whole years of 365 days", () => {
    const now = Date.parse("2026-06-01T12:00:00Z");
    const at = (days: number) => new Date(now - days * 86_400_000 - 1000).toISOString();
    expect(friendsFor(new Date(now - 3600_000).toISOString(), now)).toBe("Friends today");
    expect(friendsFor(at(1), now)).toBe("Friends 1d");
    expect(friendsFor(at(364), now)).toBe("Friends 364d");
    expect(friendsFor(at(365), now)).toBe("Friends 1y");
    expect(friendsFor(at(800), now)).toBe("Friends 2y");
    expect(friendsFor(new Date(now + 86_400_000).toISOString(), now)).toBe("Friends today");
  });
});

describe("friends", () => {
  it("shows requests by name, friends, and sent requests collapsed", async () => {
    open();
    const reqs = await screen.findByRole("region", { name: "Requests" });
    expect(within(reqs).getByText("Nora")).toBeTruthy();
    expect(within(reqs).getByText("Wants to be friends")).toBeTruthy();
    const friends = screen.getByRole("region", { name: "Friends" });
    expect(within(friends).getByText("Marcus")).toBeTruthy();
    expect(within(friends).getByText("Friends 38d")).toBeTruthy();
    expect(within(friends).getByText("marcus@example.com")).toBeTruthy();
    const sentBox = document.querySelector("details")!;
    expect(sentBox.open).toBe(false);
    expect(within(sentBox).getByText("Sent (2)")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Friends" })).toBeTruthy();
  });

  it("shows a sent request as only what its sender wrote and when, the same for every email", async () => {
    open();
    await screen.findByRole("region", { name: "Requests" });
    const rows = [...document.querySelectorAll("details li")];
    expect(rows).toHaveLength(2);
    const alike = rows.map((li) =>
      li.innerHTML.replace(/bea@example\.com|nobody@example\.com/, "x"),
    );
    expect(alike[0]).toBe(alike[1]);
    for (const li of rows) {
      expect(li.textContent).toMatch(/@example\.comSent .* · Expires /);
      expect(li.querySelector(".avatar")).toBeNull();
    }
  });

  it("pictures a request's sender with the Gravatar the server sends", async () => {
    open({
      "GET /friend-requests": {
        incoming: [{ ...incoming, fromAvatarUrl: "/api/v2/avatars/x" }],
        outgoing: [],
      },
    });
    const reqs = await screen.findByRole("region", { name: "Requests" });
    expect(reqs.querySelector(".avatar")!.getAttribute("data-art")).toBe("/api/v2/avatars/x");
  });

  it("leaves out Requests and Sent when there are none, and says how to add a friend", async () => {
    open({ "GET /friend-requests": { incoming: [], outgoing: [] }, "GET /friends": page([]) });
    expect(await screen.findByText(/No friends yet\. Add someone by their email/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Requests" })).toBeNull();
    expect(document.querySelector("details")).toBeNull();
  });

  it("accepts a request and reads the lists again", async () => {
    open();
    const reqs = await screen.findByRole("region", { name: "Requests" });
    const before = reads();
    await userEvent.click(within(reqs).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    expect(calls.map((c) => c.key)).toContain(`POST /friend-requests/${uid(80)}/accept`);
  });

  it("says a sender can no longer be added on 409, and reads the lists again", async () => {
    let answered = false;
    open({
      [`POST /friend-requests/${uid(80)}/accept`]: () => (
        (answered = true),
        json({ code: "conflict", message: "Conflict." }, 409)
      ),
    });
    const reqs = await screen.findByRole("region", { name: "Requests" });
    const before = reads();
    await userEvent.click(within(reqs).getByRole("button", { name: "Accept" }));
    expect(
      (await screen.findByText("This person can no longer be added.")).getAttribute("role"),
    ).toBe("status");
    expect(answered).toBe(true);
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it("shows the server's words for any other failure", async () => {
    open({
      [`POST /friend-requests/${uid(80)}/accept`]: () =>
        json({ code: "boom", message: "Server words." }, 500),
    });
    const reqs = await screen.findByRole("region", { name: "Requests" });
    await userEvent.click(within(reqs).getByRole("button", { name: "Accept" }));
    expect(await screen.findByText("Server words.")).toBeTruthy();
  });

  it("declines at once, without asking, and takes a 404 as done", async () => {
    open({
      [`DELETE /friend-requests/${uid(80)}`]: () =>
        json({ code: "not_found", message: "Gone." }, 404),
    });
    const reqs = await screen.findByRole("region", { name: "Requests" });
    await userEvent.click(within(reqs).getByRole("button", { name: "Decline" }));
    await waitFor(() =>
      expect(calls.map((c) => c.key)).toContain(`DELETE /friend-requests/${uid(80)}`),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Gone.")).toBeNull();
  });

  it("withdraws a sent request without asking, and keeps Sent open across the redraw", async () => {
    open();
    await screen.findByRole("region", { name: "Requests" });
    await userEvent.click(screen.getByText("Sent (2)"));
    const box = document.querySelector("details")!;
    await waitFor(() => expect(box.open).toBe(true));
    await userEvent.click(within(box).getAllByRole("button", { name: "Withdraw" })[0]);
    await waitFor(() =>
      expect(calls.map((c) => c.key)).toContain(`DELETE /friend-requests/${uid(90)}`),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("details")!.open).toBe(true);
  });

  it("removes a friend after the confirmation", async () => {
    open();
    const friends = await screen.findByRole("region", { name: "Friends" });
    await userEvent.click(within(friends).getByRole("button", { name: "More for Marcus" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Remove Friend" }));
    const d = await screen.findByRole("dialog", { name: "Remove Marcus?" });
    expect(d.textContent).toContain(
      "They won't be told. Playlists you've shared stay shared until you stop sharing them.",
    );
    expect(calls.map((c) => c.key)).not.toContain(`DELETE /friends/${uid(31)}`);
    await userEvent.click(within(d).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(calls.map((c) => c.key)).toContain(`DELETE /friends/${uid(31)}`));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("sends a request with the one answer for every 202, and maps 400 and 429", async () => {
    let status = 202;
    open({
      "POST /friend-requests": () =>
        status === 202
          ? json(sent(92, "x@example.com"), 202)
          : json({ code: "x", message: "server words" }, status),
    });
    await userEvent.click(await screen.findByRole("button", { name: "Add Friend" }));
    const d = await screen.findByRole("dialog", { name: "Add Friend" });
    const email = within(d).getByLabelText("Email") as HTMLInputElement;
    const send = within(d).getByRole("button", { name: "Send Request" }) as HTMLButtonElement;
    expect(email.placeholder).toBe("name@example.com");
    expect(d.textContent).toContain(
      "Friends can share playlists and use Watch Together with you. They don't join your household.",
    );
    expect(send.disabled).toBe(true);
    await userEvent.type(email, "not an email");
    expect(send.disabled).toBe(true);
    await userEvent.clear(email);
    await userEvent.type(email, " bea@example.com ");
    expect(send.disabled).toBe(false);

    status = 400;
    await userEvent.click(send);
    expect((await within(d).findByRole("alert")).textContent).toBe("Enter a valid email address.");
    status = 429;
    await userEvent.click(send);
    await waitFor(() =>
      expect(within(d).getByRole("alert").textContent).toBe(
        "You've sent a lot of requests today. Try again later.",
      ),
    );
    status = 202;
    await userEvent.click(send);
    expect(
      await screen.findByText("If they're on this server, they'll get your friend request."),
    ).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const posted = calls.filter((c) => c.key === "POST /friend-requests").map((c) => c.body);
    expect(posted.at(-1)).toEqual({ email: "bea@example.com" });
  });

  it("reads the lists again when the window regains focus, unless a dialog is open", async () => {
    open();
    await screen.findByRole("region", { name: "Requests" });
    const before = reads();
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));

    await userEvent.click(screen.getByRole("button", { name: "Add Friend" }));
    await screen.findByRole("dialog", { name: "Add Friend" });
    const open1 = reads();
    act(() => void window.dispatchEvent(new Event("focus")));
    await new Promise((r) => setTimeout(r, 30));
    expect(reads()).toBe(open1);
  });

  it("gives a kid no Friends at all", async () => {
    renderApp(
      "/preferences/friends",
      shell({ "GET /me": () => ({ ...shellMe(), activeProfileId: uid(2) }) }),
    );
    await screen.findByRole("heading", { level: 2, name: "Playback" });
    expect(screen.queryByRole("link", { name: "Friends" })).toBeNull();
    expect(calls.map((c) => c.key)).not.toContain("GET /friends");
    expect(calls.map((c) => c.key)).not.toContain("GET /friend-requests");
  });
});

function shellMe() {
  return {
    device: { id: uid(1) },
    account: acct(1, "Helga"),
    household: { id: uid(1), name: "Helga", adultId: uid(1), createdAt: ts },
    profiles: [acct(1, "Helga"), acct(2, "Jason", "kid")],
    locked: false,
  };
}
