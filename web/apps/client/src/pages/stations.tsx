// Stations: every station the profile sees, a section per kind.
import { KIND } from "@rabbit-ears/core/format";
import type { Schemas } from "@rabbit-ears/core";
import { StationGrid, useStations } from "../components/station-tile";

export default function StationsPage() {
  const all = useStations();
  const kinds = (Object.keys(KIND) as Schemas["PlaylistKind"][]).filter((k) =>
    all.some((s) => s.kind === k),
  );
  return (
    <>
      {/* The top bar's section navigation names the page; the heading is for assistive technology. */}
      <h1 className="hidden">Stations</h1>
      {kinds.length ? (
        kinds.map((k) => (
          <section key={k} aria-label={KIND[k]}>
            <h2 className="sec">{KIND[k]}</h2>
            <StationGrid stations={all.filter((s) => s.kind === k)} kind={k} />
          </section>
        ))
      ) : (
        <p className="sub">No stations yet.</p>
      )}
    </>
  );
}
