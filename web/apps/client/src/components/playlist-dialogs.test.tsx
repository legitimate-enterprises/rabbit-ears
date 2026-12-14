// The dialogs a playlist is shared, added to and made with, and its Playlists view: the pieces
// the playlist page and the pages that list playlists are built of.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { renderWithSession } from "../playlist-test-support";
import { calls, json, none, page, ts } from "../test-support";
import { AddToPlaylist, AddToStation } from "./add-to-playlist";
import { PlaylistsView } from "./playlist-tiles";

const P = `/profiles/${uid(1)}`;
const list = (id: number, name: string, extra = {}) => ({
  id: uid(id),
  profileId: uid(1),
  access: "owner",
  name,
  kind: "movies",
  itemCount: 1,
  durationMs: 0,
  createdAt: ts,
  modifiedAt: ts,
  ...extra,
});
const sent = (key: string) => calls.filter((c) => c.key === key).map((c) => c.body);
const here = () => screen.getByTestId("here").textContent;

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("Add to playlist", () => {
  const routes = (extra = {}) => ({
    [`GET ${P}/playlists`]: page([
      list(5, "Weekend"),
      list(6, "Theirs", { access: "read" }),
      list(7, "Rules", { smart: true }),
      list(8, "Family", { shared: true, access: "write" }),
    ]),
    [`POST ${P}/playlists/${uid(5)}/entries`]: { id: uid(1) },
    ...extra,
  });

  it("offers the lists the profile edits, badged, and adds the title to the pick", async () => {
    renderWithSession(<AddToPlaylist kind="movies" what={uid(30)} />, routes());
    const u = userEvent.setup();
    await u.click(screen.getByRole("button", { name: "Add to playlist" }));
    const dlg = await screen.findByRole("dialog", { name: "Add to playlist" });
    const choices = await within(dlg).findAllByRole("button", { name: /Weekend|Family/ });
    expect(choices.map((b) => b.textContent)).toEqual(["Weekend", "Family"]);
    // Read-only and smart lists take no entries.
    expect(within(dlg).queryByRole("button", { name: /Theirs|Rules/ })).toBeNull();
    expect(within(choices[1]).getByRole("img", { name: "Shared" })).toBeTruthy();
    expect(document.activeElement).toBe(choices[0]);
    await u.click(choices[0]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(`POST ${P}/playlists/${uid(5)}/entries`)).toEqual([{ itemId: uid(30) }]);
    expect(screen.getByRole("button", { name: "Added to Weekend" })).toBeTruthy();
    expect(calls.find((c) => c.key === `GET ${P}/playlists`)!.query).toContain("kind=movies");
  });

  it("makes a new list and adds to it, naming it as the field says", async () => {
    renderWithSession(
      <AddToPlaylist kind="music" what={uid(30)} />,
      routes({
        [`POST ${P}/playlists`]: list(9, "Road trip", { kind: "music" }),
        [`POST ${P}/playlists/${uid(9)}/entries`]: { id: uid(1) },
      }),
    );
    const u = userEvent.setup();
    await u.click(screen.getByRole("button", { name: "Add to playlist" }));
    const dlg = await screen.findByRole("dialog", { name: "Add to playlist" });
    await u.type(within(dlg).getByLabelText("New playlist"), "  Road trip ");
    await u.click(within(dlg).getByRole("button", { name: "Create and add" }));
    expect(await screen.findByRole("button", { name: "Added to Road trip" })).toBeTruthy();
    expect(sent(`POST ${P}/playlists`)).toEqual([{ name: "Road trip", kind: "music" }]);
    expect(sent(`POST ${P}/playlists/${uid(9)}/entries`)).toEqual([{ itemId: uid(30) }]);
  });

  it("adds a collection as one entry, and many titles in one request", async () => {
    const { unmount } = renderWithSession(
      <AddToPlaylist kind="movies" what={{ collectionId: uid(40) }} />,
      routes(),
    );
    const u = userEvent.setup();
    await u.click(screen.getByRole("button", { name: "Add to playlist" }));
    await u.click(await screen.findByRole("button", { name: "Weekend" }));
    await waitFor(() => expect(sent(`POST ${P}/playlists/${uid(5)}/entries`).length).toBe(1));
    expect(sent(`POST ${P}/playlists/${uid(5)}/entries`)[0]).toEqual({ collectionId: uid(40) });
    unmount();
    calls.length = 0;
    renderWithSession(
      <AddToPlaylist kind="movies" ids={() => [uid(1), uid(2)]} />,
      routes({ [`POST ${P}/playlists/${uid(5)}/entries/batch`]: none }),
    );
    await u.click(screen.getByRole("button", { name: "Add to playlist" }));
    await u.click(await screen.findByRole("button", { name: "Weekend" }));
    await waitFor(() => expect(sent(`POST ${P}/playlists/${uid(5)}/entries/batch`).length).toBe(1));
    expect(sent(`POST ${P}/playlists/${uid(5)}/entries/batch`)[0]).toEqual({
      entries: [{ itemId: uid(1) }, { itemId: uid(2) }],
    });
  });

  it("sends the edition the page chose, and asks which when a title has several", async () => {
    const editions = [
      { id: uid(51), name: "Standard", isDefault: true, copies: [], runtimeMs: 60_000 },
      { id: uid(52), name: "Extended", isDefault: false, copies: [], runtimeMs: 120_000 },
    ];
    let first = true;
    renderWithSession(
      <AddToPlaylist kind="movies" what={uid(30)} />,
      routes({
        [`POST ${P}/playlists/${uid(5)}/entries`]: (b: { editionId?: string }) =>
          b.editionId
            ? { id: uid(1) }
            : first
              ? ((first = false),
                json(
                  {
                    code: "invalid",
                    message: "x",
                    fields: [{ field: "editionId", message: "Choose an edition." }],
                  },
                  400,
                ))
              : { id: uid(1) },
        ["GET /items/" + uid(30)]: { id: uid(30), kind: "movie", editions },
      }),
    );
    const u = userEvent.setup();
    await u.click(screen.getByRole("button", { name: "Add to playlist" }));
    await u.click(await screen.findByRole("button", { name: "Weekend" }));
    const which = await screen.findByRole("dialog", { name: "Which edition?" });
    await u.click(within(which).getByRole("button", { name: /Extended/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(`POST ${P}/playlists/${uid(5)}/entries`)).toEqual([
      { itemId: uid(30) },
      { itemId: uid(30), editionId: uid(52) },
    ]);
  });

  it("keeps the dialog open, without an error line, when the edition question is cancelled", async () => {
    renderWithSession(
      <AddToPlaylist kind="movies" what={uid(30)} />,
      routes({
        [`POST ${P}/playlists/${uid(5)}/entries`]: () =>
          json(
            { code: "invalid", message: "x", fields: [{ field: "editionId", message: "Choose." }] },
            400,
          ),
        ["GET /items/" + uid(30)]: {
          id: uid(30),
          kind: "movie",
          editions: [{ id: uid(51), name: "Standard", isDefault: true, copies: [] }],
        },
      }),
    );
    const u = userEvent.setup();
    await u.click(screen.getByRole("button", { name: "Add to playlist" }));
    await u.click(await screen.findByRole("button", { name: "Weekend" }));
    await u.click(
      within(await screen.findByRole("dialog", { name: "Which edition?" })).getByRole("button", {
        name: "Cancel",
      }),
    );
    const dlg = await screen.findByRole("dialog", { name: "Add to playlist" });
    expect(within(dlg).queryByRole("alert", { hidden: false })).toBeNull();
    expect(screen.queryByRole("button", { name: /Added to/ })).toBeNull();
  });

  it("shows the server's refusal in the dialog and adds nothing", async () => {
    renderWithSession(
      <AddToPlaylist kind="movies" what={uid(30)} />,
      routes({
        [`POST ${P}/playlists/${uid(5)}/entries`]: () =>
          json({ code: "forbidden", message: "Not yours." }, 403),
      }),
    );
    const u = userEvent.setup();
    await u.click(screen.getByRole("button", { name: "Add to playlist" }));
    await u.click(await screen.findByRole("button", { name: "Weekend" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Not yours.");
    expect(screen.getByRole("dialog", { name: "Add to playlist" })).toBeTruthy();
  });

  it("is a row of a More menu when asked, and nothing for a kid", async () => {
    const { unmount } = renderWithSession(
      <AddToPlaylist kind="movies" what={uid(30)} as="menu" />,
      routes(),
    );
    expect(screen.getByRole("menuitem", { name: "Add to playlist" })).toBeTruthy();
    unmount();
    renderWithSession(<AddToPlaylist kind="movies" what={uid(30)} />, routes(), { kid: true });
    expect(screen.queryByRole("button", { name: "Add to playlist" })).toBeNull();
  });
});

describe("Add to station", () => {
  const stations = (extra = {}) => ({
    "GET /stations": page([
      { id: uid(4), name: "Mine", kind: "music", mine: true, playlistId: uid(40) },
      { id: uid(5), name: "Theirs", kind: "music", mine: false, playlistId: uid(41) },
      {
        id: uid(6),
        name: "Smart one",
        kind: "music",
        mine: true,
        smart: true,
        playlistId: uid(42),
      },
    ]),
    [`POST ${P}/playlists/${uid(40)}/entries`]: { id: uid(1) },
    [`POST /stations/${uid(4)}/reschedule`]: none,
    ...extra,
  });

  it("offers only the adult's own plain stations, then asks Reschedule now?, and Later leaves the schedule", async () => {
    renderWithSession(<AddToStation kind="music" what={uid(30)} />, stations());
    const u = userEvent.setup();
    await u.click(screen.getByRole("button", { name: "Add to station" }));
    const dlg = await screen.findByRole("dialog", { name: "Add to station" });
    const choices = await within(dlg).findAllByRole("button", { name: /Mine|Theirs|Smart one/ });
    expect(choices.map((b) => b.textContent)).toEqual(["Mine"]);
    await u.click(choices[0]);
    const ask = await screen.findByRole("dialog", { name: "Reschedule now?" });
    await u.click(within(ask).getByRole("button", { name: "Later" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(`POST ${P}/playlists/${uid(40)}/entries`)).toEqual([{ itemId: uid(30) }]);
    expect(calls.some((c) => c.key.endsWith("/reschedule"))).toBe(false);
    expect(calls.find((c) => c.key === "GET /stations")!.query).toContain("kind=music");
  });

  it("reschedules at once on Now", async () => {
    renderWithSession(<AddToStation kind="music" what={uid(30)} />, stations());
    const u = userEvent.setup();
    await u.click(screen.getByRole("button", { name: "Add to station" }));
    await u.click(await screen.findByRole("button", { name: "Mine" }));
    await u.click(
      within(await screen.findByRole("dialog", { name: "Reschedule now?" })).getByRole("button", {
        name: "Now",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.some((c) => c.key === `POST /stations/${uid(4)}/reschedule`)).toBe(true);
  });

  it("makes a station playing from a playlist, and asks nothing of its empty schedule", async () => {
    renderWithSession(
      <AddToStation kind="music" what={uid(30)} />,
      stations({
        "POST /stations": {
          id: uid(8),
          name: "New one",
          kind: "music",
          mine: true,
          playlistId: uid(48),
        },
        [`POST ${P}/playlists/${uid(48)}/entries`]: { id: uid(1) },
      }),
    );
    const u = userEvent.setup();
    await u.click(screen.getByRole("button", { name: "Add to station" }));
    await u.type(await screen.findByLabelText("New station"), "New one");
    await u.click(screen.getByRole("button", { name: "Create and add" }));
    expect(await screen.findByRole("button", { name: "Added to New one" })).toBeTruthy();
    expect(sent("POST /stations")).toEqual([{ name: "New one", kind: "music", order: "playlist" }]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("the Playlists view", () => {
  const tiles = (extra = {}) => ({
    [`GET ${P}/playlists`]: page([
      list(5, "Weekend", { kind: "movies", itemCount: 2 }),
      list(6, "From Wren", { access: "read", ownerName: "Wren", shared: true, smart: true }),
    ]),
    ...extra,
  });

  it("lists tiles with counts, who shared them and their Shared and Smart marks, Shared first", async () => {
    renderWithSession(<PlaylistsView kind="movies" />, tiles());
    const grid = await screen.findByRole("region", { name: "Playlists" });
    const [mine, theirs] = within(grid).getAllByRole("link");
    expect(mine.getAttribute("href")).toBe(`/playlist/${uid(5)}`);
    expect(mine.textContent).toBe("Weekend2 movies");
    expect(within(mine).queryByRole("img", { name: "Shared" })).toBeNull();
    expect(theirs.textContent).toBe("From Wren1 movieShared by Wren");
    expect(
      within(theirs)
        .getAllByRole("img")
        .map((i) => i.getAttribute("aria-label")),
    ).toEqual(["Shared", "Smart Playlist"]);
    expect(calls.find((c) => c.key === `GET ${P}/playlists`)!.query).toContain("kind=movies");
  });

  it("says so when there are none, and gives a kid no New playlist", async () => {
    renderWithSession(
      <PlaylistsView kind="movies" />,
      { [`GET /profiles/${uid(2)}/playlists`]: page([]) },
      { kid: true },
    );
    expect(await screen.findByText("No playlists yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New playlist" })).toBeNull();
  });

  it("creates a plain playlist and opens it", async () => {
    renderWithSession(
      <PlaylistsView kind="tv" />,
      tiles({ [`POST ${P}/playlists`]: list(9, "Plain one", { kind: "tv" }) }),
    );
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "New playlist" }));
    const named = screen.getByRole("dialog", { name: "New playlist" });
    await u.type(within(named).getByLabelText("Name"), "Plain one");
    expect((within(named).getByRole("switch", { name: "Smart" }) as HTMLInputElement).checked).toBe(
      false,
    );
    await u.click(within(named).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(here()).toBe(`/playlist/${uid(9)}`));
    expect(sent(`POST ${P}/playlists`)).toEqual([{ name: "Plain one", kind: "tv" }]);
  });

  it("keeps the naming dialog open on a refusal", async () => {
    renderWithSession(
      <PlaylistsView kind="movies" />,
      tiles({ [`POST ${P}/playlists`]: () => json({ code: "conflict", message: "Taken." }, 409) }),
    );
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "New playlist" }));
    const named = screen.getByRole("dialog");
    await u.type(within(named).getByLabelText("Name"), "Weekend");
    await u.click(within(named).getByRole("button", { name: "Create" }));
    expect((await within(named).findByRole("alert")).textContent).toBe("Taken.");
  });

  it("opens the rule editor for a Smart one, then makes it with its rules and opens it", async () => {
    renderWithSession(
      <PlaylistsView kind="movies" />,
      tiles({
        [`POST ${P}/playlists`]: list(9, "Only one", { smart: true }),
        [`PUT ${P}/playlists/${uid(9)}/rules`]: {},
      }),
    );
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "New playlist" }));
    const named = screen.getByRole("dialog", { name: "New playlist" });
    await u.type(within(named).getByLabelText("Name"), "Only one");
    await u.tab();
    const toggle = within(named).getByRole("switch", { name: "Smart" });
    expect(document.activeElement).toBe(toggle);
    await u.keyboard(" ");
    expect((toggle as HTMLInputElement).checked).toBe(true);
    await u.click(within(named).getByRole("button", { name: "Create" }));
    const sheet = await screen.findByRole("dialog", { name: "New smart playlist" });
    expect(screen.queryByRole("dialog", { name: "New playlist" })).toBeNull();
    expect(within(sheet).queryByLabelText("Name")).toBeNull();
    await u.type(within(sheet).getByLabelText("Value"), "Dune");
    await u.click(within(sheet).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(here()).toBe(`/playlist/${uid(9)}`));
    expect(sent(`POST ${P}/playlists`)).toEqual([{ name: "Only one", kind: "movies" }]);
    expect(sent(`PUT ${P}/playlists/${uid(9)}/rules`)).toEqual([
      {
        match: "all",
        groups: [{ match: "all", conditions: [{ field: "title", operator: "is", text: "Dune" }] }],
        order: { descending: false },
      },
    ]);
  });

  it("deletes the playlist it made when its rules are refused, and says why", async () => {
    renderWithSession(
      <PlaylistsView kind="movies" />,
      tiles({
        [`POST ${P}/playlists`]: list(9, "Only one", { smart: true }),
        [`PUT ${P}/playlists/${uid(9)}/rules`]: () =>
          json(
            {
              code: "invalid",
              message: "bad",
              fields: [{ field: "groups.0.conditions.0.text", message: "Too long." }],
            },
            400,
          ),
        [`DELETE ${P}/playlists/${uid(9)}`]: none,
      }),
    );
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "New playlist" }));
    await u.type(screen.getByLabelText("Name"), "Only one");
    await u.click(screen.getByRole("switch", { name: "Smart" }));
    await u.click(screen.getByRole("button", { name: "Create" }));
    const sheet = await screen.findByRole("dialog", { name: "New smart playlist" });
    await u.type(within(sheet).getByLabelText("Value"), "Dune");
    await u.click(within(sheet).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent(`DELETE ${P}/playlists/${uid(9)}`).length).toBe(1));
    expect((await within(sheet).findAllByRole("alert")).map((a) => a.textContent)).toContain(
      "Too long.",
    );
    expect(here()).toBe("/");
  });
});
