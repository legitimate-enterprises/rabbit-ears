// Preferences' Household against a mocked API: who may do what to whom, the offers to share a
// profile, and that what each person is shown is only what the server sent them.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { acct, calls, json, me, none, page, renderApp, shell, ts } from "../test-support";

const kid = (id: number, name: string, extra = {}) =>
  acct(id, name, "kid", {
    movieCeiling: "PG",
    tvCeiling: "TV-Y7",
    birthday: "2018-04-02",
    ...extra,
  });
const later = "2026-02-01T00:00:00Z";

/** Helga (1) owns the household; Nora (3) is another adult; Jason (2) and Pip (4) are kids. */
const members = (extra: Record<number, object> = {}) => [
  acct(1, "Helga", "adult", { isAdmin: true, ...extra[1] }),
  acct(3, "Nora", "adult", extra[3]),
  kid(2, "Jason", extra[2]),
  kid(4, "Pip", extra[4]),
];

const open = (
  path = "/preferences/household",
  { active = 1, profiles = members(), account = {}, ...routes }: Record<string, unknown> = {},
) => {
  const list = profiles as ReturnType<typeof members>;
  const base = me(active as number);
  const self = list.find((p) => p.id === uid(active as number))!;
  return renderApp(
    path,
    shell({
      "GET /me": () => ({
        ...base,
        account: { ...base.account, ...(account as object) },
        profiles: list.map((p) => (p.id === self.id ? { ...p, ...(account as object) } : p)),
      }),
      "GET /profiles": () => page(list),
      "GET /household/offers": { incoming: [], outgoing: [] },
      "GET /friend-requests": { incoming: [], outgoing: [] },
      ...routes,
    }),
  );
};

const row = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(".members li")].find(
    (li) => li.querySelector("b")?.textContent === name,
  )!;
