// The household's forms against a mocked API: adding and editing a kid, a kid's allowed titles,
// making a kid an adult, and adding an adult.
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { acct, calls, item, json, me, none, page, renderApp, shell } from "../test-support";

const jason = acct(2, "Jason", "kid", {
  movieCeiling: "PG",
  tvCeiling: "TV-Y7",
  birthday: "2018-04-02",
  color: "#2E6B5B",
});
const members = [acct(1, "Helga", "adult", { isAdmin: true }), jason];
const joinCode = { code: "WXYZ-9876", link: "/join/WXYZ-9876", expiresAt: "2026-02-01T00:00:00Z" };

const open = (path: string, { active = 1, ...routes }: Record<string, unknown> = {}) =>
  renderApp(
    path,
    shell({
      "GET /me": () => ({ ...me(active as number), profiles: members }),
      "GET /profiles": page(members),
      "GET /household/offers": { incoming: [], outgoing: [] },
      "GET /friend-requests": { incoming: [], outgoing: [] },
      [`GET /profiles/${uid(2)}`]: jason,
      [`GET /profiles/${uid(2)}/allowed-items`]: { itemIds: [] },
      "GET /ratings/suggestion": { age: 9, movieCeiling: "PG", tvCeiling: "TV-PG" },
      ...routes,
    }),
  );
