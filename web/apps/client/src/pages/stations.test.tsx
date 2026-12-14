// The Stations page, a station's page and its editor, against a mocked API.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { localDate } from "@rabbit-ears/core/stations";
import { uid } from "@rabbit-ears/core/uid";
import {
  later,
  onNow,
  playlist,
  program,
  song,
  songProgram,
  station,
} from "../stations/test-fixtures";
import { calls, json, me, none, page, renderApp, shell } from "../test-support";

const PL = `/profiles/${uid(1)}/playlists/${uid(9)}`;
const text = (els: Iterable<Element>) => [...els].map((e) => e.textContent);

// The playlist's own list and rules editor, which their own tests cover, as what the page hands them.
vi.mock("../components/entry-list", () => ({
  useEntryEdits: (_id: string, changed: () => void) => ({ remove: async () => changed() }),
  EntryList: (p: { playlistId: string; canEdit: boolean; edits: { remove(): Promise<void> } }) => (
    <>
      <p>contents of {p.playlistId}</p>
      <p>{p.canEdit ? "editable" : "read only"}</p>
      <button type="button" onClick={() => void p.edits.remove()}>
        edit
      </button>
    </>
  ),
}));
vi.mock("../components/rule-editor", () => ({
  RuleEditor: (p: {
    heading: string;
    rules?: unknown;
    save: (d: unknown) => Promise<unknown>;
    onClose: () => void;
  }) => (
    <div role="dialog" aria-label={p.heading}>
      <span>{p.rules ? "has rules" : "no rules"}</span>
      <button
        type="button"
        onClick={() => void p.save({ rules: { match: "all", groups: [] } }).then(p.onClose)}
      >
        save rules
      </button>
    </div>
  ),
}));

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("Stations", () => {
  const stations = [
    station(4, "The Big Screen"),
    station(6, "Small Wonders", {
      onAir: {
        status: "between_programs",
        next: program(32, "Moon Pie", later(30)),
        upNext: [program(32, "Moon Pie", later(30))],
      },
    }),
    station(7, "Creature Double", { onAir: { status: "off_schedule", upNext: [] } }),
    station(5, "Kitchen Radio", {
      kind: "music",
      smart: true,
      onAir: onNow(
        songProgram(40, "Paper Lanterns", later(-1)),
        songProgram(41, "Slow Tide", later(2)),
      ),
    }),
  ];

  it("draws a section per kind: 16:9 tiles from what is on, square ones for music", async () => {
    renderApp("/stations", shell({ "GET /stations": page(stations) }));
    expect(await screen.findByRole("region", { name: "Movies" }, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Stations" }).className).toBe("hidden");
    expect(text(document.querySelectorAll("h2.sec"))).toEqual(["Movies", "Music"]);
    const movies = within(screen.getByRole("region", { name: "Movies" }));
    expect(text(movies.getAllByRole("link").map((l) => l.querySelector("b")!))).toEqual([
      "The Big Screen",
      "Small Wonders",
      "Creature Double",
    ]);
    const tiles = movies.getAllByRole("link");
    expect(tiles[0].getAttribute("href")).toBe(`/station/${uid(4)}`);
    expect(tiles[0].querySelector(".art")!.getAttribute("data-art")).toBe(
      `/api/v2/artwork/w1280/${uid(30)}.jpg`,
    );
    expect(text(tiles[0].querySelectorAll(".sub"))[0]).toBe("On now: The Lantern Keeper");
    expect(tiles[1].querySelector(".art")!.getAttribute("data-art")).toBe(
      `/api/v2/artwork/w1280/${uid(32)}.jpg`,
    );
    expect(text(tiles[1].querySelectorAll(".sub"))[0]).toMatch(/^Next up at .+: Moon Pie$/);
    // Nothing on or next: the station's own tile, carrying its name.
    expect(tiles[2].querySelector(".art")!.hasAttribute("data-art")).toBe(false);
    expect(tiles[2].querySelector(".art")!.textContent).toBe("Creature Double");
    expect(movies.queryAllByRole("img", { name: "Smart Playlist", hidden: true })).toHaveLength(0);

    const music = within(screen.getByRole("region", { name: "Music" }));
    const radio = music.getByRole("link");
    expect(radio.className).toBe("poster");
    expect(radio.querySelector(".art.sq")!.getAttribute("data-art")).toBe(
      `/api/v2/artwork/w500/${uid(5)}.jpg`,
    );
    expect(text(radio.querySelectorAll(".sub"))).toEqual([
      "On now: Paper Lanterns",
      "Next: Slow Tide",
    ]);
    expect(music.getByRole("img", { name: "Smart Playlist", hidden: true })).toBeTruthy();
    expect(calls.find((c) => c.key === "GET /stations")!.query).not.toContain("kind=");
  });

  it("says when there are none", async () => {
    renderApp("/stations", shell({ "GET /stations": page([]) }));
    expect(await screen.findByText("No stations yet.")).toBeTruthy();
  });
});

describe("Station page", () => {
  const lantern = program(30, "The Lantern Keeper", later(-30));
  const routes = (extra: Record<string, unknown> = {}, over: Record<string, unknown> = {}) =>
    shell({
      [`GET /stations/${uid(4)}`]: station(4, "The Big Screen", {
        onAir: onNow(lantern),
        ...extra,
      }),
      [`GET /stations/${uid(4)}/schedule`]: page([
        program(29, "Northbound", later(-120), later(-30)),
        lantern,
        program(31, "Salt and Ember", later(40)),
      ]),
      [`GET ${PL}`]: playlist(9, "Movie night"),
      ...over,
    });

  it("shows type, rating, visibility, Tune in and today's schedule, and Edit for its owner", async () => {
    renderApp(`/station/${uid(4)}`, routes());
    expect(await screen.findByRole("heading", { level: 1, name: "The Big Screen" })).toBeTruthy();
    expect(text(document.querySelectorAll(".info .meta > *"))).toEqual([
      "Movies station",
      "None",
      "Household",
    ]);
    expect(screen.getByRole("link", { name: "Tune in" }).getAttribute("href")).toBe(
      `/tune/${uid(4)}`,
    );
    expect(screen.getByRole("link", { name: "Edit station" }).getAttribute("href")).toBe(
      `/station-edit/${uid(4)}`,
    );
    expect(document.querySelector("main a.back")!.getAttribute("href")).toBe(
      "/movies?view=stations",
    );
    expect(calls.find((c) => c.key === `GET /stations/${uid(4)}/schedule`)!.query).toContain(
      `date=${localDate()}`,
    );
    const rows = within(screen.getByRole("region", { name: "Today" })).getAllByRole("listitem");
    expect(rows.map((li) => li.querySelector("b")!.textContent)).toEqual([
      "Northbound",
      "The Lantern Keeper",
      "Salt and Ember",
    ]);
    expect(rows[1].getAttribute("aria-current")).toBe("true");
    expect(rows[1].textContent).toContain("On now");
    expect(rows[0].hasAttribute("aria-current")).toBe(false);
    expect(document.querySelector(".info .sub")!.textContent).toMatch(
      /^On now: The Lantern Keeper/,
    );
  });

  it("lists a music station's day from now, a page at a time", async () => {
    const now = songProgram(40, "Paper Lanterns", later(-1));
    const next = songProgram(41, "Slow Tide", later(2));
    const opened = Date.now();
    renderApp(
      `/station/${uid(5)}`,
      shell({
        [`GET /stations/${uid(5)}`]: station(5, "Kitchen Radio", {
          kind: "music",
          onAir: onNow(now, next),
        }),
        [`GET /stations/${uid(5)}/schedule`]: (_: unknown, u: URL) =>
          u.searchParams.get("offset") === "0"
            ? { items: [now, next], nextOffset: 2 }
            : page([songProgram(42, "Harbor Lights", later(5))]),
        [`GET ${PL}`]: playlist(9, "Kitchen Radio", "music"),
      }),
    );
    expect(await screen.findByRole("heading", { level: 1, name: "Kitchen Radio" })).toBeTruthy();
    expect(document.querySelector(".info .sub")!.textContent).toBe(
      "On now: Paper Lanterns · Next: Slow Tide",
    );
    expect(document.querySelector(".art.sq240")).toBeTruthy();
    const today = await screen.findByRole("region", { name: "Today" });
    const asked = new URLSearchParams(
      calls.find((c) => c.key === `GET /stations/${uid(5)}/schedule`)!.query,
    );
    expect(asked.get("date")).toBe(localDate());
    expect(Math.abs(Date.parse(asked.get("since")!) - opened)).toBeLessThan(60_000);
    const rows = () =>
      within(today)
        .getAllByRole("listitem")
        .map((li) => li.querySelector("b")!.textContent);
    expect(rows()).toEqual(["Paper Lanterns", "Slow Tide"]);
    expect(within(today).getAllByRole("listitem")[0].getAttribute("aria-current")).toBe("true");
    // A hidden button has no accessible name to find it by.
    const more = () => today.querySelector<HTMLButtonElement>("button.more")!;
    expect(more().hidden).toBe(false);
    await userEvent.setup().click(within(today).getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(rows()).toEqual(["Paper Lanterns", "Slow Tide", "Harbor Lights"]));
    expect(more().hidden).toBe(true);
  });

  it("names the videos of a YouTube station's schedule by their titles", async () => {
    const clip = (id: number, title: string, startsAt: string) => ({
      itemId: uid(id),
      editionId: uid(id * 10),
      kind: "video",
      startsAt,
      endsAt: later(60),
      durationMs: 3_600_000,
      video: { id: uid(id), title, channelId: uid(40), channelTitle: "W", watched: false },
    });
    renderApp(
      `/station/${uid(8)}`,
      shell({
        [`GET /stations/${uid(8)}`]: station(8, "Shop TV", { kind: "youtube", mine: false }),
        [`GET /stations/${uid(8)}/schedule`]: page([clip(60, "Dishwasher", later(-10))]),
      }),
    );
    expect(await screen.findByText("Dishwasher")).toBeTruthy();
    expect(document.querySelector(".info .meta")!.textContent).toContain("YouTube station");
  });

  it("shows the rating and offers no Edit, contents or rules to another adult of the household", async () => {
    renderApp(`/station/${uid(4)}`, routes({ rating: "PG-13", mine: false }));
    expect(await screen.findByRole("heading", { level: 1, name: "The Big Screen" })).toBeTruthy();
    expect(text(document.querySelectorAll(".info .meta > *"))).toEqual([
      "Movies station",
      "PG-13",
      "Household",
    ]);
    expect(screen.queryByRole("link", { name: "Edit station" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Contents" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Set image" })).toBeNull();
    expect(calls.some((c) => c.key.includes("/playlists/"))).toBe(false);
  });

  it("hands its owner the playlist's contents, editable as the playlist allows", async () => {
    renderApp(`/station/${uid(4)}`, routes());
    expect(await screen.findByText(`contents of ${uid(9)}`)).toBeTruthy();
    expect(screen.getByRole("region", { name: "Contents" })).toBeTruthy();
    expect(screen.getByText("editable")).toBeTruthy();
  });

  it("shows a smart station's contents as read only", async () => {
    renderApp(
      `/station/${uid(4)}`,
      routes({ smart: true }, { [`GET ${PL}`]: playlist(9, "Rules", "movies", { smart: true }) }),
    );
    expect(await screen.findByText("read only")).toBeTruthy();
  });

  it("asks to reschedule after the owner edits the contents, and reads the station again on an answer", async () => {
    renderApp(`/station/${uid(4)}`, routes({}, { [`POST /stations/${uid(4)}/reschedule`]: none }));
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "edit" }));
    const dlg = await screen.findByRole("dialog", { name: "Reschedule now?" });
    calls.length = 0;
    await u.click(within(dlg).getByRole("button", { name: "Now" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.map((c) => c.key)).toContain(`POST /stations/${uid(4)}/reschedule`);
    await waitFor(() => expect(calls.map((c) => c.key)).toContain(`GET /stations/${uid(4)}`));
  });

  describe("rules", () => {
    const rules = {
      match: "all",
      groups: [{ match: "all", conditions: [{ field: "genre", operator: "is", text: "Horror" }] }],
    };
    it("lets its owner hand what it plays to rules, after saying what that replaces", async () => {
      renderApp(
        `/station/${uid(4)}`,
        routes({}, { [`PUT ${PL}/rules`]: rules, [`POST /stations/${uid(4)}/reschedule`]: none }),
      );
      const u = userEvent.setup();
      expect(screen.queryByRole("button", { name: "Edit rules…" })).toBeNull();
      await u.click(await screen.findByRole("button", { name: "Use rules…" }));
      let dlg = screen.getByRole("dialog");
      expect(dlg.textContent).toContain(
        "Replaces this station’s titles with those the rules match.",
      );
      await u.click(within(dlg).getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      await u.click(screen.getByRole("button", { name: "Use rules…" }));
      await u.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Continue" }));
      dlg = screen.getByRole("dialog", { name: "Station rules" });
      expect(within(dlg).getByText("no rules")).toBeTruthy();
      await u.click(within(dlg).getByRole("button", { name: "save rules" }));
      expect(await screen.findByRole("dialog", { name: "Reschedule now?" })).toBeTruthy();
      expect(calls.find((c) => c.key === `PUT ${PL}/rules`)!.body).toEqual({
        match: "all",
        groups: [],
      });
    });

    it("offers a smart station's owner Edit rules…, with the rules it has", async () => {
      renderApp(
        `/station/${uid(4)}`,
        routes(
          { smart: true },
          {
            [`GET ${PL}`]: playlist(9, "Rules", "movies", { smart: true }),
            [`GET ${PL}/rules`]: rules,
          },
        ),
      );
      const u = userEvent.setup();
      expect(await screen.findByRole("button", { name: "Edit rules…" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Use rules…" })).toBeNull();
      await u.click(screen.getByRole("button", { name: "Edit rules…" }));
      expect(within(await screen.findByRole("dialog")).getByText("has rules")).toBeTruthy();
    });

    it("offers none to an owner who only edits a playlist shared with them", async () => {
      renderApp(
        `/station/${uid(4)}`,
        routes({}, { [`GET ${PL}`]: playlist(9, "Shared", "movies", { access: "write" }) }),
      );
      await screen.findByRole("heading", { level: 1, name: "The Big Screen" });
      expect(screen.queryByRole("button", { name: /rules/ })).toBeNull();
    });
  });

  it("sets and removes the owner’s image for the station", async () => {
    let image: string | undefined;
    renderApp(
      `/station/${uid(4)}`,
      shell({
        [`GET /stations/${uid(4)}`]: () => station(4, "The Big Screen", { imageUrl: image }),
        [`GET /stations/${uid(4)}/schedule`]: page([]),
        [`GET ${PL}`]: playlist(9, "Movie night"),
        [`GET ${PL}/entries`]: page([
          {
            id: uid(1),
            playlistId: uid(9),
            position: 0,
            kind: "movie",
            itemId: uid(30),
            item: { ...program(30, "Lantern", later(1)).item, parsedTitle: "Lantern" },
          },
        ]),
        [`PUT /stations/${uid(4)}/image`]: () => {
          image = "/api/v2/artwork/x.jpg";
          return { ...station(4, "The Big Screen"), imageUrl: image };
        },
        [`DELETE /stations/${uid(4)}/image`]: () => {
          image = undefined;
          return none();
        },
      }),
    );
    const u = userEvent.setup();
    expect(screen.queryByRole("button", { name: "Remove image" })).toBeNull();
    await u.click(await screen.findByRole("button", { name: "Set image" }));
    const dlg = await screen.findByRole("dialog", { name: "Set image" });
    const pick = await within(dlg).findByRole("listitem", { name: "Lantern, backdrop" });
    expect(
      within(dlg)
        .getAllByRole("listitem")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Lantern, poster", "Lantern, backdrop"]);
    await u.click(pick);
    expect(calls.find((c) => c.key === `PUT /stations/${uid(4)}/image`)!.body).toEqual({
      itemId: uid(30),
      kind: "backdrop",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await u.click(await screen.findByRole("button", { name: "Remove image" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove image" })).toBeNull());
    expect(calls.map((c) => c.key)).toContain(`DELETE /stations/${uid(4)}/image`);
  });

  it("keeps the dialog open and says why when the server refuses the image link", async () => {
    renderApp(
      `/station/${uid(4)}`,
      shell({
        [`GET /stations/${uid(4)}`]: station(4, "The Big Screen"),
        [`GET /stations/${uid(4)}/schedule`]: page([]),
        [`GET ${PL}`]: playlist(9, "Movie night"),
        [`GET ${PL}/entries`]: page([]),
        [`PUT /stations/${uid(4)}/image`]: json(
          { code: "bad_request", message: "not an image" },
          400,
        ),
      }),
    );
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "Set image" }));
    const dlg = await screen.findByRole("dialog", { name: "Set image" });
    expect(await within(dlg).findByText("Nothing in it has artwork to pick.")).toBeTruthy();
    await u.type(within(dlg).getByLabelText("Paste an image link"), "https://x.test/a.png");
    await u.click(within(dlg).getByRole("button", { name: "Use link" }));
    expect((await within(dlg).findByRole("alert")).textContent).toBe("not an image");
    expect(calls.find((c) => c.key === `PUT /stations/${uid(4)}/image`)!.body).toEqual({
      url: "https://x.test/a.png",
    });
  });
});

describe("Station editor", () => {
  const server = station(8, "Westerns", { visibility: "server", rating: "PG-13" });

  it("makes a station of its own: name, kind chosen once, order, visibility and schedule", async () => {
    renderApp(
      "/station-new?kind=movies",
      shell({
        "POST /stations": station(8, "Creature Double", { kind: "tv" }),
        [`GET /stations/${uid(8)}`]: station(8, "Creature Double", { kind: "tv" }),
        [`GET /stations/${uid(8)}/schedule`]: page([]),
        [`GET /profiles/${uid(1)}/playlists/${uid(9)}`]: playlist(9, "Creature Double"),
      }),
    );
    const u = userEvent.setup();
    const kind = await screen.findByLabelText("Kind");
    expect(screen.getByRole("heading", { name: "New station" })).toBeTruthy();
    expect(kind).toHaveProperty("value", "movies");
    expect(text((kind as HTMLSelectElement).options)).toEqual(["Movies", "TV", "Music", "YouTube"]);
    expect(text((screen.getByLabelText("Order") as HTMLSelectElement).options)).toEqual([
      "In order",
      "Shuffled",
    ]);
    expect(screen.queryByText("Rating")).toBeNull();
    await u.selectOptions(kind, "tv");
    expect(screen.getByLabelText("Timing")).toHaveProperty("value", "half_hour");
    await u.type(screen.getByLabelText("Name"), "Creature Double");
    await u.selectOptions(screen.getByLabelText("Order"), "random");
    await u.click(screen.getByRole("radio", { name: /Chosen days and times/ }));
    await u.click(screen.getByRole("button", { name: "Fri" }));
    await u.click(screen.getByRole("button", { name: "Sat" }));
    await u.click(screen.getByRole("button", { name: "Add a time range" }));
    await u.type(screen.getByLabelText("From"), "22:00");
    await u.type(screen.getByLabelText("To"), "02:00");
    await u.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(location.pathname).toBe(`/station/${uid(8)}`));
    expect(calls.find((c) => c.key === "POST /stations")!.body).toEqual({
      name: "Creature Double",
      kind: "tv",
      order: "random",
      visibility: "private",
      timing: "half_hour",
      days: ["friday", "saturday"],
      times: [{ from: "22:00", to: "02:00" }],
    });
  });

  it("keeps a timing the person picked when the kind changes after it", async () => {
    renderApp("/station-new?kind=movies", shell());
    const u = userEvent.setup();
    await u.selectOptions(await screen.findByLabelText("Timing"), "continuous");
    await u.selectOptions(screen.getByLabelText("Kind"), "tv");
    expect(screen.getByLabelText("Timing")).toHaveProperty("value", "continuous");
  });

  it("starts a YouTube station continuous, as a music one is", async () => {
    renderApp("/station-new?kind=youtube", shell());
    expect(await screen.findByLabelText("Kind")).toHaveProperty("value", "youtube");
    expect(screen.getByLabelText("Timing")).toHaveProperty("value", "continuous");
  });

  it("removes a time range and drops a blank one from what it sends", async () => {
    renderApp(
      "/station-new?kind=movies",
      shell({ "POST /stations": json({ code: "x", message: "stop" }, 500) }),
    );
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText("Name"), "X");
    await u.click(screen.getByRole("radio", { name: /Chosen days and times/ }));
    await u.click(screen.getByRole("button", { name: "Add a time range" }));
    await u.click(screen.getByRole("button", { name: "Add a time range" }));
    expect(screen.getAllByLabelText("From")).toHaveLength(2);
    await u.click(screen.getAllByRole("button", { name: "Remove time range" })[1]);
    expect(screen.getAllByLabelText("From")).toHaveLength(1);
    await u.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert", { name: "" })).textContent).toBe("stop");
    expect(calls.find((c) => c.key === "POST /stations")!.body).toMatchObject({ times: [] });
  });

  it("shows a 400's field errors on their fields, and the rest in the form's line", async () => {
    renderApp(
      "/station-new?kind=movies",
      shell({
        "POST /stations": json(
          {
            code: "bad_request",
            message: "invalid",
            fields: [
              { field: "kind", message: "must be movies, tv or music" },
              { field: "times[0].to", message: "must be HH:MM" },
              { field: "playlist", message: "is gone" },
            ],
          },
          400,
        ),
      }),
    );
    const u = userEvent.setup();
    await u.type(await screen.findByLabelText("Name"), "X");
    await u.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(document.querySelector("[data-for=kind]")!.textContent).toBe(
        "must be movies, tv or music",
      ),
    );
    expect(document.querySelector("[data-for=times]")!.textContent).toBe("must be HH:MM");
    expect(document.querySelector("[data-for=name]")!.hasAttribute("hidden")).toBe(true);
    expect(screen.getByText("playlist: is gone")).toBeTruthy();
  });

  it("edits a server station without its visibility, asks to reschedule and deletes on confirmation", async () => {
    renderApp(
      `/station-edit/${uid(8)}`,
      shell({
        [`GET /stations/${uid(8)}`]: server,
        [`PUT /stations/${uid(8)}`]: server,
        [`POST /stations/${uid(8)}/reschedule`]: server,
        [`DELETE /stations/${uid(8)}`]: none,
        [`GET /stations/${uid(8)}/schedule`]: page([]),
        [`GET /profiles/${uid(1)}/playlists/${uid(9)}`]: playlist(9, "Westerns"),
        "GET /stations": page([]),
      }),
    );
    const u = userEvent.setup();
    expect(await screen.findByRole("heading", { name: "Edit station" })).toBeTruthy();
    expect(screen.getByLabelText("Visibility")).toHaveProperty("readOnly", true);
    expect(screen.getByLabelText("Visibility")).toHaveProperty("value", "Server");
    expect(screen.getByText("Recalculated daily", { exact: false })).toBeTruthy();
    expect(document.querySelector(".rating .tag")!.textContent).toBe("PG-13");
    expect(screen.queryByLabelText("Kind")).toBeNull();
    await u.selectOptions(screen.getByLabelText("Timing"), "continuous");
    await u.click(screen.getByRole("button", { name: "Save" }));
    const ask = await screen.findByRole("dialog", { name: "Reschedule now?" });
    expect(calls.some((c) => c.key === `POST /stations/${uid(8)}/reschedule`)).toBe(false);
    await u.click(within(ask).getByRole("button", { name: "Now" }));
    await waitFor(() => expect(location.pathname).toBe(`/station/${uid(8)}`));
    const put = calls.find((c) => c.key === `PUT /stations/${uid(8)}`)!;
    expect(put.body).toHaveProperty("timing", "continuous");
    expect(put.body).not.toHaveProperty("visibility");
    expect(calls.findIndex((c) => c.key === `PUT /stations/${uid(8)}`)).toBeLessThan(
      calls.findIndex((c) => c.key === `POST /stations/${uid(8)}/reschedule`),
    );
  });

  it("deletes on confirmation and leaves for the kind's Stations view", async () => {
    renderApp(
      `/station-edit/${uid(8)}`,
      shell({ [`GET /stations/${uid(8)}`]: server, [`DELETE /stations/${uid(8)}`]: none }),
    );
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "Delete station" }));
    const dlg = screen.getByRole("dialog", { name: "Delete Westerns?" });
    expect(dlg.textContent).toContain("The station and its schedule go.");
    await u.click(within(dlg).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(location.pathname).toBe("/movies"));
    expect(location.search).toBe("?view=stations");
    expect(calls.some((c) => c.key === `DELETE /stations/${uid(8)}`)).toBe(true);
  });

  it("keeps the delete dialog open with the server's refusal", async () => {
    renderApp(
      `/station-edit/${uid(8)}`,
      shell({
        [`GET /stations/${uid(8)}`]: server,
        [`DELETE /stations/${uid(8)}`]: json({ code: "conflict", message: "in use" }, 409),
      }),
    );
    const u = userEvent.setup();
    await u.click(await screen.findByRole("button", { name: "Delete station" }));
    const dlg = screen.getByRole("dialog");
    await u.click(within(dlg).getByRole("button", { name: "Delete" }));
    expect((await within(dlg).findByRole("alert")).textContent).toBe("in use");
  });

  it("is not offered to a kid, who lands on Home", async () => {
    renderApp(`/station-edit/${uid(8)}`, shell({ "GET /me": me(2) }));
    await waitFor(() => expect(location.pathname).toBe("/"));
    expect(screen.queryByRole("form")).toBeNull();
  });
});

void song;
