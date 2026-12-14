// What this browser remembers for the client, apart from the device token.
import { SECTION_KINDS } from "./sections";

export interface Remember {
  profile: boolean;
  skipPin: boolean;
}
const rememberKey = (account: string) => `rabbit-ears.remember.${account}`;
/** This browser's Remember profile and Skip PIN for the adult signed in on it; both on until set. */
export function remembered(account: string): Remember {
  try {
    const v = JSON.parse(localStorage.getItem(rememberKey(account)) ?? "{}");
    return { profile: v.profile !== false, skipPin: v.skipPin !== false };
  } catch {
    return { profile: true, skipPin: true };
  }
}
export function remember(account: string, r: Remember) {
  try {
    localStorage.setItem(rememberKey(account), JSON.stringify(r));
  } catch {
    /* storage blocked: the defaults stand */
  }
}

/** Carries a lock or a pick to this browser's other tabs, which share its device. */
export const profileTabs = new BroadcastChannel("rabbit-ears.profile");

export const SECTIONS_KEY = "rabbit-ears.sections";

/** The sections to show for the server's library kinds; every one while the kinds are unknown. */
export const visibleSections = (kinds?: string[]): Set<string> =>
  new Set(kinds ? SECTION_KINDS.filter((k) => kinds.includes(k)) : SECTION_KINDS);

/** The last answer on this browser, so a later load does not show entries and then take them away. */
export function rememberedSections(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? "null");
    return visibleSections(Array.isArray(v) ? v : undefined);
  } catch {
    return visibleSections();
  }
}

export function rememberSections(kinds: string[]) {
  try {
    localStorage.setItem(SECTIONS_KEY, JSON.stringify(kinds));
  } catch {
    /* storage blocked: the answer lasts until reload */
  }
}