const body = (key: string) => calls.filter((c) => c.key === key).map((c) => c.body);
const field = (label: string) => screen.findByLabelText(label, { exact: true });

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("add a kid", () => {
  it("suggests ratings from the birthday, adds the kid with a PIN, and returns to Household", async () => {
    open("/preferences/household/add-kid", {
      "POST /profiles": () => acct(5, "Robin", "kid"),
      [`PUT /profiles/${uid(5)}/pin`]: none,
    });
    expect(await screen.findByRole("heading", { level: 2, name: "Add a kid" })).toBeTruthy();
    expect(
      screen.getByText("They will appear next to you on every device in your household."),
    ).toBeTruthy();
    expect((screen.getByRole("button", { name: "Add kid" }) as HTMLButtonElement).type).toBe(
      "submit",
    );
    await userEvent.type(await field("Name"), "Robin");
    expect(screen.getByRole("button", { name: "Add Robin" })).toBeTruthy();
    fireEvent.change(await field("Birthday"), { target: { value: "2016-05-01" } });
    expect(
      await screen.findByText("Robin is 9. Suggested: max movie rating PG, max TV rating TV-PG."),
    ).toBeTruthy();
    expect((screen.getByLabelText("Max movie rating") as HTMLSelectElement).value).toBe("PG");
    expect((screen.getByLabelText("Max TV rating") as HTMLSelectElement).value).toBe("TV-PG");

    // A PIN only when asked for, and then required.
    const pin = screen.getByLabelText("PIN", { exact: true }) as HTMLInputElement;
    expect(pin.hidden).toBe(true);
    await userEvent.click(screen.getByRole("switch", { name: "Require a PIN" }));
    expect(pin.hidden).toBe(false);
    expect(pin.required).toBe(true);
    await userEvent.type(pin, "2468");
    await userEvent.click(
      within(document.querySelector<HTMLElement>(".pane form")!).getByRole("radio", {
        name: "Violet",
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Add Robin" }));
    await waitFor(() =>
      expect(body("PUT /profiles/" + uid(5) + "/pin")).toEqual([{ pin: "2468" }]),
    );
    expect(body("POST /profiles")).toEqual([
      {
        name: "Robin",
        birthday: "2016-05-01",
        filterMode: "ratings",
        color: "#5B4A8A",
        movieCeiling: "PG",
        tvCeiling: "TV-PG",
      },
    ]);
    await waitFor(() => expect(location.pathname).toBe("/preferences/household"));
  });

  it("says why a failed suggestion failed, and keeps the form", async () => {
    open("/preferences/household/add-kid", {
      "GET /ratings/suggestion": () => json({ code: "bad", message: "Bad birthday." }, 400),
    });
    fireEvent.change(await field("Birthday"), { target: { value: "2016-05-01" } });
    expect(await screen.findByText("Bad birthday.")).toBeTruthy();
  });

  it("sends no ceilings for a kid on an allow list", async () => {
    open("/preferences/household/add-kid", { "POST /profiles": () => acct(5, "Robin", "kid") });
    await userEvent.type(await field("Name"), "Robin");
    fireEvent.change(await field("Birthday"), { target: { value: "2016-05-01" } });
    await userEvent.click(screen.getByRole("radio", { name: /Only titles I choose/ }));
    await userEvent.click(screen.getByRole("button", { name: "Add Robin" }));
    await waitFor(() => expect(body("POST /profiles")).toHaveLength(1));
    expect(body("POST /profiles")[0]).toEqual({
      name: "Robin",
      birthday: "2016-05-01",
      filterMode: "allow_list",
    });
  });

  it("shows what the server refused with, on the form", async () => {
    open("/preferences/household/add-kid", {
      "POST /profiles": () => json({ code: "bad", message: "Name taken." }, 409),
    });
    await userEvent.type(await field("Name"), "Robin");
    fireEvent.change(await field("Birthday"), { target: { value: "2016-05-01" } });
    await userEvent.click(screen.getByRole("button", { name: "Add Robin" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Name taken.");
    expect(location.pathname).toBe("/preferences/household/add-kid");
  });

  it("saves the kid again, not another, when a later step failed", async () => {
    let pinStatus = 500;
    open("/preferences/household/add-kid", {
      "POST /profiles": () => acct(5, "Robin", "kid"),
      [`PUT /profiles/${uid(5)}`]: () => acct(5, "Robin", "kid"),
      [`PUT /profiles/${uid(5)}/pin`]: () =>
        pinStatus === 204
          ? new Response(null, { status: 204 })
          : json({ code: "x", message: "No PIN." }, pinStatus),
    });
    await userEvent.type(await field("Name"), "Robin");
    fireEvent.change(await field("Birthday"), { target: { value: "2016-05-01" } });
    await userEvent.click(screen.getByRole("switch", { name: "Require a PIN" }));
    await userEvent.type(screen.getByLabelText("PIN", { exact: true }), "2468");
    await userEvent.click(screen.getByRole("button", { name: "Add Robin" }));
    expect((await screen.findByRole("alert")).textContent).toBe("No PIN.");
    pinStatus = 204;
    await userEvent.click(screen.getByRole("button", { name: "Add Robin" }));
    await waitFor(() => expect(body(`PUT /profiles/${uid(5)}`)).toHaveLength(1));
    expect(body("POST /profiles")).toHaveLength(1);
  });
});

describe("a kid's Edit", () => {
  it("loads the kid, keeps the PIN left blank, and says what the form needs", async () => {
    open(`/preferences/household/kid/${uid(2)}`, {
      [`PUT /profiles/${uid(2)}`]: () => jason,
    });
    expect(await screen.findByRole("heading", { level: 2, name: "Edit Jason" })).toBeTruthy();
    expect(((await field("Name")) as HTMLInputElement).value).toBe("Jason");
    expect(((await field("Birthday")) as HTMLInputElement).value).toBe("2018-04-02");
    expect((screen.getByLabelText("Max movie rating") as HTMLSelectElement).value).toBe("PG");
    expect((screen.getByLabelText("Max TV rating") as HTMLSelectElement).value).toBe("TV-Y7");
    expect(
      screen.queryByText("They will appear next to you on every device in your household."),
    ).toBeNull();
    expect(
      within(document.querySelector<HTMLElement>(".pane form")!).getByRole("radio", {
        name: "Teal",
      }),
    ).toHaveProperty("checked", true);
    await userEvent.clear(await field("Name"));
    await userEvent.type(await field("Name"), "Jace");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(body(`PUT /profiles/${uid(2)}`)).toHaveLength(1));
    expect(body(`PUT /profiles/${uid(2)}`)[0]).toMatchObject({ name: "Jace", color: "#2E6B5B" });
    expect(calls.map((c) => c.key)).not.toContain(`PUT /profiles/${uid(2)}/pin`);
  });

  it("changes a PIN only when a new one is typed, and clears it when switched off", async () => {
    const pinned = { ...jason, hasPin: true };
    open(`/preferences/household/kid/${uid(2)}`, {
      [`GET /profiles/${uid(2)}`]: pinned,
      [`PUT /profiles/${uid(2)}`]: () => pinned,
      [`DELETE /profiles/${uid(2)}/pin`]: none,
    });
    await screen.findByRole("heading", { level: 2, name: "Edit Jason" });
    const pin = screen.getByLabelText("PIN", { exact: true }) as HTMLInputElement;
    expect(pin.hidden).toBe(false);
    expect(pin.required).toBe(false);
    expect(pin.placeholder).toBe("Leave blank to keep the PIN");
    await userEvent.click(screen.getByRole("switch", { name: "Require a PIN" }));
    expect(pin.hidden).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.map((c) => c.key)).toContain(`DELETE /profiles/${uid(2)}/pin`),
    );
  });

  it("adds and removes the kid's allowed titles in place, asking for none again", async () => {
    const found = item(70, "movie", { parsedTitle: "Elf" });
    const kept = item(71, "movie", { parsedTitle: "Up" });
    open(`/preferences/household/kid/${uid(2)}`, {
      [`GET /profiles/${uid(2)}`]: { ...jason, filterMode: "allow_list" },
      [`GET /profiles/${uid(2)}/allowed-items`]: { itemIds: [uid(71), uid(72)] },
      [`GET /items/${uid(71)}`]: kept,
      [`GET /items/${uid(72)}`]: () => json({ code: "not_found", message: "none" }, 404),
      [`GET /youtube/channels/${uid(72)}`]: { id: uid(72), title: "Some Channel" },
      "GET /items": (_: unknown, u: URL) =>
        page(u.searchParams.get("kind") === "movie" ? [found] : []),
      [`PUT /profiles/${uid(2)}/allowed-items/${uid(70)}`]: none,
      [`DELETE /profiles/${uid(2)}/allowed-items/${uid(71)}`]: none,
    });
    await screen.findByRole("heading", { level: 2, name: "Edit Jason" });
    const allowed = document.querySelector<HTMLElement>(".allow")!;
    expect(allowed.hidden).toBe(false);
    expect(await within(allowed).findByText("Up")).toBeTruthy();
    expect(within(allowed).getByText("Some Channel")).toBeTruthy();

    await userEvent.type(
      within(allowed).getByRole("searchbox", { name: "Find a title to add" }),
      "elf",
    );
    await userEvent.click(await within(allowed).findByRole("button", { name: "Add" }));
    await waitFor(() => expect(within(allowed).getByText("Elf")).toBeTruthy());
    expect((within(allowed).getByRole("searchbox") as HTMLInputElement).value).toBe("");
    const loads = () =>
      calls.filter((c) => c.key === `GET /profiles/${uid(2)}/allowed-items`).length;
    const before = loads();
    await userEvent.click(
      within(within(allowed).getByText("Up").closest("li")!).getByRole("button", {
        name: "Remove",
      }),
    );
    await waitFor(() => expect(within(allowed).queryByText("Up")).toBeNull());
    expect(loads()).toBe(before);
    expect(calls.map((c) => c.key)).toContain(
      `DELETE /profiles/${uid(2)}/allowed-items/${uid(71)}`,
    );
  });

  it("says there are no allowed titles yet, and hides the list for a kid on ratings", async () => {
    open(`/preferences/household/kid/${uid(2)}`);
    await screen.findByRole("heading", { level: 2, name: "Edit Jason" });
    expect(document.querySelector<HTMLElement>(".allow")!.hidden).toBe(true);
    expect(await screen.findByText("No titles yet.")).toBeTruthy();
  });

  it("holds Make adult for the owner and Remove in its dangerous section, and no Share", async () => {
    open(`/preferences/household/kid/${uid(2)}`);
    await screen.findByRole("heading", { level: 2, name: "Edit Jason" });
    const dangers = document.querySelector<HTMLElement>(".dangers")!;
    expect(
      within(dangers)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Make adult…", "Remove…"]);
    expect(screen.queryByRole("button", { name: /Share/ })).toBeNull();
    expect(within(dangers).getByText("Deletes their profile and watch history.")).toBeTruthy();
  });

  it("leaves Make adult to the owner", async () => {
    const other = acct(3, "Nora", "adult");
    renderApp(
      `/preferences/household/kid/${uid(2)}`,
      shell({
        "GET /me": () => ({ ...me(3), profiles: [...members, other] }),
        [`GET /profiles/${uid(2)}`]: jason,
        [`GET /profiles/${uid(2)}/allowed-items`]: { itemIds: [] },
        "GET /friend-requests": { incoming: [], outgoing: [] },
      }),
    );
    await screen.findByRole("heading", { level: 2, name: "Edit Jason" });
    const dangers = document.querySelector<HTMLElement>(".dangers")!;
    expect(
      within(dangers)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Remove…"]);
  });

  it("removes the kid and goes back to the household", async () => {
    open(`/preferences/household/kid/${uid(2)}`, { [`DELETE /profiles/${uid(2)}`]: none });
    await screen.findByRole("heading", { level: 2, name: "Edit Jason" });
    await userEvent.click(screen.getByRole("button", { name: "Remove…" }));
    const d = await screen.findByRole("dialog", { name: "Remove Jason?" });
    expect(d.textContent).toContain("Their account and watch history are deleted.");
    await userEvent.click(within(d).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(location.pathname).toBe("/preferences/household"));
    expect(calls.map((c) => c.key)).toContain(`DELETE /profiles/${uid(2)}`);
  });

  it("only takes a shared kid out of this household", async () => {
    open(`/preferences/household/kid/${uid(2)}`, {
      [`GET /profiles/${uid(2)}`]: { ...jason, households: 2 },
    });
    await screen.findByRole("heading", { level: 2, name: "Edit Jason" });
    expect(screen.getByText("Remove Jason from this household")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Remove…" }));
    const d = await screen.findByRole("dialog", { name: "Remove Jason from this household?" });
    expect(d.textContent).toContain(
      "Jason stays in their other household. Nothing of theirs is deleted.",
    );
  });

  it("makes the kid an adult and shows their join code", async () => {
    open(`/preferences/household/kid/${uid(2)}`, {
      [`POST /profiles/${uid(2)}/make-adult`]: { joinCode },
    });
    await screen.findByRole("heading", { level: 2, name: "Edit Jason" });
    await userEvent.click(screen.getByRole("button", { name: "Make adult…" }));
    const d = await screen.findByRole("dialog", { name: "Make Jason an adult?" });
    expect(d.textContent).toContain("This can't be undone.");
    await userEvent.type(within(d).getByLabelText("Email"), "jason@example.com");
    await userEvent.click(within(d).getByRole("button", { name: "Make adult" }));
    expect(await screen.findByRole("heading", { level: 3, name: "Invite Jason" })).toBeTruthy();
    expect(screen.getByText("WXYZ-9876")).toBeTruthy();
    expect(body(`POST /profiles/${uid(2)}/make-adult`)).toEqual([
      { email: "jason@example.com", expiresInDays: 7 },
    ]);
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(location.pathname).toBe("/preferences/household"));
  });
});

describe("add an adult", () => {
  it("adds the adult and shows the join link and code", async () => {
    open("/preferences/household/add-adult", { "POST /household/adults": { joinCode } });
    expect(await screen.findByRole("heading", { level: 2, name: "Add an adult" })).toBeTruthy();
    expect(
      screen.getByText("Adult accounts have no content restrictions and can manage kid profiles."),
    ).toBeTruthy();
    await userEvent.type(await field("Name"), "Nora");
    await userEvent.type(await field("Email"), "nora@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("heading", { level: 3, name: "Invite Nora" })).toBeTruthy();
    expect(screen.getByText("WXYZ-9876")).toBeTruthy();
    expect(screen.getByText(/^Expires /)).toBeTruthy();
    expect((screen.getByLabelText("Join link") as HTMLInputElement).value).toBe(
      `${location.origin}/join/WXYZ-9876`,
    );
    expect(body("POST /household/adults")).toEqual([
      { name: "Nora", email: "nora@example.com", expiresInDays: 7 },
    ]);
    expect(screen.getByRole("link", { name: "Done" }).getAttribute("href")).toBe(
      "/preferences/household",
    );
  });

  it("says an email already has an account", async () => {
    open("/preferences/household/add-adult", {
      "POST /household/adults": () => json({ code: "conflict", message: "x" }, 409),
    });
    await userEvent.type(await field("Name"), "Nora");
    await userEvent.type(await field("Email"), "nora@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "That email already has an account.",
    );
  });
});
