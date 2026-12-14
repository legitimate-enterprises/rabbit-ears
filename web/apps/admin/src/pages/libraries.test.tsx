// The Libraries page over a mocked API: its cards, Scan now, and the dialog that adds, edits and
// deletes a library.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { calls, json, none, page, renderAdmin, shell, until } from "../test-support";

const stats = {
  movies: 3,
  shows: 0,
  seasons: 0,
  episodes: 0,
  files: 3,
  bytes: 4_100_000_000,
  unmatched: 1,
};
const lib = {
  id: uid(5),
  name: "Movies",
  kind: "movies",
  scanHour: 3,
  watchFiles: true,
  folders: [{ id: uid(1), libraryId: uid(5), path: "/wrong" }],
  stats,
  createdAt: "",
  modifiedAt: "",
};
const task = {
  id: uid(7),
  name: "Scan Movies",
  kind: `scan:${uid(5)}`,
  enabled: true,
  intervalSeconds: 86400,
  createdAt: "",
};
const yt = {
  id: uid(8),
  name: "YouTube",
  kind: "youtube",
  scanHour: 3,
  watchFiles: false,
  folders: [],
  stats: { ...stats, channels: 14, videos: 2118 },
  createdAt: "",
  modifiedAt: "",
};

let libs: unknown[];
let tasks: unknown[];
const open = (extra = {}) =>
  renderAdmin(
    "/libraries",
    shell({ "GET /libraries": () => page(libs), "GET /tasks": () => page(tasks), ...extra }),
  );
const card = (name = "Movies") => screen.findByRole("region", { name: `${name} library` });
const dialog = () => screen.getByRole("dialog");
const yes = () =>
  userEvent.click(
    within(screen.getByRole("dialog", { name: "Are you sure?" })).getByRole("button", {
      name: "Yes",
    }),
  );
const edit = async () => {
  await userEvent.click(within(await card()).getByRole("button", { name: "Edit" }));
  return screen.getByRole("dialog", { name: "Edit library" });
};
const count = (key: string) => calls.filter((c) => c.key.startsWith(key)).length;

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  libs = [lib];
  tasks = [];
});

