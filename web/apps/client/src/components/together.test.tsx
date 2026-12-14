// Watch Together outside the player: the details row and lobby, the banner over every page, and
// the card while everyone is waited for.
import { act, render, screen, within } from "@testing-library/react";
import { useEffect } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApi } from "@rabbit-ears/core";
import { mockFetch, type Handler } from "@rabbit-ears/core/test-support";
import type { Together } from "@rabbit-ears/core/together";
import { uid } from "@rabbit-ears/core/uid";
import { newQueryClient } from "@rabbit-ears/web-ui";
import { SessionContext, type Session } from "../session";
import { calls, json, me, none, page, renderApp, shell, ts, until } from "../test-support";
import { useHoldCard } from "./together-hold";
import { useWatchTogether } from "./together-row";

const member = (id: number, name: string, extra = {}) => ({
  accountId: uid(id),
  name,
  role: "guest" as const,
  deviceName: "Apple TV",
  platform: "tvos" as const,
  present: true,
  joinedAt: ts,
  ...extra,
});
// The active profile is Helga (1); Bea (5) and Jason (2) are others.
const ME = member(1, "Helga", { thisDevice: true });
const BEA = member(5, "Bea", { color: "#7A2E2E" });
const JASON = member(2, "Jason");
const wt = (extra: Partial<Together> = {}): Together =>
  ({
    id: uid(3),
    itemId: uid(10),
    kind: "movie",
    title: "Dune",
    status: "joined",
    started: false,
    members: [BEA, ME],
    joinBy: ts,
    joinMsLeft: 0,
    playing: false,
    positionMs: 0,
    version: 1,
    serverTime: ts,
    openedAt: ts,
    serverTimeMs: Date.now(),
    effectiveAtMs: Date.now(),
    effectivePositionMs: 0,
    ...extra,
  }) as Together;

beforeEach(async () => {
  await new Promise((r) => setTimeout(r, 10));
  calls.length = 0;
  localStorage.clear();
});

/** A details page's Play, row and lobby, as the details pages draw them. */
function Probe() {
  const tg = useWatchTogether(uid(10));
  return (
    <>
      <div className="actions">
        <a className="btn p" href="#" onClick={tg.play?.onClick}>
          {tg.play?.label ?? "Play"}
        </a>
        <div role="menu">{tg.row}</div>
      </div>
      {tg.note}
    </>
  );
}
function Where() {
  return <p data-testid="at">{useLocation().pathname}</p>;
}
function Away() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate("/elsewhere")}>
      away
    </button>
  );
}

