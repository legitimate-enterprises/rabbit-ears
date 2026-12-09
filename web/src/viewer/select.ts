// Selection mode over a library grid or list: Select or a tile's checkbox
// enters it, a click toggles an item, Shift-click a range, Cmd/Ctrl-A every
// loaded item, and Escape or the bar's Done leaves. The bar applies one bulk
// request per action.
import { h } from "../shared/dom";
import { ok } from "../shared/api";
import type { Ctx } from "./data";
import { audienceRows, guard, ib, icon, menu, refresh } from "./ui";
import { watchIcon } from "./watched";
import { addAllToPlaylist, addAllToStation } from "./pages/playlists";

export type SelectKind = "movie" | "show" | "channel" | "video" | "album" | "artist" | "song";

const WATCHED: SelectKind[] = ["movie", "show", "channel", "video"];
const KIDS: SelectKind[] = ["movie", "show", "channel"];
const PLAYLIST = {
  movie: "movies",
  show: "tv",
  album: "music",
  artist: "music",
  song: "music",
} as const;

/** A show or season id marks every episode the profile may see. */
export const markWatched = (ctx: Ctx, itemIds: string[], watched: boolean) =>
  ok(
    ctx.api.PUT("/profiles/{profileId}/watch-state/batch", {
      params: { path: { profileId: ctx.profile.id } },
      body: { itemIds, watched },
    }),
  );

/**
 * A click's effect in the displayed order: Shift adds the run from a listed anchor through id and
 * keeps the anchor; any other click toggles id and anchors there.
 */
