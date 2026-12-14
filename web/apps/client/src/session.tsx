// The signed-in device as every page sees it: the API, who it is, the server's health and the
// profile it acts as. Core's viewer functions take a Session as their ViewerCtx.
import { createContext, useContext } from "react";
import type { Api, Schemas } from "@rabbit-ears/core";

export type Me = Schemas["Me"];

export interface Session {
  api: Api;
  me: Me;
  health: Schemas["Health"];
  /** The profile this device currently acts as. */
  profile: Schemas["Account"];
  /** Signs this device out, then shows sign in. */
  signOut(): void;
  /** Opens Who's watching, which a pick returns from to the page shown now. */
  switchProfile(): void;
  /** Reads /me again and every query after it, so every page answers as the active profile. */
  reload(): Promise<void>;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error("useSession outside a signed-in page");
  return s;
}
