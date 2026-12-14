import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, health, json, none, page, renderAdmin, shell, ts, until } from "../test-support";

const adult = {
  id: uid(1),
  kind: "adult",
  name: "Ada",
  email: "ada@example.com",
  isAdmin: true,
  householdId: uid(1),
  householdIds: [uid(1)],
  hasPin: false,
  pinLocked: false,
  pending: false,
  filterMode: "ratings",
  createdAt: ts,
  modifiedAt: ts,
};
const kid = {
  ...adult,
  id: uid(2),
  kind: "kid",
  name: "Mary",
  email: undefined,
  isAdmin: false,
  birthday: "2020-06-02",
  movieCeiling: "G",
  tvCeiling: "TV-Y7",
};
const device = {
  id: uid(9),
  name: "Admin web",
  platform: "web",
  accountId: uid(1),
  householdId: uid(1),
  createdAt: ts,
};
const home = (id: number, name: string, adultId = 1) => ({
  id: uid(id),
  name,
  adultId: uid(adultId),
  createdAt: "",
});
const code = (id: number, accountId: number, extra = {}) => ({
  id: uid(id),
  code: "7KQ4-MNP2",
  link: "/join/7KQ4-MNP2",
  accountId: uid(accountId),
  expiresAt: "2999-01-01T00:00:00Z",
  createdAt: "",
  ...extra,
});
const refusal = (status: number, message: string) => json({ code: "conflict", message }, status);

const open = async (extra = {}) => {
  renderAdmin(
    "/households",
    shell({
      "GET /households": page([home(1, "Ada")]),
      "GET /accounts": page([adult]),
      "GET /devices": page([device, { ...device, id: uid(10), name: "Living room" }]),
      "GET /join-codes": page([]),
      ...extra,
    }),
  );
  await screen.findByRole("heading", { name: "Households", level: 1 });
};
const card = (name: string) => within(screen.getByRole("region", { name }));
const cellsOf = (row: HTMLElement) =>
  within(row)
    .getAllByRole("cell")
    .map((c) => c.textContent);
/** What names a row: its first cell's name in bold, else the cell's text. */
const nameOf = (row: HTMLElement) => {
  const first = within(row).getAllByRole("cell")[0];
  return first.querySelector("b")?.textContent ?? first.textContent;
};
const rowOf = (cardName: string, name: string) => {
  const row = card(cardName)
    .getAllByRole("row")
    .slice(1)
    .find((r) => nameOf(r) === name);
  if (!row) throw new Error(`no ${name} row in ${cardName}`);
  return row;
};
/** The name in each row shown in a card. */
const shown = (cardName: string) => card(cardName).getAllByRole("row").slice(1).map(nameOf);
const dialog = () => [...document.querySelectorAll<HTMLElement>("[role=dialog]")].at(-1)!;
const sheet = () => document.querySelector<HTMLElement>(".dialog.sheet")!;
const asked = () => within(screen.getByRole("dialog", { name: "Are you sure?" }));
const answer = (t: "Yes" | "No") => userEvent.click(asked().getByRole("button", { name: t }));
const press = (scope: HTMLElement, name: string) =>
  userEvent.click(within(scope).getByRole("button", { name }));