describe("libraries", () => {
  it("lists each library's folders, schedule, contents and kids filter", async () => {
    libs = [
      lib,
      {
        ...lib,
        id: uid(6),
        name: "Shows",
        kind: "tv",
        watchFiles: false,
        folders: [],
        stats: {
          ...stats,
          movies: 0,
          shows: 5,
          seasons: 5,
          episodes: 6,
          bytes: 12_345_000_000,
          unmatched: 0,
        },
      },
      {
        ...lib,
        id: uid(9),
        name: "Songs",
        kind: "music",
        stats: { ...stats, artists: 2, albums: 3, songs: 40 },
      },
      yt,
    ];
    open();
    const movies = (await card()).textContent!;
    expect(movies).toContain("/wrong");
    expect(movies).toContain("Nightly at 3:00 AM, and when files change");
    expect(movies).toContain("3 movies · 4.1 GB · 1 unmatched");
    expect(movies).toContain("TMDB");
    expect(movies).toContain("MPAA ratings");
    expect(movies).toMatch(/Movies.*Movies.*scanned Never/s);
    const shows = (await card("Shows")).textContent!;
    expect(shows).toContain("5 shows · 5 seasons · 6 episodes · 12.3 GB");
    expect(shows).toContain("Nightly at 3:00 AM");
    expect(shows).not.toContain("when files change");
    expect(shows).toContain("TV Parental Guidelines ratings");
    expect(shows).toContain("None");
    const songs = (await card("Songs")).textContent!;
    expect(songs).toContain("MusicBrainz, Cover Art Archive");
    expect(songs).not.toContain("Kids filter");
    const youtube = (await card("YouTube")).textContent!;
    expect(youtube).toContain("14 channels · 2118 videos");
    expect(youtube).not.toContain("Metadata");
    expect(within(await card("YouTube")).queryByRole("button", { name: "Channels" })).toBeNull();
    expect(screen.getByText("4 libraries")).toBeTruthy();
  });

  it("says there are no libraries yet", async () => {
    libs = [];
    open();
    expect(
      await screen.findByText("Add a folder of movies or TV shows to get started."),
    ).toBeTruthy();
    expect(screen.getByText("0 libraries")).toBeTruthy();
  });

  it("Scan now requests a run of the library's scan task", async () => {
    tasks = [task];
    open({ [`POST /tasks/${uid(7)}/runs`]: () => json(task, 202) });
    const c = within(await card());
    await userEvent.click(c.getByRole("button", { name: "Scan now" }));
    expect(await c.findByRole("button", { name: "Queued" })).toBeTruthy();
    expect(calls.map((x) => x.key)).toContain(`POST /tasks/${uid(7)}/runs`);
  });

  it("offers no Scan now before the library has a scan task", async () => {
    open();
    expect(
      within(await card()).getByRole<HTMLButtonElement>("button", { name: "Scan now" }).disabled,
    ).toBe(true);
  });

  it("a failed Scan now shows the error and lets the admin try again", async () => {
    tasks = [task];
    open({
      [`POST /tasks/${uid(7)}/runs`]: () =>
        json({ code: "internal", message: "queue is full" }, 500),
    });
    const c = within(await card());
    await userEvent.click(c.getByRole("button", { name: "Scan now" }));
    expect((await c.findByRole("alert")).textContent).toBe("queue is full");
    expect(c.getByRole<HTMLButtonElement>("button", { name: "Scan now" }).disabled).toBe(false);
  });

  it("Scan all requests every library's scan task", async () => {
    libs = [lib, { ...lib, id: uid(6), name: "Shows" }];
    tasks = [task];
    open({ [`POST /tasks/${uid(7)}/runs`]: () => json(task, 202) });
    await card();
    await userEvent.click(screen.getByRole("button", { name: "Scan all" }));
    await until(() => count(`POST /tasks/${uid(7)}/runs`) === 1);
  });

  it("the card only lists folders; Edit changes a folder's path and adds another", async () => {
    open({
      [`PUT /libraries/${uid(5)}`]: lib,
      [`PUT /libraries/${uid(5)}/folders/${uid(1)}`]: { id: uid(1), libraryId: uid(5), path: "/m" },
      [`POST /libraries/${uid(5)}/folders`]: { id: uid(2), libraryId: uid(5), path: "/n" },
    });
    const c = within(await card());
    expect(c.getAllByRole("button").map((b) => b.textContent)).toEqual(["Scan now", "Edit"]);
    const d = within(await edit());
    await userEvent.clear(d.getByLabelText("Folder path"));
    await userEvent.type(d.getByLabelText("Folder path"), "/m ");
    await userEvent.type(d.getByLabelText("Add folder"), " /n");
    await userEvent.click(d.getByRole("button", { name: "Save" }));
    await until(() => !screen.queryByRole("dialog"));
    expect(calls.find((x) => x.key === `PUT /libraries/${uid(5)}`)?.body).toEqual({
      name: "Movies",
      kind: "movies",
      scanHour: 3,
      watchFiles: true,
    });
    expect(calls.find((x) => x.key === `PUT /libraries/${uid(5)}/folders/${uid(1)}`)?.body).toEqual(
      {
        path: "/m",
      },
    );
    expect(calls.find((x) => x.key === `POST /libraries/${uid(5)}/folders`)?.body).toEqual({
      path: "/n",
    });
    // The list is read again.
    await until(() => count("GET /libraries") === 2);
  });

  it("Edit sends nothing for a folder left as it was", async () => {
    open({ [`PUT /libraries/${uid(5)}`]: lib });
    const d = within(await edit());
    await userEvent.click(d.getByRole("button", { name: "Save" }));
    await until(() => !screen.queryByRole("dialog"));
    expect(calls.map((c) => c.key)).toContain(`PUT /libraries/${uid(5)}`);
    expect(calls.filter((c) => c.key.includes("/folders"))).toEqual([]);
  });

  it("Edit sends the schedule and the watch switch", async () => {
    open({ [`PUT /libraries/${uid(5)}`]: lib });
    const d = within(await edit());
    expect(d.getByLabelText("Nightly scan at").querySelectorAll("option")).toHaveLength(24);
    expect(d.getByLabelText<HTMLSelectElement>("Nightly scan at").value).toBe("3");
    await userEvent.selectOptions(d.getByLabelText("Nightly scan at"), "22");
    await userEvent.click(d.getByLabelText("Scan again when files change"));
    await userEvent.click(d.getByRole("button", { name: "Save" }));
    await until(() => !screen.queryByRole("dialog"));
    expect(calls.find((c) => c.key === `PUT /libraries/${uid(5)}`)?.body).toMatchObject({
      scanHour: 22,
      watchFiles: false,
    });
  });

  it("Edit keeps the dialog open with the error when a folder is refused", async () => {
    open({
      [`PUT /libraries/${uid(5)}`]: lib,
      [`PUT /libraries/${uid(5)}/folders/${uid(1)}`]: () =>
        json({ code: "bad_request", message: "path: not a folder" }, 400),
    });
    const d = within(await edit());
    await userEvent.clear(d.getByLabelText("Folder path"));
    await userEvent.type(d.getByLabelText("Folder path"), "/nope");
    await userEvent.click(d.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      // The Remove beside the folder has an alert of its own, empty here.
      expect(
        d
          .getAllByRole("alert", { hidden: true })
          .map((e) => e.textContent)
          .join(""),
      ).toBe("path: not a folder"),
    );
    expect(screen.getByRole("dialog", { name: "Edit library" })).toBeTruthy();
  });

  it("Remove takes a folder out after confirming in the Edit dialog", async () => {
    open({
      [`PUT /libraries/${uid(5)}`]: lib,
      [`DELETE /libraries/${uid(5)}/folders/${uid(1)}`]: none,
    });
    const d = within(await edit());
    await userEvent.click(d.getByRole("button", { name: "Remove" }));
    expect(calls.some((c) => c.key.startsWith("DELETE"))).toBe(false);
    expect(screen.getByRole("dialog", { name: "Are you sure?" }).textContent).toContain(
      "marks its files missing",
    );
    await yes();
    await until(() => count(`DELETE /libraries/${uid(5)}/folders/${uid(1)}`) === 1);
    await until(() => !d.queryByRole("button", { name: "Remove" }));
    await userEvent.click(d.getByRole("button", { name: "Save" }));
    await until(() => !screen.queryByRole("dialog"));
    expect(calls.filter((c) => c.key.startsWith(`PUT /libraries/${uid(5)}/folders`))).toEqual([]);
  });

  it("Delete library says what goes and what stays, then deletes it", async () => {
    open({ [`DELETE /libraries/${uid(5)}`]: none });
    const d = within(await edit());
    await userEvent.click(d.getByRole("button", { name: "Delete library" }));
    const text = screen.getByRole("dialog", { name: "Are you sure?" }).textContent;
    expect(text).toContain("watch state");
    expect(text).toContain("stay on disk");
    expect(count(`DELETE /libraries/${uid(5)}`)).toBe(0);
    libs = [];
    await yes();
    await until(() => count(`DELETE /libraries/${uid(5)}`) === 1);
    await until(() => !screen.queryByRole("dialog"));
    expect(await screen.findByText("No libraries yet.")).toBeTruthy();
  });
});