export function clickPick(
  order: string[],
  picked: ReadonlySet<string>,
  anchor: string | undefined,
  id: string,
  shift: boolean,
) {
  const next = new Set(picked);
  const a = anchor === undefined ? -1 : order.indexOf(anchor);
  if (shift && a >= 0) {
    const b = order.indexOf(id);
    for (const x of order.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(x);
    return { picked: next, anchor };
  }
  if (!next.delete(id)) next.add(id);
  return { picked: next, anchor: id };
}

/**
 * Selection over the [data-id] elements inside root, whatever root redraws to; each poster tile
 * gains a checkbox beside its link. Returns the Select button, which the page lists for the top bar,
 * and the action bar to place after root.
 */
export function selection(ctx: Ctx, kind: SelectKind, root: HTMLElement) {
  const adult = ctx.profile.kind === "adult";
  let picked: ReadonlySet<string> = new Set<string>();
  let anchor: string | undefined;
  let on = false;
  const tiles = () => [...root.querySelectorAll<HTMLElement>("[data-id]")];
  const idOf = (el: Element) => (el as HTMLElement).dataset.id!;
  const count = h("span.grow", { role: "status" });
  const ids = () =>
    tiles()
      .map(idOf)
      .filter((id) => picked.has(id));

  const paint = () => {
    for (const t of tiles()) {
      if (on) {
        t.setAttribute("role", "option");
        t.setAttribute("aria-selected", String(picked.has(idOf(t))));
      } else {
        t.removeAttribute("role");
        t.removeAttribute("aria-selected");
      }
    }
    [root, ...root.querySelectorAll(".grid, ol")].forEach((g) => {
      if (!g.matches(".grid, ol")) return;
      if (on) g.setAttribute("role", "listbox");
      else g.removeAttribute("role");
      if (on) g.setAttribute("aria-multiselectable", "true");
      else g.removeAttribute("aria-multiselectable");
    });
    count.textContent = `${picked.size} selected`;
    for (const b of bar.querySelectorAll<HTMLButtonElement>("button.act"))
      b.disabled = !picked.size;
  };
  // The checkbox is the link's sibling, in a wrapper it is placed over, since a link may not hold a button.
  const boxes = () => {
    for (const t of root.querySelectorAll<HTMLElement>("a.poster[data-id]")) {
      if (t.parentElement!.matches(".seltile")) continue;
      const wrap = h("div.seltile");
      t.replaceWith(wrap);
      wrap.append(
        t,
        h(
          "button.selbox",
          {
            type: "button",
            "aria-label": `Select ${t.querySelector("b")?.textContent ?? ""}`,
            onclick: () => enter(t),
          },
          h("span", { "aria-hidden": "true" }),
        ),
      );
    }
  };
  const watch = new MutationObserver(() => (boxes(), on && paint()));
  watch.observe(root, { childList: true, subtree: true });

  const tileOf = (e: Event) => {
    const t = (e.target as Element).closest<HTMLElement>("[data-id]");
    return t && root.contains(t) ? t : undefined;
  };
  // Cmd/Ctrl- and Shift-click would open a tab or window, and Shift-press extend the text selection.
  const click = (e: MouseEvent) => {
    const t = tileOf(e);
    if (!t) return;
    e.preventDefault();
    e.stopPropagation();
    ({ picked, anchor } = clickPick(tiles().map(idOf), picked, anchor, idOf(t), e.shiftKey));
    paint();
  };
  const press = (e: MouseEvent) => e.shiftKey && tileOf(e) && e.preventDefault();
  const key = (e: KeyboardEvent) => {
    const el = e.target as Element;
    // A dialog or menu the bar opened handles its own keys.
    if (el.closest?.("[role=dialog], [role=menu]")) return;
    if (e.key === "Escape") return leave();
    const typing = el.closest?.("input, textarea, select");
    if (!typing && e.key.toLowerCase() === "a" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      picked = new Set([...picked, ...tiles().map(idOf)]);
      paint();
    }
  };

  /** Enters with tile t picked, if given; the hidden control that entered hands focus to a tile. */
  function enter(t?: HTMLElement) {
    on = true;
    if (t) {
      anchor = idOf(t);
      picked = new Set([anchor]);
    }
    toggle.hidden = true;
    bar.hidden = false;
    root.classList.add("selecting");
    root.addEventListener("click", click, true);
    root.addEventListener("mousedown", press, true);
    document.addEventListener("keydown", key);
    window.addEventListener("hashchange", leave, { once: true });
    paint();
    (t ?? root.querySelector<HTMLElement>("a[data-id], [data-id] button") ?? done).focus();
  }
  function leave() {
    const fromBar = bar.contains(document.activeElement);
    on = false;
    picked = new Set();
    anchor = undefined;
    toggle.hidden = false;
    bar.hidden = true;
    root.classList.remove("selecting");
    root.removeEventListener("click", click, true);
    root.removeEventListener("mousedown", press, true);
    document.removeEventListener("keydown", key);
    window.removeEventListener("hashchange", leave);
    paint();
    if (fromBar) toggle.focus();
  }
  const toggle = ib("Select", "select", () => enter(), 22);
  toggle.classList.add("inbar");

  const act = (label: string, run: (itemIds: string[]) => Promise<unknown>, mark?: SVGElement) =>
    h(
      "button.btn.s.act",
      {
        type: "button",
        onclick: guard(async () => {
          await run(ids());
          leave();
          refresh();
        }),
      },
      mark ?? null,
      label,
    );
  const watched = (watched: boolean) => (itemIds: string[]) => markWatched(ctx, itemIds, watched);
  const forMenu =
    adult &&
    KIDS.includes(kind) &&
    menu(
      h("button.btn.s.act", { type: "button" }, "For", icon("down", 14)),
      "For",
      audienceRows(undefined, async (audience) => {
        await ok(ctx.api.PUT("/items/audience/batch", { body: { itemIds: ids(), audience } }));
        leave();
        refresh();
      }),
    );
  const list = kind in PLAYLIST ? PLAYLIST[kind as keyof typeof PLAYLIST] : undefined;
  const adds = list
    ? [addAllToPlaylist(ctx, ids, list), addAllToStation(ctx, ids, list)].map(
        (b) => (b?.classList.add("act"), b),
      )
    : [];

  const done = h("button.btn.p", { type: "button", onclick: () => leave() }, "Done");
  const bar = h(
    "div.selbar",
    { role: "toolbar", "aria-label": "Selection", hidden: true },
    count,
    WATCHED.includes(kind) && act("Mark watched", watched(true), watchIcon("watched")),
    WATCHED.includes(kind) && act("Mark unwatched", watched(false), watchIcon("unwatched")),
    forMenu,
    ...adds,
    done,
  );
  boxes();
  return { toggle, bar };
}
