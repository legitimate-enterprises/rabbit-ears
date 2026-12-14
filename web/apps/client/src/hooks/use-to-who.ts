import { useCallback } from "react";
import { useNavigate } from "react-router";

/** A path Who's watching may return to: this app's own, never another origin's. */
export const safeThen = (then: string | null) => (then && /^\/(?!\/)/.test(then) ? then : "/");

/**
 * Puts Who's watching in place of the current page, which a pick returns to; given a profile,
 * Who's watching picks it at once.
 */
export function useToWho() {
  const navigate = useNavigate();
  return useCallback(
    (pick?: string) => {
      const here = location.pathname + location.search;
      void navigate(`/who?then=${encodeURIComponent(here)}${pick ? `&pick=${pick}` : ""}`, {
        replace: true,
      });
    },
    [navigate],
  );
}