describe("adding a library", () => {
  const add = async () => {
    libs = [];
    await userEvent.click(await screen.findByRole("button", { name: "Add library" }));
    return screen.getByRole("dialog", { name: "Add library" });
  };

  it("sends name, kind and schedule, then the folder", async () => {
    open({
      "POST /libraries": yt,
      [`POST /libraries/${uid(8)}/folders`]: { id: uid(1), libraryId: uid(8), path: "/y" },
    });
    libs = [];
    await screen.findByText("No libraries yet.");
    await userEvent.click(screen.getAllByRole("button", { name: "Add library" })[0]);
    const d = within(dialog());
    // A checkbox drawn as a text field is stretched to a field's size.
    expect(d.getByRole("checkbox").classList.contains("in")).toBe(false);
    await userEvent.selectOptions(d.getByLabelText("Kind"), "youtube");
    await userEvent.type(d.getByLabelText("Name"), "YouTube");
    await userEvent.type(d.getByLabelText("First folder"), "/y");
    await userEvent.click(d.getByRole("button", { name: "Add library" }));
    await until(() => !screen.queryByRole("dialog"));
    expect(calls.find((c) => c.key === "POST /libraries")?.body).toEqual({
      name: "YouTube",
      kind: "youtube",
      scanHour: 3,
      watchFiles: true,
    });
    expect(calls.find((c) => c.key === `POST /libraries/${uid(8)}/folders`)?.body).toEqual({
      path: "/y",
    });
  });

  it("adds a library without a folder", async () => {
    open({ "POST /libraries": yt });
    await add();
    const d = within(dialog());
    await userEvent.type(d.getByLabelText("Name"), "YouTube");
    await userEvent.click(d.getByRole("button", { name: "Add library" }));
    await until(() => !screen.queryByRole("dialog"));
    expect(calls.filter((c) => c.key.startsWith("POST /libraries")).map((c) => c.key)).toEqual([
      "POST /libraries",
    ]);
  });

  it("keeps the library when its folder is refused, lists it and sends only the folder again", async () => {
    let made = false;
    open({
      "GET /libraries": () => page(made ? [yt] : []),
      "POST /libraries": () => ((made = true), yt),
      [`POST /libraries/${uid(8)}/folders`]: (b: unknown) =>
        (b as { path: string }).path === "/y"
          ? { id: uid(1), libraryId: uid(8), path: "/y" }
          : json({ code: "bad_request", message: "path: not a folder" }, 400),
    });
    await add();
    const d = within(dialog());
    await userEvent.type(d.getByLabelText("Name"), "YouTube");
    await userEvent.type(d.getByLabelText("First folder"), "/nope");
    await userEvent.click(d.getByRole("button", { name: "Add library" }));
    expect((await d.findByText("path: not a folder")).getAttribute("role")).toBe("alert");
    expect((await card("YouTube")).textContent).toContain("YouTube");
    await userEvent.clear(d.getByLabelText("First folder"));
    await userEvent.type(d.getByLabelText("First folder"), "/y");
    await userEvent.click(d.getByRole("button", { name: "Add library" }));
    await until(() => !screen.queryByRole("dialog"));
    expect(calls.filter((c) => c.key.startsWith("POST /libraries")).map((c) => c.key)).toEqual([
      "POST /libraries",
      `POST /libraries/${uid(8)}/folders`,
      `POST /libraries/${uid(8)}/folders`,
    ]);
  });
});
