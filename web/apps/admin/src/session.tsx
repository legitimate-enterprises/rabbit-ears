// The signed-in admin as every admin page sees it.
import { createContext, useContext } from "react";
import type { Api, Schemas } from "@rabbit-ears/core";

export interface AdminSession {
  api: Api;
  me: Schemas["Me"];
  health: Schemas["Health"];
  /** Signs this device out, then shows sign in. */
  signOut(): void;
}

export const SessionContext = createContext<AdminSession | null>(null);

export function useAdmin(): AdminSession {
  const s = useContext(SessionContext);
  if (!s) throw new Error("useAdmin outside a signed-in admin page");
  return s;
}

/** Leaves this app for a page of the client; tests watch it, as jsdom cannot navigate. */
export const leave = {
  to: (url: string, replace = false) => (replace ? location.replace(url) : location.assign(url)),
};

/** Leaves for the client's Who's watching, which returns here once a pick unlocks the device. */
export const toWho = () =>
  leave.to(`/who?then=${encodeURIComponent(location.pathname + location.search)}`, true);

/** Leaves for the client: only an admin acting as themselves may use these pages. */
export const toClient = () => leave.to("/", true);
