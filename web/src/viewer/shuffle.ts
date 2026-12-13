// Shuffle of a show, season or collection: one order drawn when it is pressed,
// which the player follows to its end in place of the server's up next. The run
// lives in this page load only, as the music queue does; a play reached any other
// way than through the run ends it.
import { epCode, epTitle, title, type Ctx, type Item } from "./data";
import { h } from "../shared/dom";
import { join } from "./format";
import { guard, icon } from "./ui";

let run: { id: string; title: string }[] = [];

/** Every x once, in a uniformly random order. */
export function permute<T>(xs: T[], random = Math.random): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Every playable item of scope once, in a uniformly random order. */
export const shuffled = (scope: Item[], random = Math.random): Item[] =>
  permute(
    scope.filter((i) => !i.unavailable),
    random,
  );

// pos=0 starts each from the beginning, where an absent position resumes; no edition plays the default.
const href = (n: number) => `#/play/${run[n].id}?pos=0&shuffle=${n}`;

/** One title of a shuffle's run. */
export interface Pick {
  id: string;
  title: string;
}

/** A Shuffle button, an icon alone, whose press draws a run from the titles load answers. */
export function shuffleOf(ctx: Ctx, load: () => Promise<Pick[]>) {
  return h(
    "button.btn.s.ico",
    {
      type: "button",
      "aria-label": "Shuffle",
      title: "Shuffle",
      onclick: guard(async () => {
        const all = await load();
        if (!all.length) return;
        run = permute(all);
        ctx.go(href(0));
      }),
    },
    icon("shuffle", 16),
  );
}

/** Shuffle for scope, its episodes named under show as the server's up next names them; null when nothing in it plays. */
export function shuffleButton(ctx: Ctx, scope: Item[], show?: Item) {
  if (!scope.some((i) => !i.unavailable)) return null;
  return shuffleOf(ctx, async () =>
    scope
      .filter((i) => !i.unavailable)
      .map((i) => ({
        id: i.id,
        title: show ? join(title(show), epCode(i), epTitle(i)) : title(i),
      })),
  );
}

/**
 * What follows the player's item in the run its query names: undefined after the run's last
 * item or once the run is gone. A query outside a run ends the run and answers null.
 */
export function runNext(itemId: string, query: URLSearchParams) {
  if (!query.has("shuffle")) {
    run = [];
    return null;
  }
  const n = Number(query.get("shuffle"));
  return run[n]?.id === itemId && run[n + 1]
    ? { href: href(n + 1), title: run[n + 1].title }
    : undefined;
}
