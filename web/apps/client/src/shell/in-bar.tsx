// A page's controls that ride in the top bar beside search, as Select does: the bar holds a
// slot, and a page portals into it while mounted.
import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const InBarSlot = createContext<HTMLElement | null>(null);

/** Shows children in the top bar's slot; nothing on a page drawn without the bar. */
export function InBar({ children }: { children: ReactNode }) {
  const slot = useContext(InBarSlot);
  return slot ? createPortal(children, slot) : null;
}
