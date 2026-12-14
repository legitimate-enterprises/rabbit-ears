// What the Preferences page gives its panes: whether a section was picked, how to save the
// adult's own preferences, and where to show a failure.
import { createContext, useContext } from "react";
import type { Schemas } from "@rabbit-ears/core";

export interface Prefs {
  /** A section was named; a heading takes focus when it is. */
  picked: boolean;
  /** Saves the active profile's preferences and reads /me again, as /me changed. */
  save(body: Schemas["ProfilePreferences"]): Promise<void>;
  /** Shows a failure at the foot of the pane. */
  fail(x: unknown): void;
}

export const PrefsContext = createContext<Prefs | null>(null);

export function usePrefs(): Prefs {
  const p = useContext(PrefsContext);
  if (!p) throw new Error("usePrefs outside Preferences");
  return p;
}