const labels = (list: string) =>
  within(screen.getByRole("list", { name: list }))
    .getAllByRole("listitem")
    .map((li) => li.textContent);

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("household", () => {
  it("lists the household's adults and kids with what each is", async () => {
    open("/preferences/household", {
      profiles: members({ 3: { pending: true, inviteExpiresAt: later }, 2: { hasPin: true } }),
    });
    await screen.findByRole("heading", { level: 2, name: "Household" });
    expect(labels("Adults")).toEqual([
      "HHelgaOwner",
      expect.stringMatching(/^NNoraInvited · Code expires /),
    ]);
    expect(labels("Kids")).toEqual(["JJasonPG / TV-Y7 · PINEdit", "PPipPG / TV-Y7Edit"]);
  });

  it("says a kid on an allow list sees only titles chosen", async () => {
    open("/preferences/household", { profiles: members({ 4: { filterMode: "allow_list" } }) });
    await screen.findByRole("heading", { level: 2, name: "Household" });
    expect(row("Pip").textContent).toContain("Only titles you choose");
  });

  it("gives the owner Remove and Resend on others and nothing on themselves, then resends a code", async () => {
    open("/preferences/household", {
      profiles: members({ 3: { pending: true, inviteExpiresAt: later } }),
      [`POST /profiles/${uid(3)}/join-code`]: {
        joinCode: { code: "ABCD-1234", link: "/join/ABCD-1234", expiresAt: later },
      },
    });
    await screen.findByRole("heading", { level: 2, name: "Household" });
    expect(within(row("Helga")).queryAllByRole("button")).toEqual([]);
    expect(
      within(row("Nora"))
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Resend code", "Remove"]);
    await userEvent.click(within(row("Nora")).getByRole("button", { name: "Resend code" }));
    expect(await screen.findByRole("heading", { level: 3, name: "Invite Nora" })).toBeTruthy();
    expect(screen.getByText("ABCD-1234")).toBeTruthy();
    expect((screen.getByLabelText("Join link") as HTMLInputElement).value).toMatch(
      /\/join\/ABCD-1234$/,
    );
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByRole("list", { name: "Adults" })).toBeTruthy();
  });

  it("removes an adult after the confirmation, saying their devices sign out", async () => {
    open("/preferences/household", { [`DELETE /profiles/${uid(3)}`]: none });
    await screen.findByRole("heading", { level: 2, name: "Household" });
    await userEvent.click(within(row("Nora")).getByRole("button", { name: "Remove" }));
    const d = await screen.findByRole("dialog", { name: "Remove Nora?" });
    expect(d.textContent).toContain(
      "Their account and watch history are deleted, and their devices are signed out.",
    );
    await userEvent.click(within(d).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(calls.map((c) => c.key)).toContain(`DELETE /profiles/${uid(3)}`));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("lets another adult edit kids only, and add a kid but not an adult", async () => {
    open("/preferences/household", { active: 3 });
    await screen.findByRole("heading", { level: 2, name: "Household" });
    expect(within(row("Nora")).queryAllByRole("button")).toEqual([]);
    expect(within(row("Helga")).queryAllByRole("button")).toEqual([]);
    expect(within(row("Jason")).getByRole("link", { name: "Edit" }).getAttribute("href")).toBe(
      `/preferences/household/kid/${uid(2)}`,
    );
    expect(screen.queryByRole("link", { name: "Add adult" })).toBeNull();
    expect(screen.getByRole("link", { name: "Add kid" }).getAttribute("href")).toBe(
      "/preferences/household/add-kid",
    );
  });

  it("offers Add adult to the owner", async () => {
    open();
    expect((await screen.findByRole("link", { name: "Add adult" })).getAttribute("href")).toBe(
      "/preferences/household/add-adult",
    );
  });

  it("renames the household for any adult whose own it is", async () => {
    open("/preferences/household", { "PUT /household": {} });
    await screen.findByRole("heading", { level: 2, name: "Household" });
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    const d = await screen.findByRole("dialog", { name: "Rename household" });
    const name = within(d).getByLabelText("Name") as HTMLInputElement;
    expect(name.value).toBe("Helga");
    await userEvent.clear(name);
    await userEvent.type(name, " The Den ");
    await userEvent.click(within(d).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.filter((c) => c.key === "PUT /household").map((c) => c.body)).toEqual([
        { name: "The Den" },
      ]),
    );
  });

  it("marks shared and visiting profiles, and has no caption for one in this household only", async () => {
    open("/preferences/household", {
      profiles: members({ 4: { households: 2 }, 3: { present: true } }),
    });
    await screen.findByRole("heading", { level: 2, name: "Household" });
    expect(row("Pip").textContent).toContain("In 2 households");
    expect(row("Nora").textContent).toContain("Visiting from another household");
    expect(row("Jason").textContent).not.toContain("household");
    expect(
      screen.getByText(/A shared profile is the same in every household it is in/),
    ).toBeTruthy();
  });

  it("takes a shared kid only out of this household", async () => {
    open("/preferences/household", {
      profiles: members({ 3: { households: 3 } }),
      [`DELETE /profiles/${uid(3)}`]: none,
    });
    await screen.findByRole("heading", { level: 2, name: "Household" });
    await userEvent.click(
      within(row("Nora")).getByRole("button", { name: "Remove from this household…" }),
    );
    const d = await screen.findByRole("dialog", { name: "Remove Nora from this household?" });
    expect(d.textContent).toContain(
      "Nora stays in their other households. Nothing of theirs is deleted.",
    );
  });
});

describe("shared with other households", () => {
  const received = {
    id: uid(60),
    profileId: uid(41),
    profileName: "Pip",
    profileKind: "kid",
    fromProfileId: uid(40),
    fromName: "Nora",
    fromColor: "#2E6B5B",
    createdAt: ts,
    expiresAt: later,
  };
  const sentOffer = (id: number, email: string) => ({
    id: uid(id),
    email,
    profileId: uid(4),
    profileName: "Pip",
    createdAt: ts,
    expiresAt: later,
  });
  const offers = (extra = {}) => ({
    "GET /household/offers": {
      incoming: [received],
      outgoing: [sentOffer(61, "marcus@example.com"), sentOffer(62, "nobody@example.com")],
    },
    ...extra,
  });

  it("pictures a received offer with its sender, not the offered profile", async () => {
    open("/preferences/household", offers({ ...{} }));
    await screen.findByRole("list", { name: "Pending offers" });
    const li = within(screen.getByRole("list", { name: "Pending offers" })).getAllByRole(
      "listitem",
    )[0];
    expect(li.textContent).toContain("Kid · Nora offers to share Pip with your household");
    // The avatar is the sender's initial, as the sender's color.
    expect(li.querySelector(".avatar")!.textContent).toBe("N");
    expect((li.querySelector(".avatar") as HTMLElement).style.background).toBe("rgb(46, 107, 91)");
  });

  it("shows a received offer as only its sender and the profile offered", async () => {
    open("/preferences/household", offers());
    const list = await screen.findByRole("list", { name: "Pending offers" });
    const text = within(list).getAllByRole("listitem")[0].textContent!;
    expect(text).toBe("NPipKid · Nora offers to share Pip with your householdDeclineAccept");
  });

  it("shows an offer sent as only what was sent, the same whoever holds the email", async () => {
    open("/preferences/household", offers());
    const list = await screen.findByRole("list", { name: "Pending offers" });
    const [, a, b] = within(list).getAllByRole("listitem");
    const alike = (li: HTMLElement) =>
      li.innerHTML.replace(/marcus@example\.com|nobody@example\.com/, "x");
    expect(alike(a)).toBe(alike(b));
    expect(a.textContent).toMatch(/^marcus@example\.comPip · Sent .* · Expires .*Withdraw$/);
    expect(a.querySelector(".avatar")).toBeNull();
  });

  it("accepts, declines and withdraws, each by its own request", async () => {
    open(
      "/preferences/household",
      offers({
        [`POST /household/offers/${uid(60)}/accept`]: none,
        [`DELETE /household/offers/${uid(60)}`]: none,
        [`DELETE /household/offers/${uid(61)}`]: none,
      }),
    );
    const list = await screen.findByRole("list", { name: "Pending offers" });
    const [rec, snt] = within(list).getAllByRole("listitem");
    await userEvent.click(within(rec).getByRole("button", { name: "Accept" }));
    await waitFor(() =>
      expect(calls.map((c) => c.key)).toContain(`POST /household/offers/${uid(60)}/accept`),
    );
    await userEvent.click(
      within(
        await screen
          .findByRole("list", { name: "Pending offers" })
          .then((l) => within(l).getAllByRole("listitem")[0]),
      ).getByRole("button", { name: "Decline" }),
    );
    await waitFor(() =>
      expect(calls.map((c) => c.key)).toContain(`DELETE /household/offers/${uid(60)}`),
    );
    await userEvent.click(within(snt).getByRole("button", { name: "Withdraw" }));
    await waitFor(() =>
      expect(calls.map((c) => c.key)).toContain(`DELETE /household/offers/${uid(61)}`),
    );
  });

  it("says a profile can no longer be added on 409", async () => {
    open(
      "/preferences/household",
      offers({
        [`POST /household/offers/${uid(60)}/accept`]: () =>
          json({ code: "conflict", message: "Conflict." }, 409),
      }),
    );
    const list = await screen.findByRole("list", { name: "Pending offers" });
    await userEvent.click(within(list).getByRole("button", { name: "Accept" }));
    expect(await screen.findByText("Pip can no longer be added.")).toBeTruthy();
  });

  it("shows no Pending offers section without offers", async () => {
    open();
    await screen.findByRole("heading", { level: 2, name: "Household" });
    expect(screen.queryByText("Pending offers")).toBeNull();
  });

  it("shares only profiles that have joined, from one button", async () => {
    open("/preferences/household", {
      profiles: members({ 3: { pending: true }, 2: { revokedAt: ts }, 4: { present: true } }),
    });
    await screen.findByRole("heading", { level: 2, name: "Household" });
    await userEvent.click(screen.getByRole("button", { name: "Share a Profile…" }));
    const d = await screen.findByRole("dialog", { name: "Share a Profile" });
    expect(
      within(d)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Helga"]);
  });

  it("has no Share button when no profile can be shared", async () => {
    open("/preferences/household", {
      profiles: [acct(1, "Helga", "adult", { present: true })],
      account: { present: false },
    });
    await screen.findByRole("heading", { level: 2, name: "Household" });
    expect(screen.queryByRole("button", { name: "Share a Profile…" })).toBeNull();
  });

  it("offers the chosen profile by email, saying nothing of who holds it", async () => {
    let status = 201;
    open("/preferences/household", {
      "POST /household/offers": () =>
        status === 201
          ? sentOffer(63, "marcus@example.com")
          : json({ code: "x", message: "w" }, status),
    });
    await screen.findByRole("heading", { level: 2, name: "Household" });
    await userEvent.click(screen.getByRole("button", { name: "Share a Profile…" }));
    const d = await screen.findByRole("dialog", { name: "Share a Profile" });
    await userEvent.selectOptions(within(d).getByLabelText("Profile"), uid(4));
    expect(d.textContent).toContain("Offer Pip to an adult in another household by their email.");
    const send = within(d).getByRole("button", { name: "Send Offer" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await userEvent.type(
      within(d).getByLabelText("Email of an adult in the other household"),
      "marcus@example.com",
    );
    expect(send.disabled).toBe(false);
    status = 400;
    await userEvent.click(send);
    expect((await within(d).findByRole("alert")).textContent).toBe("Enter a valid email address.");
    status = 429;
    await userEvent.click(send);
    await waitFor(() =>
      expect(within(d).getByRole("alert").textContent).toBe(
        "You've sent a lot of offers today. Try again later.",
      ),
    );
    status = 201;
    await userEvent.click(send);
    expect(
      await screen.findByText("If they're on this server, they'll get your offer."),
    ).toBeTruthy();
    expect(calls.filter((c) => c.key === "POST /household/offers").at(-1)!.body).toEqual({
      profileId: uid(4),
      email: "marcus@example.com",
    });
  });
});

describe("a visiting adult", () => {
  const visit = (path = "/preferences/household") =>
    open(path, {
      profiles: members({ 3: { present: true }, 1: { present: false } }),
      active: 3,
      account: { present: true },
    });

  it("is given nothing to manage and no offers, and none are even asked for", async () => {
    visit();
    await screen.findByRole("heading", { level: 2, name: "Household" });
    expect(
      within(document.querySelector<HTMLElement>(".household")!)
        .queryAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual([]);
    expect(screen.queryByRole("link", { name: /^Add / })).toBeNull();
    expect(screen.queryByRole("button", { name: "Share a Profile…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    expect(within(row("Jason")).queryByRole("link", { name: "Edit" })).toBeNull();
    expect(within(row("Pip")).queryAllByRole("button")).toEqual([]);
    expect(calls.map((c) => c.key)).not.toContain("GET /household/offers");
  });

  it("is shown the section when it types a page's address", async () => {
    visit("/preferences/household/add-kid");
    expect(await screen.findByRole("heading", { level: 2, name: "Household" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Add a kid" })).toBeNull();
  });
});