const edit = (cardName: string, name: string) => press(rowOf(cardName, name), "Edit");

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("households: adding", () => {
  it.each([
    ["the address in the browser", undefined, location.origin],
    ["the server's public address", "https://media.example.com", "https://media.example.com"],
  ])(
    "adding a profile in a new household names it and ends on its owner’s code and a join link at %s",
    async (_, publicUrl, base) => {
      const helga = { ...adult, id: uid(2), name: "Helga", email: "h@example.com", pending: true };
      await open({
        "GET /health": { ...health, publicUrl },
        "POST /accounts": helga,
        "POST /households": home(4, "The Helgas", 2),
        "POST /join-codes": code(3, 2, { expiresAt: "2026-12-01T00:00:00Z" }),
      });
      const u = userEvent.setup();
      await u.click(card("Profiles").getByRole("button", { name: "Add profile" }));
      const add = within(dialog());
      await u.selectOptions(add.getByLabelText("Household"), "New household…");
      expect([...dialog().querySelectorAll("label")].map((l) => l.textContent)).toEqual([
        "Household",
        "Household name",
        "Name",
        "Email",
      ]);
      await u.type(add.getByLabelText("Household name"), "The Helgas");
      await u.type(add.getByLabelText("Name"), "Helga");
      await u.type(add.getByLabelText("Email"), "h@example.com");
      await u.click(add.getByRole("button", { name: "Add profile" }));
      await screen.findByRole("dialog", { name: "Helga’s account is ready" });
      expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Join link" }).value).toBe(
        `${base}/join/7KQ4-MNP2`,
      );
      expect(dialog().querySelector(".code")?.textContent).toBe("7KQ4-MNP2");
      expect(calls.find((c) => c.key === "POST /accounts")?.body).toEqual({
        kind: "adult",
        name: "Helga",
        email: "h@example.com",
        isAdmin: false,
        revoked: false,
      });
      expect(calls.find((c) => c.key === "POST /households")?.body).toEqual({
        name: "The Helgas",
        adultId: uid(2),
      });
      expect(calls.find((c) => c.key === "POST /join-codes")?.body).toEqual({
        accountId: uid(2),
        expiresInDays: 7,
      });
    },
  );

  it("reuses the owner already made when a later step failed", async () => {
    let refuse = true;
    await open({
      "POST /accounts": { ...adult, id: uid(2), name: "Helga", pending: true },
      "POST /households": () =>
        refuse ? refusal(500, "database is locked") : home(4, "The Helgas", 2),
      "POST /join-codes": code(3, 2),
    });
    const u = userEvent.setup();
    await u.click(card("Profiles").getByRole("button", { name: "Add profile" }));
    const add = within(dialog());
    await u.selectOptions(add.getByLabelText("Household"), "New household…");
    await u.type(add.getByLabelText("Household name"), "The Helgas");
    await u.type(add.getByLabelText("Name"), "Helga");
    await u.type(add.getByLabelText("Email"), "h@example.com");
    await u.click(add.getByRole("button", { name: "Add profile" }));
    await add.findByText("database is locked");
    refuse = false;
    await u.click(add.getByRole("button", { name: "Add profile" }));
    await screen.findByRole("dialog", { name: "Helga’s account is ready" });
    expect(calls.filter((c) => c.key === "POST /accounts")).toHaveLength(1);
  });

  it("puts Add profile on its card's title line, and a row count beside each title", async () => {
    await open();
    const title = (name: string) => screen.getByRole("region", { name }).querySelector("h2")!;
    expect(title("Households").textContent).toBe("Households1");
    expect(title("Profiles").textContent).toBe("Profiles1Add profile");
    expect(title("Devices").textContent).toBe("Devices2");
    expect(document.querySelector(".head button")).toBeNull();
  });

  it("Add profile invites an adult into the chosen household, or adds a kid there", async () => {
    await open({
      "GET /households": page([home(1, "Ada"), home(2, "Mark", 3)]),
      [`POST /households/${uid(2)}/adults`]: {
        account: { ...adult, id: uid(8), name: "Bea", pending: true },
        joinCode: code(9, 8),
      },
      [`POST /households/${uid(2)}/kids`]: { ...kid, id: uid(7), name: "Kit" },
      "GET /ratings/suggestion": { age: 8, movieCeiling: "PG", tvCeiling: "TV-Y7" },
    });
    const u = userEvent.setup();
    const add = async () => {
      await u.click(card("Profiles").getByRole("button", { name: "Add profile" }));
      return within(dialog());
    };
    let d = await add();
    await u.selectOptions(d.getByLabelText("Household"), "Mark");
    await u.type(d.getByLabelText("Name"), "Bea");
    await u.type(d.getByLabelText("Email"), "bea@example.test");
    await u.click(d.getByRole("button", { name: "Add profile" }));
    await screen.findByRole("dialog", { name: "Bea’s account is ready" });
    expect(calls.find((c) => c.key === `POST /households/${uid(2)}/adults`)?.body).toEqual({
      name: "Bea",
      email: "bea@example.test",
      expiresInDays: 7,
    });
    await press(dialog(), "Done");

    d = await add();
    await u.selectOptions(d.getByLabelText("Household"), "Mark");
    await u.selectOptions(d.getByLabelText("Kind"), "Kid");
    expect([...dialog().querySelectorAll("label")].map((l) => l.textContent)).toEqual([
      "Household",
      "Kind",
      "Name",
      "Birthday",
      "Filter",
      "Max movie rating",
      "Max TV rating",
    ]);
    await u.type(d.getByLabelText("Name"), "Kit");
    await u.type(d.getByLabelText("Birthday"), "2018-05-01");
    // The suggestion fills both ceilings; the admin overrides one.
    await until(() => (d.getByLabelText("Max movie rating") as HTMLSelectElement).value === "PG");
    await u.selectOptions(d.getByLabelText("Max TV rating"), "TV-G");
    await u.click(d.getByRole("button", { name: "Add profile" }));
    await until(() => !screen.queryByRole("dialog"));
    expect(calls.find((c) => c.key === `POST /households/${uid(2)}/kids`)?.body).toEqual({
      name: "Kit",
      birthday: "2018-05-01",
      filterMode: "ratings",
      movieCeiling: "PG",
      tvCeiling: "TV-G",
    });
  });

  it("starts the dialog on the household the picker chose, and keeps its fields clear on a refusal", async () => {
    await open({
      "GET /households": page([home(1, "Ada"), home(2, "Mark", 3)]),
      [`POST /households/${uid(2)}/adults`]: () => refusal(409, "that email has an account"),
    });
    const u = userEvent.setup();
    await u.selectOptions(screen.getByRole("combobox", { name: "Household" }), "Mark");
    await u.click(card("Profiles").getByRole("button", { name: "Add profile" }));
    const d = within(dialog());
    expect(d.getByLabelText<HTMLSelectElement>("Household").selectedOptions[0].textContent).toBe(
      "Mark",
    );
    await u.type(d.getByLabelText("Name"), "Bea");
    await u.type(d.getByLabelText("Email"), "bea@example.test");
    await u.click(d.getByRole("button", { name: "Add profile" }));
    expect((await d.findByRole("alert")).textContent).toBe("that email has an account");
  });
});

