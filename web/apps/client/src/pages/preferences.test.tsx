import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { uid } from "@rabbit-ears/core/uid";
import { acct, calls, me, none, renderApp, shell } from "../test-support";

const rows = [
  { kind: "next_up", enabled: true },
  { kind: "on_now", enabled: true },
  { kind: "occasion", enabled: true },
  { kind: "recently_added", enabled: true },
  { kind: "new_videos", enabled: true },
];

/** Helga's /me, or as another of its profiles, with her own preferences. */
const mine = (extra = {}, active = 1) => {
  const base = me(active);
  const helga = { ...base.account, ...extra };
  return {
    ...base,
    account: helga,
    profiles: [helga, ...base.profiles.slice(1)],
  };
};

const open = (
  path = "/preferences",
  {
    account = {},
    active = 1,
    ...routes
  }: { account?: object; active?: number } & Record<string, unknown> = {},
) => {
  const m = mine(account, active);
  return renderApp(
    path,
    shell({
      "GET /me": () => m,
      "GET /friend-requests": { incoming: [], outgoing: [] },
      "GET /track-languages": { audio: ["eng", "jpn"], subtitle: ["eng"] },
      ...routes,
    }),
  );
};

const nav = async () =>
  within(await screen.findByRole("navigation", { name: "Preferences sections" }));
const saved = (key: string) => calls.filter((c) => c.key === key).map((c) => c.body);

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
});

describe("preferences sections", () => {
  it("lists the sections beside the header, avatar, name and color, Browsing unpicked", async () => {
    open();
    const n = await nav();
    expect(n.getByRole("heading", { level: 1, name: "Preferences" })).toBeTruthy();
    expect(n.getByText("Helga")).toBeTruthy();
    expect(n.getByRole("radiogroup", { name: "Color" })).toBeTruthy();
    expect(n.getAllByRole("link").map((a) => a.textContent)).toEqual([
      "Browsing",
      "Playback",
      "This browser",
      "Friends",
      "Household",
      "Account",
      "What's new",
      "Troubleshooting",
    ]);
    expect(n.getByRole("link", { name: "Browsing" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("heading", { level: 2, name: "Browsing" })).toBeTruthy();
    expect(document.querySelector(".prefs.picked")).toBeNull();
  });

  it("picks the section an address names, and moves focus to its heading", async () => {
    open("/preferences/playback");
    const n = await nav();
    expect(n.getByRole("link", { name: "Playback" }).getAttribute("aria-current")).toBe("page");
    expect(document.querySelector(".prefs.picked")).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { level: 2, name: "Playback" }),
      ),
    );
  });

  it("moves focus to the heading of the section a link in the list chose", async () => {
    open();
    await userEvent.click((await nav()).getByRole("link", { name: "Playback" }));
    const h = await screen.findByRole("heading", { level: 2, name: "Playback" });
    await waitFor(() => expect(document.activeElement).toBe(h));
  });

  it("shows Browsing for an unknown section", async () => {
    open("/preferences/nonsense");
    expect(await screen.findByRole("heading", { level: 2, name: "Browsing" })).toBeTruthy();
    expect(document.querySelector(".prefs.picked")).toBeNull();
  });

  it("offers a way back to the list from a picked section, none from a page of one", async () => {
    open("/preferences/this-browser");
    await nav();
    expect(screen.getByRole("link", { name: "Preferences", description: "" })).toBeTruthy();
    expect(document.querySelector("a.up")).toBeTruthy();
  });

  it("gives a kid Playback alone, and sends any other address there", async () => {
    open("/preferences/friends", { active: 2 });
    const n = await nav();
    expect(n.getAllByRole("link").map((a) => a.textContent)).toEqual(["Playback"]);
    expect(n.queryByRole("radiogroup", { name: "Color" })).toBeNull();
    expect(await screen.findByRole("heading", { level: 2, name: "Playback" })).toBeTruthy();
    expect(location.pathname).toBe("/preferences/playback");
    expect(calls.map((c) => c.key)).not.toContain("GET /friend-requests");
  });

  it("offers no color to an adult whose avatar is a Gravatar picture", async () => {
    open("/preferences", { account: { avatarUrl: "/avatar.png" } });
    expect((await nav()).queryByRole("radiogroup", { name: "Color" })).toBeNull();
  });

  it("saves the color from the list at once", async () => {
    open("/preferences", { [`PUT /profiles/${uid(1)}/preferences`]: {} });
    await userEvent.click((await nav()).getByRole("radio", { name: "Teal" }));
    await waitFor(() =>
      expect(saved(`PUT /profiles/${uid(1)}/preferences`)).toEqual([{ color: "#2E6B5B" }]),
    );
  });

  it("badges Friends with the requests received", async () => {
    open("/preferences", {
      "GET /friend-requests": {
        incoming: [{ id: uid(9), fromProfileId: uid(5), fromName: "Wren" }],
        outgoing: [],
      },
    });
    const link = await screen.findByRole("link", { name: "Friends, 1 request" });
    expect(link.querySelector(".n")!.textContent).toBe("1");
  });

  it("does not badge Friends without requests", async () => {
    open();
    const link = (await nav()).getByRole("link", { name: "Friends" });
    expect(link.getAttribute("aria-label")).toBeNull();
    expect(link.querySelector(".n")!.hasAttribute("hidden")).toBe(true);
  });
});

