// Shuffle of a show, season or collection: one order drawn when it is pressed,
// which the player follows to its end in place of the server's up next.
import type { Item } from "./data";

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