describe("households: editing a profile", () => {
  const people = { "GET /accounts": page([adult, kid]) };

  it("Edit on a kid saves name, birthday and ceilings through the accounts API", async () => {
    await open({
      ...people,
      [`PUT /accounts/${uid(2)}`]: (b: unknown) => ({ ...kid, ...(b as object) }),
      "GET /ratings/suggestion": { age: 9, movieCeiling: "PG", tvCeiling: "TV-PG" },
    });
    const u = userEvent.setup();
    await edit("Profiles", "Mary");
    expect(sheet().getAttribute("role")).toBe("dialog");
    const s = within(sheet());
    expect(s.queryByLabelText("Email")).toBeNull();
    await u.clear(s.getByLabelText("Name"));
    await u.type(s.getByLabelText("Name"), "Mary B");
    await u.clear(s.getByLabelText("Birthday"));
    await u.type(s.getByLabelText("Birthday"), "2017-08-19");
    await until(() => calls.some((c) => c.key === "GET /ratings/suggestion"));
    await until(() => (s.getByLabelText("Max TV rating") as HTMLSelectElement).value === "TV-PG");
    await u.selectOptions(s.getByLabelText("Max TV rating"), "TV-G");
    await u.click(s.getByRole("button", { name: "Save" }));
    await until(() => !document.querySelector(".sheet"));
    expect(calls.find((c) => c.key === `PUT /accounts/${uid(2)}`)?.body).toEqual({
      kind: "kid",
      name: "Mary B",
      birthday: "2017-08-19",
      isAdmin: false,
      filterMode: "ratings",
      movieCeiling: "PG",
      tvCeiling: "TV-G",
    });
  });

  it("Edit on an adult saves email and the admin flag, and shows a server refusal", async () => {
    await open({
      ...people,
      [`PUT /accounts/${uid(1)}`]: () => refusal(409, "the last admin cannot be removed"),
    });
    const u = userEvent.setup();
    await edit("Profiles", "Ada");
    const s = within(sheet());
    await u.clear(s.getByLabelText("Email"));
    await u.type(s.getByLabelText("Email"), "ada@new.example");
    await u.click(s.getByRole("checkbox", { name: /Admin/ }));
    await u.click(s.getByRole("button", { name: "Save" }));
    expect((await s.findByRole("alert")).textContent).toBe("the last admin cannot be removed");
    expect(calls.find((c) => c.key === `PUT /accounts/${uid(1)}`)?.body).toEqual({
      kind: "adult",
      name: "Ada",
      email: "ada@new.example",
      isAdmin: false,
      filterMode: "ratings",
    });
    expect(sheet()).toBeTruthy();
  });

  it("a kid's Edit sheet shows the rating ceilings only while Filter is Ratings", async () => {
    await open(people);
    await edit("Profiles", "Mary");
    const s = within(sheet());
    expect(s.getByLabelText("Max movie rating")).toBeTruthy();
    expect(s.getByLabelText("Max TV rating")).toBeTruthy();
    await userEvent.selectOptions(s.getByLabelText("Filter"), "Allow list");
    expect(s.queryByLabelText("Max movie rating")).toBeNull();
    expect(s.queryByLabelText("Max TV rating")).toBeNull();
    await userEvent.selectOptions(s.getByLabelText("Filter"), "Ratings");
    expect((s.getByLabelText("Max movie rating") as HTMLSelectElement).value).toBe("G");
  });

  it("Reset password in the Edit sheet sets and shows a temporary password", async () => {
    await open({ ...people, [`PUT /accounts/${uid(1)}/password`]: none });
    await edit("Profiles", "Ada");
    await press(sheet(), "Reset password");
    await answer("Yes");
    const shownCode = await waitFor(() => {
      const el = document.querySelector("[role=dialog] .code");
      expect(el).toBeTruthy();
      return el!.textContent;
    });
    const sent = calls.find((c) => c.key === `PUT /accounts/${uid(1)}/password`)!.body as {
      password: string;
    };
    expect(sent.password).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    expect(shownCode).toBe(sent.password);
    expect(dialog().querySelector("h1")?.textContent).toBe("Ada’s temporary password");
  });

  it("Delete in the Edit sheet asks in the page, then deletes the account", async () => {
    const confirm = vi.spyOn(window, "confirm");
    await open({ ...people, [`DELETE /accounts/${uid(2)}`]: none });
    await edit("Profiles", "Mary");
    await press(sheet(), "Delete");
    expect(calls.find((c) => c.key === `DELETE /accounts/${uid(2)}`)).toBeUndefined();
    const q = asked();
    expect(q.getByText("This permanently deletes Mary’s:")).toBeTruthy();
    expect(q.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Profile",
      "Watch history and favorites",
      "Playlists, with their shares",
      "Allow list",
      "Downloads",
    ]);
    expect(q.getByText("Devices acting as Mary go back to Who’s watching.")).toBeTruthy();
    await answer("Yes");
    await until(() => calls.some((c) => c.key === `DELETE /accounts/${uid(2)}`));
    expect(confirm).not.toHaveBeenCalled();
  });

  it("Delete account lists what goes with an adult and signs out their devices", async () => {
    const cy = { ...adult, id: uid(3), name: "Cy", email: "cy@example.com", isAdmin: false };
    await open({ "GET /accounts": page([adult, kid, cy]) });
    await edit("Profiles", "Cy");
    expect([...sheet().querySelectorAll(".dangers .set b")].map((b) => b.textContent)).toContain(
      "Delete account",
    );
    await press(sheet().querySelector<HTMLElement>(".dangers")!, "Delete");
    const q = asked();
    expect(q.getByText("This permanently deletes Cy’s:")).toBeTruthy();
    expect(q.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Account and profile",
      "Watch history and favorites",
      "Playlists and stations, with their shares",
      "Downloads",
      "Single sign-on links and API keys",
    ]);
    expect(q.getByText("Every device Cy is signed in on is signed out.")).toBeTruthy();
  });

  it("the owner’s Edit sheet offers no Delete, and keeps its dangerous controls last", async () => {
    await open(people);
    await edit("Profiles", "Ada");
    const buttons = (el: Element) => [...el.querySelectorAll("button")].map((b) => b.textContent);
    expect(buttons(sheet())).not.toContain("Delete");
    expect(sheet().lastElementChild?.classList.contains("dangers")).toBe(true);
    expect(buttons(sheet().querySelector(".dangers")!)).toEqual([
      "Sign out everywhere",
      "Reset password",
    ]);
  });

  it("unlinks an adult's single sign-on identity from their Edit sheet", async () => {
    await open({
      [`GET /accounts/${uid(1)}/identities`]: page([
        {
          id: uid(7),
          accountId: uid(1),
          providerId: uid(3),
          subject: "u1",
          email: "ada@id.example.com",
          createdAt: "",
        },
      ]),
      "GET /admin/sso-providers": page([{ id: uid(3), name: "Keyhole" }]),
      [`DELETE /accounts/${uid(1)}/identities/${uid(7)}`]: none,
    });
    await edit("Profiles", "Ada");
    await within(sheet()).findByText("Keyhole");
    expect(sheet().textContent).toContain("ada@id.example.com");
    await press(sheet(), "Unlink");
    expect(asked().getByText("Unlink Ada from Keyhole?")).toBeTruthy();
    await answer("Yes");
    await until(() =>
      calls.some((c) => c.key === `DELETE /accounts/${uid(1)}/identities/${uid(7)}`),
    );
  });

  it("shows no single sign-on for a kid", async () => {
    await open({ ...people });
    await edit("Profiles", "Mary");
    expect(calls.some((c) => c.key.endsWith("/identities"))).toBe(false);
  });
});

