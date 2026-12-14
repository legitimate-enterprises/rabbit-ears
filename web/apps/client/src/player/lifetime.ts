import { useEffect, useRef } from "react";

/**
 * Runs start once per mounted component and the stop it returns on the real unmount. StrictMode's
 * rehearsal unmount and remount, which come back to back, neither stop nor start again: a playback
 * session started twice would have the server end the first.
 */
export function useLifetime(start: () => () => void) {
  const s = useRef<{ stop?: () => void; due?: ReturnType<typeof setTimeout> }>({});
  useEffect(() => {
    const st = s.current;
    clearTimeout(st.due);
    st.stop ??= start();
    return () => {
      st.due = setTimeout(() => {
        const stop = st.stop;
        st.stop = undefined;
        stop?.();
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount, by design
  }, []);
}