describe("browsing", () => {
  it("saves Hide kids' content at once, then reads /me again", async () => {
    open("/preferences/browsing", { [`PUT /profiles/${uid(1)}/preferences`]: {} });
    await userEvent.click(await screen.findByRole("switch", { name: "Hide kids' content" }));
    await waitFor(() =>
      expect(saved(`PUT /profiles/${uid(1)}/preferences`)).toEqual([{ hideKidsContent: true }]),
    );
    await waitFor(() => expect(calls.filter((c) => c.key === "GET /me").length).toBe(2));
  });

  it("shows the failure of a save in the pane", async () => {
    open("/preferences/browsing", {
      [`PUT /profiles/${uid(1)}/preferences`]: () =>
        new Response(JSON.stringify({ code: "bad", message: "Nope." }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
    });
    await userEvent.click(await screen.findByRole("switch", { name: "Hide kids' content" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Nope.");
  });

  it("lists Home's rows after Resume and saves a hide and a move, keeping focus", async () => {
    const put = {
      [`PUT /profiles/${uid(1)}/preferences`]: (b: { homeRows: typeof rows }) => ({
        homeRows: b.homeRows,
      }),
    };
    open("/preferences/browsing", { account: { homeRows: rows }, ...put });
    const list = await screen.findByRole("list", { name: "Home rows" });
    const names = () =>
      within(list)
        .getAllByRole("listitem")
        .map((l) => l.textContent);
    expect(names()).toEqual([
      "Next up",
      "On now",
      "Occasions",
      "Recently added",
      "New from your channels",
    ]);
    const first = within(list).getByRole("button", {
      name: "Move Next up up",
    }) as HTMLButtonElement;
    expect(first.disabled).toBe(true);

    const up = within(list).getByRole("button", { name: "Move Recently added up" });
    up.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(names()[2]).toBe("Recently added"));
    expect(document.activeElement).toBe(up);
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(names()[1]).toBe("Recently added"));

    // The last row's down move is disabled, so focus lands on its up move.
    const last = within(list).getByRole("button", { name: "Move New from your channels down" });
    expect((last as HTMLButtonElement).disabled).toBe(true);
    const down = within(list).getByRole("button", { name: "Move Occasions down" });
    down.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(names()[4]).toBe("Occasions"));
    expect(document.activeElement).toBe(
      within(list).getByRole("button", { name: "Move Occasions up" }),
    );

    const shown = within(list).getByRole("switch", { name: "Recently added" });
    shown.focus();
    await userEvent.keyboard(" ");
    await waitFor(() => expect((shown as HTMLInputElement).checked).toBe(false));
    expect(document.activeElement).toBe(shown);
    const bodies = saved(`PUT /profiles/${uid(1)}/preferences`) as { homeRows: typeof rows }[];
    expect(bodies.at(-1)!.homeRows.find((r) => r.kind === "recently_added")!.enabled).toBe(false);
    expect(bodies.at(-1)!.homeRows.map((r) => r.kind)).toEqual([
      "next_up",
      "recently_added",
      "on_now",
      "new_videos",
      "occasion",
    ]);
  });

  it("has the profile's new rows in /me, and Home read again on its next visit", async () => {
    const put = {
      [`PUT /profiles/${uid(1)}/preferences`]: (b: { homeRows: typeof rows }) => ({
        homeRows: b.homeRows,
      }),
    };
    const { client } = open("/preferences/browsing", { account: { homeRows: rows }, ...put });
    const list = await screen.findByRole("list", { name: "Home rows" });
    client.setQueryData(["home", "stand-in"], { rows: [] });
    await userEvent.click(within(list).getByRole("button", { name: "Move On now up" }));
    await waitFor(() =>
      expect(client.getQueryState(["home", "stand-in"])?.isInvalidated).toBe(true),
    );
    const me = client.getQueryData<{ profiles: { id: string; homeRows?: typeof rows }[] }>(["me"])!;
    expect(me.profiles.find((p) => p.id === uid(1))!.homeRows!.map((r) => r.kind)).toEqual([
      "on_now",
      "next_up",
      "occasion",
      "recently_added",
      "new_videos",
    ]);
  });

  it("puts a row back and says why when it cannot be saved", async () => {
    open("/preferences/browsing", {
      account: { homeRows: rows },
      [`PUT /profiles/${uid(1)}/preferences`]: () =>
        new Response(JSON.stringify({ code: "bad", message: "Not saved." }), {
          status: 500,
          headers: { "content-type": "application/json" },
        }),
    });
    const list = await screen.findByRole("list", { name: "Home rows" });
    await userEvent.click(within(list).getByRole("button", { name: "Move On now down" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Not saved.");
    await waitFor(() =>
      expect(within(list).getAllByRole("listitem")[1].textContent).toBe("On now"),
    );
  });
});

describe("playback", () => {
  const put = { [`PUT /profiles/${uid(1)}/preferences`]: {} };

  it("saves Autoplay, and each skip on its own", async () => {
    open("/preferences/playback", put);
    const auto = (await screen.findByRole("switch", { name: "Autoplay" })) as HTMLInputElement;
    expect(auto.checked).toBe(true);
    await userEvent.click(auto);
    await waitFor(() =>
      expect(saved(`PUT /profiles/${uid(1)}/preferences`)).toEqual([{ autoplay: false }]),
    );
    calls.length = 0;
    await userEvent.selectOptions(await screen.findByLabelText("Skip forward"), "30");
    await waitFor(() =>
      expect(saved(`PUT /profiles/${uid(1)}/preferences`)).toEqual([{ skipForwardSeconds: 30 }]),
    );
    calls.length = 0;
    await userEvent.selectOptions(await screen.findByLabelText("Skip back"), "20");
    await waitFor(() =>
      expect(saved(`PUT /profiles/${uid(1)}/preferences`)).toEqual([{ skipBackSeconds: 20 }]),
    );
  });

  it("starts the skips from the profile's own", async () => {
    open("/preferences/playback", { account: { skipForwardSeconds: 60, skipBackSeconds: 20 } });
    expect(((await screen.findByLabelText("Skip forward")) as HTMLSelectElement).value).toBe("60");
    expect((screen.getByLabelText("Skip back") as HTMLSelectElement).value).toBe("20");
  });

  it("picks the audio and subtitle languages from the library's, keeping the profile's own", async () => {
    open("/preferences/playback", { account: { subtitleLanguage: "fra" }, ...put });
    const audio = (await screen.findByLabelText("Audio language")) as HTMLSelectElement;
    await waitFor(() =>
      expect([...audio.options].map((o) => o.textContent)).toEqual([
        "File's default",
        "English",
        "Japanese",
      ]),
    );
    const subs = screen.getByLabelText("Subtitle language") as HTMLSelectElement;
    await waitFor(() =>
      expect([...subs.options].map((o) => o.textContent)).toEqual([
        "Forced only",
        "English",
        "French",
      ]),
    );
    expect(subs.value).toBe("fra");
    await userEvent.selectOptions(audio, "jpn");
    await waitFor(() =>
      expect(saved(`PUT /profiles/${uid(1)}/preferences`)).toEqual([{ audioLanguage: "jpn" }]),
    );
  });

  it("still lets the profile's own language show when the library's cannot be read", async () => {
    open("/preferences/playback", {
      account: { audioLanguage: "deu" },
      "GET /track-languages": () => new Response("x", { status: 500 }),
    });
    const audio = (await screen.findByLabelText("Audio language")) as HTMLSelectElement;
    expect(audio.value).toBe("deu");
  });
});

describe("this browser", () => {
  it("keeps Remember profile and Skip PIN on this browser, never on the server", async () => {
    open("/preferences/this-browser");
    const keep = (await screen.findByRole("switch", {
      name: "Remember profile",
    })) as HTMLInputElement;
    const skip = screen.getByRole("switch", { name: "Skip PIN" }) as HTMLInputElement;
    expect(keep.checked && skip.checked).toBe(true);
    expect(screen.getByText("On this browser, for Helga's sign-in.")).toBeTruthy();
    await userEvent.click(skip);
    expect(JSON.parse(localStorage.getItem(`rabbit-ears.remember.${uid(1)}`)!)).toEqual({
      profile: true,
      skipPin: false,
    });
    await userEvent.click(keep);
    expect(JSON.parse(localStorage.getItem(`rabbit-ears.remember.${uid(1)}`)!)).toEqual({
      profile: false,
      skipPin: false,
    });
    expect(screen.queryByRole("switch", { name: "Skip PIN" })).toBeNull();
    expect(calls.filter((c) => c.key.startsWith("PUT"))).toEqual([]);
  });
});

describe("what's new", () => {
  it("lists the web app's changes by day", async () => {
    open("/preferences/whats-new");
    expect(await screen.findByRole("heading", { level: 2, name: "What's new" })).toBeTruthy();
    expect(document.querySelectorAll(".log").length).toBeGreaterThan(0);
  });
});

describe("account", () => {
  it("offers Password, PIN and Delete account, and Admin only to an admin", async () => {
    open("/preferences/account");
    expect(await screen.findByRole("link", { name: "Password" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /^PIN/ }).getAttribute("href")).toBe(
      "/preferences/account/pin",
    );
    expect(screen.getByRole("link", { name: "Admin" }).getAttribute("href")).toBe("/admin/");
    expect(screen.getByRole("button", { name: "Delete account…" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Leave this household…" })).toBeNull();
  });

  it("offers Admin to no one else", async () => {
    open("/preferences/account", { account: { isAdmin: false } });
    await screen.findByRole("link", { name: "Password" });
    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
  });

  it("changes the password, after the same checks as a join link", async () => {
    open("/preferences/account/password", { "PUT /me/password": none });
    expect(await screen.findByRole("heading", { level: 2, name: "Change password" })).toBeTruthy();
    expect(document.querySelector("a.back")!.getAttribute("href")).toBe("/preferences/account");
    const type = (label: string, v: string) => userEvent.type(screen.getByLabelText(label), v);
    await type("Current password", "old one here!");
    await type("New password", "short");
    await type("Confirm new password", "short");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Use at least 12 characters.");
    await userEvent.clear(screen.getByLabelText("New password"));
    await type("New password", "a long enough one");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("The new passwords do not match.");
    await userEvent.clear(screen.getByLabelText("Confirm new password"));
    await type("Confirm new password", "a long enough one");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("status")).textContent).toBe("Password changed.");
    expect(saved("PUT /me/password")).toEqual([
      { currentPassword: "old one here!", newPassword: "a long enough one" },
    ]);
    expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe("");
  });

  it("says a wrong current password is wrong", async () => {
    open("/preferences/account/password", {
      "PUT /me/password": () =>
        new Response(JSON.stringify({ code: "forbidden", message: "Forbidden." }), {
          status: 403,
          headers: { "content-type": "application/json" },
        }),
    });
    const type = async (label: string, v: string) =>
      userEvent.type(await screen.findByLabelText(label), v);
    await type("Current password", "wrong");
    await type("New password", "a long enough one");
    await type("Confirm new password", "a long enough one");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("The current password is wrong.");
  });

  it("sets the PIN on its page, then returns to Account", async () => {
    open("/preferences/account/pin", { [`PUT /profiles/${uid(1)}/pin`]: none });
    expect(await screen.findByRole("heading", { level: 2, name: "Set a PIN" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove PIN" })).toBeNull();
    await userEvent.type(screen.getByLabelText("PIN"), "2468");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saved(`PUT /profiles/${uid(1)}/pin`)).toEqual([{ pin: "2468" }]));
    expect(await screen.findByRole("heading", { level: 2, name: "Account" })).toBeTruthy();
    expect(location.pathname).toBe("/preferences/account");
  });

  it("changes and removes a PIN that is set", async () => {
    open("/preferences/account/pin", {
      account: { hasPin: true },
      [`DELETE /profiles/${uid(1)}/pin`]: none,
    });
    expect(await screen.findByRole("heading", { level: 2, name: "Change your PIN" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Remove PIN" }));
    expect(await screen.findByRole("heading", { level: 2, name: "Account" })).toBeTruthy();
    expect(calls.map((c) => c.key)).toContain(`DELETE /profiles/${uid(1)}/pin`);
  });

  describe("a visiting adult", () => {
    const visiting = (path: string, extra = {}) =>
      renderApp(
        path,
        shell({
          "GET /me": () => {
            const m = me(1);
            const v = acct(1, "Helga", "adult", { present: true, isAdmin: true });
            return { ...m, account: v, profiles: [v, ...m.profiles.slice(1)] };
          },
          "GET /friend-requests": { incoming: [], outgoing: [] },
          ...extra,
        }),
      );

    it("leaves this household in place of setting a PIN", async () => {
      visiting("/preferences/account", {
        [`DELETE /profiles/${uid(1)}`]: none,
      });
      expect(await screen.findByRole("link", { name: "Password" })).toBeTruthy();
      expect(screen.queryByRole("link", { name: /^PIN/ })).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Leave this household…" }));
      const d = await screen.findByRole("dialog", { name: "Leave this household?" });
      expect(d.textContent).toContain(
        "You stay in your own household. Nothing of yours is deleted.",
      );
      await userEvent.click(within(d).getByRole("button", { name: "Leave" }));
      await waitFor(() => expect(calls.map((c) => c.key)).toContain(`DELETE /profiles/${uid(1)}`));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("shows Account, not the PIN page, to one who types its address", async () => {
      visiting("/preferences/account/pin");
      expect(await screen.findByRole("heading", { level: 2, name: "Account" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Remove PIN" })).toBeNull();
    });

    it("keeps its password page", async () => {
      visiting("/preferences/account/password");
      expect(
        await screen.findByRole("heading", { level: 2, name: "Change password" }),
      ).toBeTruthy();
    });
  });
});

describe("delete account", () => {
  const plan = (p: object) => ({ "GET /me/deletion": p });

  it("asks for the password after saying what goes, deletes, then signs out", async () => {
    open("/preferences/account", {
      ...plan({ outcome: "household", kidNames: ["Jason"] }),
      "POST /me/deletion": () => ({}),
      "POST /auth/sign-out": none,
    });
    await userEvent.click(await screen.findByRole("button", { name: "Delete account…" }));
    const d = await screen.findByRole("dialog", { name: "Delete your account?" });
    expect(d.textContent).toContain(
      "You are the household's only adult, so the household goes too, with Jason and everything of theirs.",
    );
    await userEvent.type(within(d).getByLabelText("Password"), "hunter2 hunter2");
    await userEvent.click(within(d).getByRole("button", { name: "Delete account" }));
    await waitFor(() =>
      expect(saved("POST /me/deletion")).toEqual([{ password: "hunter2 hunter2" }]),
    );
    await waitFor(() => expect(calls.map((c) => c.key)).toContain("POST /auth/sign-out"));
  });

  it("says a wrong password is wrong, and a lockout is a lockout", async () => {
    let status = 403;
    open("/preferences/account", {
      ...plan({ outcome: "none", kidNames: [] }),
      "POST /me/deletion": () =>
        new Response(JSON.stringify({ code: "x", message: "Server says." }), {
          status,
          headers: { "content-type": "application/json" },
        }),
    });
    await userEvent.click(await screen.findByRole("button", { name: "Delete account…" }));
    const d = await screen.findByRole("dialog", { name: "Delete your account?" });
    await userEvent.type(within(d).getByLabelText("Password"), "nope");
    await userEvent.click(within(d).getByRole("button", { name: "Delete account" }));
    expect((await within(d).findByRole("alert")).textContent).toBe("The password is wrong.");
    status = 429;
    await userEvent.click(within(d).getByRole("button", { name: "Delete account" }));
    await waitFor(() =>
      expect(within(d).getByRole("alert").textContent).toBe(
        "Too many tries. Wait a few minutes and try again.",
      ),
    );
  });

  it("tells the server's only admin why their account stays, with nothing to submit", async () => {
    open("/preferences/account", plan({ outcome: "refused", kidNames: [] }));
    await userEvent.click(await screen.findByRole("button", { name: "Delete account…" }));
    const d = await screen.findByRole("dialog", { name: "Delete your account?" });
    expect(d.textContent).toContain("You are the server's only admin");
    expect(within(d).queryByLabelText("Password")).toBeNull();
    await userEvent.click(within(d).getByRole("button", { name: "OK" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.map((c) => c.key)).not.toContain("POST /me/deletion");
  });
});
