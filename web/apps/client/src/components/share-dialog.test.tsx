// The Share sheet: who a playlist can go to, and the writes each access control makes.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { renderWithSession } from "../playlist-test-support";
import { calls, json, none, page } from "../test-support";
import { ShareDialog } from "./share-dialog";

const P = `/profiles/${uid(1)}`;
const L = uid(20);
const base = `${P}/playlists/${L}`;
const sent = (key: string) => calls.filter((c) => c.key === key).map((c) => c.body);
const cand = (n: number, name: string, extra = {}) => ({
  profileId: uid(n),
  householdId: uid(90),
  name,
  kind: "adult",
  color: "#aa3300",
  ...extra,
});

const routes = (extra = {}) => ({
  [`GET ${P}/share-households`]: page([
    { id: uid(90), name: "Helga's household", profiles: 2 },
    { id: uid(91), name: "Ann's household", profiles: 1 },
  ]),
  [`GET ${base}/household-shares`]: page([{ householdId: uid(91), access: "read" }]),
  [`GET ${base}/shares`]: page([
    { profileId: uid(5), access: "read" },
    { profileId: uid(9), access: "read", name: "Gone", householdId: uid(91), kind: "adult" },
  ]),
  [`GET ${P}/share-candidates`]: page([
    cand(4, "Wren", { householdId: uid(91) }),
    cand(5, "Pip", { kind: "kid" }),
  ]),
  ...extra,
});
const open = (extra = {}, onDone = vi.fn()) => {
  renderWithSession(
    <ShareDialog playlist={{ id: L, name: "Weekend" }} onDone={onDone} />,
    routes(extra),
  );
  return onDone;
};

beforeEach(() => {
  calls.length = 0;
});

