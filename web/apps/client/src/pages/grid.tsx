// Not yet ported. Old: web/src/viewer/pages/grid.ts (grid), viewer/select.ts, viewer/controls.ts.
// Live events the old route followed: WATCHED, station, playlist, library. Old e2e: viewer.e2e.ts, select.e2e.ts, favorites.e2e.ts, audience.e2e.ts, editions.e2e.ts.
import { NotPorted } from "../components/not-ported";

export default function GridPage({ kind }: { kind: "tv" | "movies" }) {
  return <NotPorted name={kind === "tv" ? "TV" : "Movies"} />;
}