function details(routes: Record<string, Handler | unknown>) {
  const api = createApi({ baseUrl: "http://x/api/v2", fetch: mockFetch(routes) });
  const m = me(1) as unknown as Session["me"];
  const session = { api, me: m, profile: m.profiles[0] } as Session;
  render(
    <QueryClientProvider client={newQueryClient()}>
      <MemoryRouter initialEntries={[`/movie/${uid(10)}`]}>
        <SessionContext.Provider value={session}>
          <Routes>
            <Route
              path="/movie/:id"
              element={
                <>
                  <Probe />
                  <Away />
                </>
              }
            />
            <Route path="*" element={null} />
          </Routes>
          <Where />
        </SessionContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const at = () => screen.getByTestId("at").textContent;
const lobby = () => document.querySelector(".lobby");
const play = () => document.querySelector<HTMLElement>(".actions .btn.p")!;
const deletes = () => calls.filter((c) => c.key === `DELETE /watch-together/${uid(3)}`);

describe("details", () => {
  it("opens a lobby with the opener alone in it, and Leave leaves it on this device", async () => {
    const mine = wt({ status: "waiting", members: [ME] });
    details({
      "GET /watch-together": page([]),
      "POST /watch-together": () => mine,
      [`GET /watch-together/${uid(3)}`]: () => mine,
      [`DELETE /watch-together/${uid(3)}`]: none,
    });
    const open = await screen.findByRole("menuitem", { name: "Watch Together" });
    act(() => open.click());
    await until(lobby);
    expect(calls.find((c) => c.key === "POST /watch-together")!.body).toEqual({ itemId: uid(10) });
    expect(lobby()!.querySelector("h3")!.textContent).toBe("Watch Together · 1 here");
    expect([...lobby()!.querySelectorAll(".ppl > span")].map((c) => c.textContent)).toEqual([
      "HYou",
    ]);
    expect(lobby()!.querySelector(".hint")!.textContent).toBe(
      "The lobby will stay open until someone presses play.",
    );
    expect(play().textContent).toBe("Play together");
    act(() => screen.getByRole("menuitem", { name: "Leave" }).click());
    await until(() => deletes().length === 1);
    expect(deletes()[0].query).toBe("?scope=self");
    await until(() => !lobby());
    expect(play().textContent).toBe("Play");
    expect(screen.getByRole("menuitem", { name: "Watch Together" })).toBeTruthy();
  });

  it("offers Join with the first member's name, then shows each person once in the lobby", async () => {
    const joined = wt({
      members: [BEA, JASON, member(2, "Jason", { deviceName: "iPhone" }), ME],
      version: 3,
    });
    details({
      "GET /watch-together": page([wt({ members: [BEA, JASON], version: 2 })]),
      [`POST /watch-together/${uid(3)}/join`]: () => joined,
      [`GET /watch-together/${uid(3)}`]: () => joined,
    });
    const join = await screen.findByRole("menuitem", { name: "Join Bea" });
    expect(join.className).toBe("btn join");
    expect(lobby()).toBeNull();
    act(() => join.click());
    await until(lobby);
    expect(lobby()!.querySelector("h3")!.textContent).toBe("Watch Together · 3 here");
    expect([...lobby()!.querySelectorAll(".ppl > span")].map((c) => c.textContent)).toEqual([
      "BBea",
      "JJason",
      "HYou",
    ]);
    // Bea, who is no household profile, is painted as the server sends her.
    expect(lobby()!.querySelector<HTMLElement>(".avatar")!.style.background).toBe(
      "rgb(122, 46, 46)",
    );
    expect(
      calls.some(
        (c) => c.key === `GET /watch-together/${uid(3)}` && c.query.includes("waits=true"),
      ),
    ).toBe(true);
  });

  it("opens the player when another member plays, staying in it", async () => {
    let shared = wt({ started: true });
    details({
      "GET /watch-together": () => page([shared]),
      [`GET /watch-together/${uid(3)}`]: () => shared,
      [`DELETE /watch-together/${uid(3)}`]: none,
    });
    await until(lobby);
    expect(lobby()!.querySelector(".hint")).toBeNull();
    shared = wt({ playing: true, started: true, version: 2 });
    await until(() => at() === `/play/${uid(10)}`, 3000);
    await new Promise((r) => setTimeout(r, 50));
    expect(deletes()).toEqual([]);
  });

  it("opens the player when everyone is waited for", async () => {
    let shared = wt();
    details({
      "GET /watch-together": () => page([shared]),
      [`GET /watch-together/${uid(3)}`]: () => shared,
    });
    await until(lobby);
    shared = wt({ version: 2, hold: { id: uid(40), positionMs: 0, devices: [] } });
    await until(() => at() === `/play/${uid(10)}`, 3000);
  });

  it("Play together plays for every member at the shared position and opens the player", async () => {
    let shared = wt({ positionMs: 42_000, version: 2 });
    details({
      "GET /watch-together": () => page([shared]),
      [`GET /watch-together/${uid(3)}`]: () => shared,
      [`PUT /watch-together/${uid(3)}/state`]: () =>
        (shared = wt({ playing: true, started: true, positionMs: 42_000, version: 3 })),
    });
    await until(() => play().textContent === "Play together");
    act(() => play().click());
    await until(() => at() === `/play/${uid(10)}`);
    expect(calls.find((c) => c.key === `PUT /watch-together/${uid(3)}/state`)!.body).toEqual({
      playing: true,
      positionMs: 42_000,
    });
  });

  it("leaves it on this device when the viewer goes elsewhere from the lobby", async () => {
    details({
      "GET /watch-together": page([wt({ version: 2 })]),
      [`GET /watch-together/${uid(3)}`]: wt({ version: 2 }),
      [`DELETE /watch-together/${uid(3)}`]: none,
    });
    await until(lobby);
    act(() => screen.getByRole("button", { name: "away" }).click());
    await until(() => deletes().length === 1);
    expect(deletes()[0]).toMatchObject({ query: "?scope=self", keepalive: true });
  });

  it("still offers Watch Together when the server cannot list them", async () => {
    details({
      "GET /watch-together": () =>
        json({ code: "not_implemented", message: "not available in this server version" }, 501),
    });
    expect(await screen.findByRole("menuitem", { name: "Watch Together" })).toBeTruthy();
  });

  it("says why an action failed in the note", async () => {
    details({
      "GET /watch-together": page([]),
      "POST /watch-together": () => json({ code: "forbidden", message: "Not for you" }, 403),
    });
    act(() => screen.getByRole("menuitem", { name: "Watch Together" }).click());
    expect((await screen.findByRole("alert")).textContent).toBe("Not for you");
  });
});

describe("banner", () => {
  const banner = () => document.querySelector<HTMLElement>(".wtban")!;
  const open = (id: number, ...names: string[]) =>
    wt({
      id: uid(id),
      status: names.length > 1 ? "joined" : "waiting",
      members: names.map((n, i) => member(20 + i, n, { thisDevice: false })),
    });

  it("offers the newest one this device is not in, and Join opens its details", async () => {
    renderApp(
      "/stations",
      shell({
        "GET /watch-together": page([
          { ...open(4, "Bea"), members: [{ ...ME }] },
          open(3, "Bea", "Jason", "Wren"),
        ]),
        [`POST /watch-together/${uid(3)}/join`]: () => wt(),
      }),
    );
    await until(() => !banner().hidden);
    expect(banner().getAttribute("role")).toBe("status");
    expect(banner().nextElementSibling!.matches("header.top")).toBe(true);
    expect(banner().querySelector("p")!.textContent).toBe(
      "Bea, Jason and Wren are in a Watch Together for Dune.",
    );
    expect(banner().querySelectorAll(".avs .avatar").length).toBe(3);
    expect(
      within(banner())
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Join", "Dismiss"]);
    act(() => within(banner()).getByRole("button", { name: "Join" }).click());
    await until(() => location.pathname === `/movie/${uid(10)}`);
    expect(calls.filter((c) => c.key === `POST /watch-together/${uid(3)}/join`).length).toBe(1);
  });

  it("Dismiss hides that one for good, and another shows on a live event", async () => {
    let waiting: ((r: unknown) => void) | undefined;
    let list = [open(5, "Bea")];
    renderApp(
      "/stations",
      shell({
        "GET /watch-together": () => page(list),
        "GET /events": (_b: unknown, url: URL) =>
          url.searchParams.has("after")
            ? new Promise((done) => (waiting = done))
            : { cursor: "c0", resync: false, events: [] },
      }),
    );
    await until(() => !banner().hidden);
    act(() => within(banner()).getByRole("button", { name: "Dismiss" }).click());
    await until(() => banner().hidden);
    list = [open(6, "Jason"), open(5, "Bea")];
    await until(() => waiting);
    waiting!({
      cursor: "c1",
      resync: false,
      events: [{ kind: "watch_together", change: "opened", watchTogetherId: uid(6) }],
    });
    await until(() => !banner().hidden);
    expect(banner().querySelector("p")!.textContent).toBe("Jason is in a Watch Together for Dune.");
  });
});

describe("hold card", () => {
  const row = (name: string, status: string, deviceName?: string) => ({
    accountId: uid(1),
    name,
    status,
    thisDevice: false,
    ...(deviceName ? { deviceName } : {}),
  });
  const hold = (id: number, ...devices: unknown[]) =>
    wt({ hold: { id: uid(id), positionMs: 0, devices } as Together["hold"] });
  const rows = () =>
    [...document.querySelectorAll<HTMLElement>(".wthold .row")].map(
      (r) => `${r.className}|${r.textContent}|${r.querySelector(".spin") ? "spin" : ""}`,
    );
  const card = () => document.querySelector<HTMLElement>(".wthold")!;
  let paint: (w: Together) => void = () => {};
  function Card({ ready }: { ready: (p: typeof paint) => void }) {
    const c = useHoldCard();
    useEffect(() => void ready(c.paint));
    return c.el;
  }
  const show = (w: Together) => act(() => paint(w));

  it("shows only once a hold lasts a second, a row per device with its details", () => {
    vi.useFakeTimers();
    try {
      render(<Card ready={(p) => (paint = p)} />);
      show(
        hold(
          1,
          row("Alex", "ready", "Living room"),
          row("Alex", "buffering", "iPad"),
          row("Sam", "opening"),
          row("Jo", "not_responding"),
        ),
      );
      expect(card().hidden).toBe(true);
      act(() => void vi.advanceTimersByTime(999));
      expect(card().hidden).toBe(true);
      act(() => void vi.advanceTimersByTime(1));
      expect(card().hidden).toBe(false);
      expect(card().textContent).toContain("Waiting for everyone");
      expect(card().textContent).toContain("Playback starts when everyone is ready.");
      expect(rows()).toEqual([
        "row|Alex · Living room(ready)|",
        "row|Alex · iPad(buffering)|spin",
        "row|Sam(opening the player)|",
        "row gone|Jo(not responding)|",
      ]);
      // A new seek keeps the card up.
      show(hold(2, row("Sam", "starting")));
      expect(card().hidden).toBe(false);
      expect(rows()).toEqual(["row|Sam(starting the stream)|spin"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ticks everyone as all start, then fades; goes at once when cancelled; never shows for a short wait", () => {
    vi.useFakeTimers();
    try {
      render(<Card ready={(p) => (paint = p)} />);
      show(hold(1, row("Sam", "buffering")));
      act(() => void vi.advanceTimersByTime(1000));
      show(wt({ playing: true }));
      expect(card().hidden).toBe(false);
      expect(card().classList.contains("done")).toBe(true);
      expect(rows()).toEqual(["row|Sam(ready)|"]);
      act(() => void vi.advanceTimersByTime(800));
      expect(card().hidden).toBe(true);

      show(hold(2, row("Sam", "buffering")));
      act(() => void vi.advanceTimersByTime(1000));
      show(wt({ playing: false }));
      expect(card().hidden).toBe(true);

      show(hold(3, row("Sam", "buffering")));
      act(() => void vi.advanceTimersByTime(500));
      show(wt({ playing: true }));
      act(() => void vi.advanceTimersByTime(2000));
      expect(card().hidden).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