describe("the Share sheet", () => {
  it("titles itself over the playlist and lists households then profiles with their access", async () => {
    open();
    const dlg = await screen.findByRole("dialog", { name: "Share" });
    expect(within(dlg).getByText("Weekend")).toBeTruthy();
    const houses = await within(dlg).findByRole("region", { name: "Households" });
    expect(within(houses).getByText("Helga's household").textContent).toBe(
      "Helga's household2 profiles",
    );
    expect(
      (within(houses).getByLabelText("Access for Ann's household") as HTMLSelectElement).value,
    ).toBe("read");
    expect(
      (within(houses).getByLabelText("Access for Helga's household") as HTMLSelectElement).value,
    ).toBe("");
    const people = within(dlg).getByRole("region", { name: "Profiles" });
    // Candidates first, then shares whose profile is no longer a candidate.
    expect(
      within(people)
        .getAllByRole("listitem")
        .map((li) => li.querySelector("b")!.textContent),
    ).toEqual(["WrenAnn's household", "PipHelga's household · Kid", "GoneAnn's household"]);
    expect((within(people).getByLabelText("Access for Pip") as HTMLSelectElement).value).toBe(
      "read",
    );
    expect((within(people).getByLabelText("Access for Gone") as HTMLSelectElement).value).toBe(
      "read",
    );
  });

  it("limits a kid to Not shared and Can view, and offers adults Can edit", async () => {
    open();
    const kid = (await screen.findByLabelText("Access for Pip")) as HTMLSelectElement;
    expect(Array.from(kid.options).map((o) => o.textContent)).toEqual(["Not shared", "Can view"]);
    expect(
      Array.from((screen.getByLabelText("Access for Wren") as HTMLSelectElement).options).map(
        (o) => o.textContent,
      ),
    ).toEqual(["Not shared", "Can view", "Can edit"]);
  });

  it("names a profile's household only when the owner has several", async () => {
    renderWithSession(<ShareDialog playlist={{ id: L, name: "Weekend" }} onDone={vi.fn()} />, {
      ...routes(),
      [`GET ${P}/share-households`]: page([
        { id: uid(90), name: "Helga's household", profiles: 2 },
      ]),
    });
    const pip = await screen.findByLabelText("Access for Pip");
    expect(pip.closest("li")!.querySelector("b")!.textContent).toBe("PipKid");
    expect(
      screen.getByLabelText("Access for Wren").closest("li")!.querySelector("b")!.textContent,
    ).toBe("Wren");
  });

  it("says so when there is no one to share with", async () => {
    renderWithSession(<ShareDialog playlist={{ id: L, name: "Weekend" }} onDone={vi.fn()} />, {
      ...routes(),
      [`GET ${base}/shares`]: page([]),
      [`GET ${P}/share-candidates`]: page([]),
    });
    expect(await screen.findByText("No one else to share with yet.")).toBeTruthy();
  });

  it("shares, changes and stops sharing with a profile and a household, one write each", async () => {
    open({
      [`POST ${base}/shares`]: {},
      [`PUT ${base}/shares/${uid(9)}`]: {},
      [`DELETE ${base}/shares/${uid(5)}`]: none,
      [`POST ${base}/household-shares`]: {},
      [`PUT ${base}/household-shares/${uid(91)}`]: {},
      [`DELETE ${base}/household-shares/${uid(91)}`]: none,
    });
    const u = userEvent.setup();
    await u.selectOptions(await screen.findByLabelText("Access for Wren"), "read");
    await u.selectOptions(screen.getByLabelText("Access for Gone"), "write");
    await u.selectOptions(screen.getByLabelText("Access for Pip"), "");
    await u.selectOptions(screen.getByLabelText("Access for Helga's household"), "write");
    await u.selectOptions(screen.getByLabelText("Access for Ann's household"), "write");
    await u.selectOptions(screen.getByLabelText("Access for Ann's household"), "");
    await waitFor(() => expect(sent(`DELETE ${base}/household-shares/${uid(91)}`).length).toBe(1));
    expect(sent(`POST ${base}/shares`)).toEqual([{ profileId: uid(4), access: "read" }]);
    expect(sent(`PUT ${base}/shares/${uid(9)}`)).toEqual([{ access: "write" }]);
    expect(sent(`DELETE ${base}/shares/${uid(5)}`)).toEqual([undefined]);
    expect(sent(`POST ${base}/household-shares`)).toEqual([
      { householdId: uid(90), access: "write" },
    ]);
    expect(sent(`PUT ${base}/household-shares/${uid(91)}`)).toEqual([{ access: "write" }]);
  });

  it("holds a control still while its write is out", async () => {
    let release: () => void = () => {};
    open({
      [`POST ${base}/shares`]: () => new Promise((r) => (release = () => r({}))),
    });
    const u = userEvent.setup();
    const wren = (await screen.findByLabelText("Access for Wren")) as HTMLSelectElement;
    await u.selectOptions(wren, "read");
    await waitFor(() => expect(wren.disabled).toBe(true));
    expect(screen.getByLabelText("Access for Pip")).toHaveProperty("disabled", false);
    release();
    await waitFor(() => expect(wren.disabled).toBe(false));
    expect(wren.value).toBe("read");
  });

  it("puts the control back and says why when a write fails", async () => {
    open({
      [`PUT ${base}/shares/${uid(9)}`]: () => json({ code: "forbidden", message: "Not now." }, 403),
    });
    const u = userEvent.setup();
    const gone = (await screen.findByLabelText("Access for Gone")) as HTMLSelectElement;
    await u.selectOptions(gone, "write");
    expect((await screen.findByRole("alert")).textContent).toBe("Not now.");
    expect(gone.value).toBe("read");
    expect(gone.disabled).toBe(false);
  });

  it("calls onDone from Done, and from Escape", async () => {
    const onDone = open();
    const u = userEvent.setup();
    await screen.findByLabelText("Access for Wren");
    await u.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledTimes(1);
    await u.keyboard("{Escape}");
    expect(onDone).toHaveBeenCalledTimes(2);
  });
});
