/**
 * What the seek bar and clock show. The element reads 0 until it has loaded and moved to where
 * the stream was attached, so the pending start stands in until it reports a position.
 */
export function barAt(o: { elementMs: number; pendingMs?: number; durationS: number }) {
  const ms = o.pendingMs !== undefined && o.elementMs === 0 ? o.pendingMs : o.elementMs;
  return { c: ms / 1000, d: o.durationS, ms };
}
