// Which section of Preferences, which page of it and which id an address names.
export const SECTIONS = {
  browsing: "Browsing",
  playback: "Playback",
  "this-browser": "This browser",
  friends: "Friends",
  household: "Household",
  account: "Account",
  "whats-new": "What’s new",
  troubleshooting: "Troubleshooting",
} as const;
export type Section = keyof typeof SECTIONS;
export type HouseholdPage = "add-kid" | "add-adult" | "kid";
export type Sub = "password" | "pin" | HouseholdPage;

const PAGES: Partial<Record<Section, readonly Sub[]>> = {
  account: ["password", "pin"],
  household: ["add-kid", "add-adult", "kid"],
};

/**
 * The section, its page and that page's id a /preferences/<section>[/<page>[/<id>]] address
 * names, as its path segments after /preferences. One named is picked; none, or one unknown, is
 * Browsing unpicked, which a phone-width window shows as the list of sections alone.
 */
export function prefsRoute(args: string[]): {
  section: Section;
  sub?: Sub;
  id?: string;
  picked: boolean;
} {
  const [s, page, id] = args;
  if (!(s in SECTIONS)) return { section: "browsing", picked: false };
  const section = s as Section;
  // A kid's page names the kid.
  const sub = PAGES[section]?.find((p) => p === page && (p !== "kid" || !!id));
  return { section, sub, id: sub === "kid" ? id : undefined, picked: true };
}