describe("households: devices", () => {
  it("Revoke on a device asks in the page, then revokes it", async () => {
    const confirm = vi.spyOn(window, "confirm");
    await open({ [`PUT /devices/${uid(10)}`]: device });
    expect(card("Devices").getByText("This browser")).toBeTruthy();
    await press(rowOf("Devices", "Living room"), "Revoke");
    expect(calls.find((c) => c.key === `PUT /devices/${uid(10)}`)).toBeUndefined();
    expect(asked().getByText("Revoke Living room? It must sign in again.")).toBeTruthy();
    await answer("Yes");
    await until(() => calls.some((c) => c.key === `PUT /devices/${uid(10)}`));
    expect(calls.find((c) => c.key === `PUT /devices/${uid(10)}`)?.body).toEqual({
      name: "Living room",
      revoked: true,
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("lists each device's name, model and client in columns of their own", async () => {
    const roku = {
      ...device,
      id: uid(10),
      name: "Family Room",
      platform: "roku",
      model: '50" HiSense',
      appVersion: "0.9.2",
      lastSeenAt: new Date(Date.now() - 4 * 86400e3 - 5000).toISOString(),
    };
    await open({
      "GET /devices": page([
        device,
        roku,
        { ...device, id: uid(11), name: "Sim", model: "arm64", platform: "ios" },
      ]),
    });
    expect(
      card("Devices")
        .getAllByRole("columnheader")
        .map((c) => c.textContent),
    ).toEqual(["Name", "Model", "Client", "Household", "Profile", "Last seen", "Added", ""]);
    expect(cellsOf(rowOf("Devices", "Admin web")).slice(0, 3)).toEqual([
      "Admin webThis browser",
      "-",
      "Web",
    ]);
    expect(cellsOf(rowOf("Devices", "Family Room")).slice(0, 3)).toEqual([
      "Family Room",
      '50" HiSense',
      "Roku 0.9.2",
    ]);
    expect(cellsOf(rowOf("Devices", "Sim"))[1]).toBe("arm64Simulator");
    const seen = rowOf("Devices", "Family Room").querySelector("time")!;
    expect(seen.textContent).toBe("4d ago");
    expect(seen.title).toBe(new Date(roku.lastSeenAt).toLocaleString());
  });

  it("does not list a revoked device, and counts the live ones", async () => {
    await open({
      "GET /devices": page([device, { ...device, id: uid(10), name: "Gone", revokedAt: ts }]),
    });
    expect(card("Devices").queryByText("Gone")).toBeNull();
    expect(screen.getByText("1 households · 1 profiles · 1 devices")).toBeTruthy();
  });

  it("a failed Revoke shows the error in the page", async () => {
    await open({ [`PUT /devices/${uid(10)}`]: () => refusal(500, "database is locked") });
    await press(rowOf("Devices", "Living room"), "Revoke");
    await answer("Yes");
    expect((await within(rowOf("Devices", "Living room")).findByRole("alert")).textContent).toBe(
      "database is locked",
    );
  });

  it("offers no household picker on a server with one household", async () => {
    await open();
    expect(card("Profiles").getByRole("table")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Household" })).toBeNull();
  });

  it("reads every page of devices, so a long-idle one is listed and signed out with its adult", async () => {
    const oldest = { ...device, id: uid(11), name: "Attic TV" };
    await open({
      "GET /devices": (_: unknown, url: URL) =>
        url.searchParams.get("offset") === "1"
          ? page([oldest])
          : { items: [device], nextOffset: 1 },
      [`PUT /devices/${uid(9)}`]: device,
      [`PUT /devices/${uid(11)}`]: oldest,
    });
    expect(card("Devices").getByText("Attic TV")).toBeTruthy();
    await edit("Profiles", "Ada");
    await press(sheet(), "Sign out everywhere");
    await answer("Yes");
    await until(() => calls.filter((c) => c.key.startsWith("PUT /devices/")).length === 2);
    expect(calls.filter((c) => c.key.startsWith("PUT /devices/")).map((c) => c.key)).toEqual([
      `PUT /devices/${uid(11)}`,
      `PUT /devices/${uid(9)}`,
    ]);
  });

  it("Sign out everywhere revokes this browser's own device after the others have answered, then signs out", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await open({
      [`PUT /devices/${uid(10)}`]: async () => {
        await held;
        return { ...device, id: uid(10) };
      },
      [`PUT /devices/${uid(9)}`]: device,
    });
    await edit("Profiles", "Ada");
    await press(sheet(), "Sign out everywhere");
    await answer("Yes");
    await until(() => calls.some((c) => c.key === `PUT /devices/${uid(10)}`));
    expect(calls.some((c) => c.key === `PUT /devices/${uid(9)}`)).toBe(false);
    release();
    await until(() => calls.some((c) => c.key === `PUT /devices/${uid(9)}`));
    expect(calls.filter((c) => c.key.startsWith("PUT /devices/")).map((c) => c.key)).toEqual([
      `PUT /devices/${uid(10)}`,
      `PUT /devices/${uid(9)}`,
    ]);
    await screen.findByRole("button", { name: "Sign in" });
    expect(localStorage.getItem("rabbit-ears.admin.token")).toBeNull();
  });

  it("Revoke on this browser's own device signs out instead of reloading the page", async () => {
    await open({ [`PUT /devices/${uid(9)}`]: device });
    await press(rowOf("Devices", "Admin web"), "Revoke");
    await answer("Yes");
    await screen.findByRole("button", { name: "Sign in" });
    expect(calls.find((c) => c.key === `PUT /devices/${uid(9)}`)?.body).toEqual({
      name: "Admin web",
      revoked: true,
    });
    expect(localStorage.getItem("rabbit-ears.admin.token")).toBeNull();
  });
});

describe("households: shared profiles", () => {
  const hhs = page([home(1, "Ada"), home(2, "Mark", 3)]);
  const joan = { ...kid, name: "Joan", householdIds: [uid(1), uid(2)] };
  const mark = {
    ...adult,
    id: uid(3),
    name: "Mark",
    email: "c@example.com",
    isAdmin: false,
    householdId: uid(2),
    householdIds: [uid(2), uid(1)],
  };
  const ada = { ...adult, householdIds: [uid(1)] };
  const shared = (extra = {}) =>
    open({ "GET /households": hhs, "GET /accounts": page([ada, joan, mark]), ...extra });

  it("lists each profile once, with its household, the others it is in, and its role", async () => {
    await shared();
    expect(cellsOf(rowOf("Profiles", "Joan")).slice(0, 5)).toEqual([
      "JJoan",
      "-",
      "Kid",
      "Ada",
      "Mark",
    ]);
    expect(cellsOf(rowOf("Profiles", "Mark")).slice(1, 5)).toEqual([
      "c@example.com",
      "Owner",
      "Mark",
      "Ada",
    ]);
    expect(cellsOf(rowOf("Profiles", "Ada")).slice(2, 5)).toEqual(["OwnerAdmin", "Ada", "-"]);
    expect(within(rowOf("Profiles", "Ada")).getByText("Admin").classList).toContain("warn");
    expect(rowOf("Profiles", "Joan").querySelector(".tag")).toBeNull();
    expect(cellsOf(rowOf("Households", "Ada")).slice(0, 4)).toEqual(["Ada", "Ada", "2", "1"]);
    expect(cellsOf(rowOf("Households", "Mark")).slice(0, 4)).toEqual(["Mark", "Mark", "1", "1"]);
    expect(
      card("Profiles")
        .getAllByRole("columnheader")
        .map((c) => c.textContent),
    ).toEqual([
      "Name",
      "Email",
      "Role",
      "Household",
      "Also in",
      "Age",
      "Max movie rating",
      "Max TV rating",
      "Last seen",
      "Added",
      "",
    ]);
  });

  it("shows ceilings for kids, All for adults, and Allow list for a kid on one", async () => {
    const zed = { ...kid, id: uid(5), name: "Zed", filterMode: "allow_list" };
    await open({ "GET /accounts": page([adult, kid, zed]) });
    expect(cellsOf(rowOf("Profiles", "Mary")).slice(6, 8)).toEqual(["G", "TV-Y7"]);
    expect(cellsOf(rowOf("Profiles", "Zed")).slice(6, 8)).toEqual(["Allow list", "Allow list"]);
    expect(cellsOf(rowOf("Profiles", "Ada")).slice(6, 8)).toEqual(["All", "All"]);
  });

  it("pictures each profile as the viewer does, on its own color, and shows a Gravatar", async () => {
    const url = `/api/v2/accounts/${uid(1)}/avatar`;
    await open({
      "GET /households": hhs,
      "GET /accounts": page([
        { ...ada, color: "#6B2E5A", avatarUrl: url },
        joan,
        { ...mark, color: "#2E6B5B" },
      ]),
    });
    const pic = (name: string) => rowOf("Profiles", name).querySelector<HTMLElement>(".avatar")!;
    expect(pic("Ada").style.background).toBe("rgb(107, 46, 90)");
    expect(pic("Mark").style.background).toBe("rgb(46, 107, 91)");
    expect(pic("Ada").querySelector("img.artimg")?.getAttribute("src")).toBe(location.origin + url);
    expect(pic("Mark").querySelector("img")).toBeNull();
  });

  it("lists profiles by household, adults first, then the eldest kid, then by name", async () => {
    const zoe = { ...ada, id: uid(5), name: "Zoe", isAdmin: false };
    const bo = { ...kid, id: uid(6), name: "Bo", birthday: "2015-03-01", householdIds: [uid(1)] };
    const al = { ...kid, id: uid(7), name: "Al", birthday: "2019-03-01", householdIds: [uid(1)] };
    await shared({ "GET /accounts": page([mark, al, zoe, joan, bo, ada]) });
    expect(shown("Profiles")).toEqual(["Ada", "Zoe", "Bo", "Al", "Joan", "Mark"]);
    expect(cellsOf(rowOf("Profiles", "Bo"))[5]).toMatch(/^\d+$/);
  });

  it("sorts by a clicked header, reversed on a second click", async () => {
    await shared();
    const head = (name: string) => card("Profiles").getByRole("button", { name });
    await userEvent.click(head("Name"));
    expect(shown("Profiles")).toEqual(["Ada", "Joan", "Mark"]);
    expect(head("Name").parentElement!.getAttribute("aria-sort")).toBe("ascending");
    await userEvent.click(head("Name"));
    expect(shown("Profiles")).toEqual(["Mark", "Joan", "Ada"]);
    // Kids sort under adults by their ceiling, which no adult has.
    await userEvent.click(head("Max movie rating"));
    expect(shown("Profiles")[0]).toBe("Joan");
  });

  it("marks the signed-in admin's own profile You, and counts what it lists", async () => {
    await shared();
    expect(within(rowOf("Profiles", "Ada")).getByText("You").classList).toContain("ok");
    expect(within(rowOf("Profiles", "Mark")).queryByText("You")).toBeNull();
    expect(screen.getByText("2 households · 3 profiles · 2 devices")).toBeTruthy();
  });

  it("Edit on a household renames it from a side sheet", async () => {
    await shared({
      [`PUT /households/${uid(2)}`]: (b: unknown) => ({
        ...(b as object),
        id: uid(2),
        createdAt: "",
      }),
    });
    expect(
      within(rowOf("Households", "Mark"))
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Add existing profile…", "Edit"]);
    await edit("Households", "Mark");
    await userEvent.clear(within(sheet()).getByLabelText("Name"));
    await userEvent.type(within(sheet()).getByLabelText("Name"), "The Marks");
    await press(sheet(), "Save");
    await until(() => !document.querySelector(".sheet"));
    expect(calls.find((c) => c.key === `PUT /households/${uid(2)}`)?.body).toEqual({
      name: "The Marks",
      adultId: uid(3),
    });
  });

  it("the household picker narrows all three tables to one household", async () => {
    await shared({
      "GET /devices": page([device, { ...device, id: uid(10), name: "Den", householdId: uid(2) }]),
    });
    const pick = screen.getByRole<HTMLSelectElement>("combobox", { name: "Household" });
    expect([...pick.options].map((o) => o.textContent)).toEqual(["All households", "Ada", "Mark"]);
    expect(pick.closest("label")?.textContent).toMatch(/^Visible:/);
    await userEvent.selectOptions(pick, "Mark");
    expect(shown("Households")).toEqual(["Mark"]);
    expect(shown("Profiles")).toEqual(["Joan", "Mark"]);
    expect(shown("Devices")).toEqual(["Den"]);
    await userEvent.selectOptions(pick, "All households");
    expect(shown("Devices")).toEqual(["Admin web", "Den"]);
  });

  it("Awaiting sign-in sorts by header, follows the household picker, and keeps its actions", async () => {
    const pending = (id: number, name: string, email: string, household: number) => ({
      ...adult,
      id: uid(id),
      name,
      email,
      pending: true,
      householdId: uid(household),
      householdIds: [uid(household)],
    });
    await shared({
      "GET /accounts": page([
        ada,
        joan,
        mark,
        pending(4, "Dee", "d@e.com", 2),
        pending(5, "Eve", "e@e.com", 1),
      ]),
      "GET /join-codes": (_: unknown, url: URL) =>
        page(url.searchParams.get("accountId") === uid(4) ? [code(6, 4)] : []),
      [`DELETE /join-codes/${uid(6)}`]: none,
      [`DELETE /accounts/${uid(4)}`]: none,
    });
    const head = (name: string) => card("Awaiting sign-in").getByRole("button", { name });
    expect(
      card("Awaiting sign-in")
        .getAllByRole("columnheader")
        .map((th) => th.querySelector("button")?.textContent ?? ""),
    ).toEqual(["Name", "Email", "Role", "Created", "Expires", ""]);
    await userEvent.click(head("Name"));
    expect(shown("Awaiting sign-in")).toEqual(["Dee", "Eve"]);
    await userEvent.click(head("Name"));
    expect(shown("Awaiting sign-in")).toEqual(["Eve", "Dee"]);
    expect(cellsOf(rowOf("Awaiting sign-in", "Eve"))[4]).toBe("Expired");
    const pick = screen.getByRole("combobox", { name: "Household" });
    await userEvent.selectOptions(pick, "Mark");
    expect(shown("Awaiting sign-in")).toEqual(["Dee"]);
    await userEvent.selectOptions(pick, "All households");
    expect(shown("Awaiting sign-in")).toEqual(["Eve", "Dee"]);
    await userEvent.selectOptions(pick, "Mark");
    await press(rowOf("Awaiting sign-in", "Dee"), "Copy link");
    expect(
      (await screen.findByRole("dialog", { name: "Dee’s account is ready" })).textContent,
    ).toContain("7KQ4-MNP2");
    await press(dialog(), "Done");
    await press(rowOf("Awaiting sign-in", "Dee"), "Revoke");
    expect(asked().getByText("Revoke Dee’s invitation?")).toBeTruthy();
    await answer("Yes");
    await until(() => calls.some((c) => c.key === `DELETE /accounts/${uid(4)}`));
    expect(calls.some((c) => c.key === `DELETE /join-codes/${uid(6)}`)).toBe(true);
  });

  it("makes a new join code for an invitation that has expired", async () => {
    const eve = { ...adult, id: uid(5), name: "Eve", email: "e@e.com", pending: true };
    await open({
      "GET /accounts": page([adult, eve]),
      "POST /join-codes": code(8, 5),
    });
    await press(rowOf("Awaiting sign-in", "Eve"), "Copy link");
    await screen.findByRole("dialog", { name: "Eve’s account is ready" });
    expect(calls.find((c) => c.key === "POST /join-codes")?.body).toEqual({
      accountId: uid(5),
      expiresInDays: 7,
    });
  });

  it("Sign out everywhere on an adult revokes only the devices signed in as them; kids have none", async () => {
    await shared({
      "GET /devices": page([
        { ...device, id: uid(10), name: "Den", profileId: uid(2) },
        { ...device, id: uid(11), name: "Lounge", accountId: uid(3), householdId: uid(2) },
      ]),
      [`PUT /devices/${uid(11)}`]: device,
    });
    expect(
      within(card("Profiles").getAllByRole("rowgroup")[1])
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Edit", "Edit", "Edit"]);
    await edit("Profiles", "Joan");
    expect(within(sheet()).queryByRole("button", { name: "Sign out everywhere" })).toBeNull();
    await press(sheet(), "Cancel");
    await edit("Profiles", "Mark");
    await press(sheet(), "Sign out everywhere");
    expect(asked().getByText("Sign out every device Mark is signed in on?")).toBeTruthy();
    await answer("Yes");
    await until(() => calls.some((c) => c.key.startsWith("PUT /devices/")));
    expect(calls.filter((c) => c.key.startsWith("PUT /devices/")).map((c) => c.key)).toEqual([
      `PUT /devices/${uid(11)}`,
    ]);
  });

  it("Delete on a household asks, deletes it, and signs out when it is this browser's", async () => {
    await shared({
      [`DELETE /households/${uid(2)}`]: none,
      [`DELETE /households/${uid(1)}`]: none,
    });
    const del = async (name: string) => {
      await edit("Households", name);
      await press(sheet().querySelector<HTMLElement>(".dangers")!, "Delete");
    };
    await del("Mark");
    expect(asked().getByText(/^Delete Mark\?/)).toBeTruthy();
    await answer("Yes");
    await until(() => calls.some((c) => c.key === `DELETE /households/${uid(2)}`));
    expect(localStorage.getItem("rabbit-ears.admin.token")).toBe("tok");
    await del("Ada");
    await answer("Yes");
    await screen.findByRole("button", { name: "Sign in" });
    expect(calls.some((c) => c.key === `DELETE /households/${uid(1)}`)).toBe(true);
    expect(localStorage.getItem("rabbit-ears.admin.token")).toBeNull();
  });

  it("Move in a profile's Edit makes another household its own, never an owner’s", async () => {
    await shared({ [`PUT /accounts/${uid(2)}/household`]: none });
    await edit("Profiles", "Mark");
    expect(within(sheet()).queryByRole("button", { name: "Move…" })).toBeNull();
    await press(sheet(), "Cancel");
    await edit("Profiles", "Joan");
    await press(sheet(), "Move…");
    const d = within(dialog());
    expect(
      [...d.getByLabelText<HTMLSelectElement>("Household").options].map((o) => o.textContent),
    ).toEqual(["Mark"]);
    await press(dialog(), "Move");
    await until(() => !document.querySelector(".scrim"));
    expect(calls.find((c) => c.key === `PUT /accounts/${uid(2)}/household`)?.body).toEqual({
      householdId: uid(2),
    });
  });

  it("Move says which households a profile stays in besides the chosen one", async () => {
    const four = page([home(1, "Ada"), home(2, "Mark", 3), home(3, "Zed", 4), home(4, "Bo", 5)]);
    const notice = async (householdIds: string[]) => {
      await shared({
        "GET /households": four,
        "GET /accounts": page([ada, mark, { ...joan, householdIds }]),
      });
      await edit("Profiles", "Joan");
      await press(sheet(), "Move…");
      return (to: string) => {
        return userEvent
          .selectOptions(within(dialog()).getByLabelText("Household"), to)
          .then(() => dialog().querySelector(".notice")!.textContent);
      };
    };
    let say = await notice([uid(1)]);
    expect(await say("Mark")).toBe("Move Joan to Mark.");
    cleanup();
    say = await notice([uid(1), uid(3), uid(4)]);
    expect(await say("Mark")).toBe("Move Joan to Mark. Joan will remain a member of Zed and Bo.");
    expect(await say("Zed")).toBe("Move Joan to Zed. Joan will remain a member of Bo.");
    cleanup();
    say = await notice([uid(1), uid(2), uid(3), uid(4)]);
    expect(await say("Bo")).toBe("Move Joan to Bo. Joan will remain a member of Mark and Zed.");
    cleanup();
    say = await notice([]);
    expect(await say("Mark")).toBe("Move Joan to Mark.");
  });

  it("Make adult in a kid's Edit warns, asks for an email and shows the join code", async () => {
    await shared({
      [`POST /accounts/${uid(2)}/make-adult`]: {
        account: { ...joan, kind: "adult", pending: true },
        joinCode: code(9, 2),
      },
    });
    await edit("Profiles", "Mark");
    expect(within(sheet()).queryByRole("button", { name: "Make adult…" })).toBeNull();
    await press(sheet(), "Cancel");
    await edit("Profiles", "Joan");
    await press(sheet().querySelector<HTMLElement>(".dangers")!, "Make adult…");
    const d = dialog();
    expect(d.querySelector("h1")?.textContent).toBe("Make Joan an adult?");
    expect(d.textContent).toContain("This can’t be undone.");
    await userEvent.type(within(d).getByLabelText("Email"), "joan@example.test");
    await press(d, "Make adult");
    await screen.findByRole("dialog", { name: "Joan’s account is ready" });
    expect(calls.find((c) => c.key === `POST /accounts/${uid(2)}/make-adult`)?.body).toEqual({
      email: "joan@example.test",
      expiresInDays: 7,
    });
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Join link" }).value).toContain(
      "/join/7KQ4-MNP2",
    );
  });

  it("a profile is last seen when a device last acted as it", async () => {
    const at = (days: number) => new Date(Date.now() - days * 86400e3 - 5000).toISOString();
    await shared({
      "GET /devices": page([
        { ...device, lastSeenAt: at(3) },
        { ...device, id: uid(10), name: "Den", lastSeenAt: at(1), profileId: uid(2) },
      ]),
    });
    const seen = (name: string) => cellsOf(rowOf("Profiles", name))[8];
    expect(seen("Ada")).toBe("3d ago");
    expect(seen("Joan")).toBe("1d ago");
    expect(seen("Mark")).toBe("Never");
    expect(cellsOf(rowOf("Devices", "Den"))[4]).toBe("Joan");
  });

  it("Remove from household in the Edit sheet asks, then takes the profile out of that household only", async () => {
    await shared({ [`DELETE /households/${uid(1)}/members/${uid(2)}`]: none });
    await edit("Profiles", "Joan");
    const adaRow = [...sheet().querySelectorAll<HTMLElement>(".row")].find(
      (r) => r.querySelector("b")?.textContent === "Ada",
    )!;
    await press(adaRow, "Remove from household");
    expect(asked().getByText("Remove Joan from Ada?")).toBeTruthy();
    await answer("Yes");
    await until(() =>
      calls.some((c) => c.key === `DELETE /households/${uid(1)}/members/${uid(2)}`),
    );
    expect(calls.some((c) => c.key === `DELETE /accounts/${uid(2)}`)).toBe(false);
  });

  it("an owner’s Edit sheet lists their own household without Remove", async () => {
    await shared();
    await edit("Profiles", "Mark");
    const rows = [...sheet().querySelectorAll(".row")].filter((r) =>
      ["Ada", "Mark"].includes(r.querySelector("b")?.textContent ?? ""),
    );
    expect(rows.map((r) => r.textContent)).toEqual(["MarkOwner", "AdaRemove from household"]);
  });

  it("Add existing profile puts a joined profile not yet there into the household", async () => {
    const dee = { ...adult, id: uid(4), name: "Dee", pending: true, householdId: undefined };
    await shared({
      "GET /accounts": page([ada, joan, mark, dee]),
      [`PUT /households/${uid(2)}/members/${uid(1)}`]: none,
    });
    await press(rowOf("Households", "Mark"), "Add existing profile…");
    expect(dialog().querySelector("h1")!.textContent).toBe("Add an existing profile to Mark");
    expect(
      [...within(dialog()).getByLabelText<HTMLSelectElement>("Profile").options].map(
        (o) => o.textContent,
      ),
    ).toEqual(["Ada"]);
    await press(dialog(), "Add");
    await until(() => !screen.queryByRole("dialog"));
    expect(calls.some((c) => c.key === `PUT /households/${uid(2)}/members/${uid(1)}`)).toBe(true);
  });
});
