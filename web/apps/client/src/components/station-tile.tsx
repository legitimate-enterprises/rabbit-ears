// A station as a tile, and a kind's stations as a grid: what Stations, a library's Stations view
// and Home's On now draw. The server decides what each is showing; these draw onAir as given.
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ok, paged, type Schemas } from "@rabbit-ears/core";
import {
  caption,
  onNowFraction,
  onNowName,
  stationKey,
  type Station,
} from "@rabbit-ears/core/stations";
import { Art, Icon, Logo } from "@rabbit-ears/web-ui";
import { useSession } from "../session";

type Kind = Schemas["PlaylistKind"];

/** A station kind's stations, or every kind's; read again when a station changes. */
export function useStations(kind?: Kind) {
  const { api } = useSession();
  return useSuspenseQuery({
    queryKey: ["stations", kind ?? "all"],
    queryFn: () =>
      paged((offset) =>
        ok(api.GET("/stations", { params: { query: { kind, limit: 200, offset } } })),
      ),
    meta: { live: ["station", "playlist"] },
  }).data;
}

const BADGES = { shared: "Shared", smart: "Smart Playlist" } as const;
const BADGE_ICONS = { shared: "users", smart: "sparkle" } as const;

/** The marks over a tile's art, Shared then Smart, then extra; none when there are none. */
export function StatusMarks({
  shared,
  smart,
  children,
}: {
  shared?: boolean;
  smart?: boolean;
  children?: ReactNode;
}) {
  const on = (["shared", "smart"] as const).filter((k) => ({ shared, smart })[k]);
  if (!on.length && !children) return null;
  return (
    <div className="marks">
      {on.map((k) => (
        <span key={k} role="img" aria-label={BADGES[k]} title={BADGES[k]}>
          <Icon name={BADGE_ICONS[k]} size={14} />
        </span>
      ))}
      {children}
    </div>
  );
}

/**
 * The station's own image, else the art of what is on, else of what is next, else its own tile
 * with its name.
 */
export function StationArt({
  s,
  cls,
  children,
}: {
  s: Station;
  cls: string;
  children?: ReactNode;
}) {
  const key = stationKey(s);
  return key ? (
    <Art id={s.id} src={key} kind="station" cls={cls}>
      {children}
    </Art>
  ) : (
    <div className={`art ${cls} ident`} aria-hidden="true">
      <Logo size={28} />
      <span>{s.name}</span>
      {children}
    </div>
  );
}

/** 16:9, square for music, captioned with what is on; on Home, named with its kind and barred. */
export function StationTile({ s, home = false }: { s: Station; home?: boolean }) {
  const done = home ? onNowFraction(s.onAir) : undefined;
  const music = s.kind === "music";
  return (
    <Link
      className={music ? "poster" : "wide"}
      to={home ? `/tune/${s.id}` : `/station/${s.id}`}
      aria-label={home ? `${music ? "Listen to" : "Watch"} ${onNowName(s)}` : undefined}
    >
      <StationArt s={s} cls={music ? "sq" : "st"}>
        <StatusMarks smart={s.smart} />
        {home ? (
          <span className="playmark">
            <Icon name="play" size={20} />
          </span>
        ) : null}
        {done === undefined ? null : (
          <div className="bar">
            <div style={{ width: `${Math.min(100, Math.max(0, done * 100))}%` }} />
          </div>
        )}
      </StationArt>
      <b>{home ? onNowName(s) : s.name}</b>
      {caption(s).map((l) => (
        <span key={l} className="sub">
          {l}
        </span>
      ))}
    </Link>
  );
}

/** The tiles of stations of one kind in a grid: 16:9, or square for music. */
export function StationGrid({ stations, kind }: { stations: Station[]; kind: Kind }) {
  return (
    <div className={kind === "music" ? "grid sq" : "grid st"}>
      {stations.map((s) => (
        <StationTile key={s.id} s={s} />
      ))}
    </div>
  );
}

/** A kind's stations as a grid, and for an adult a New station link: a library's Stations view. */
export function StationTiles({ kind }: { kind: Kind }) {
  const { profile } = useSession();
  const all = useStations(kind);
  return (
    <>
      <div className="filters">
        <span className="grow" />
        {profile.kind === "adult" ? (
          <Link className="btn s" to={`/station-new?kind=${kind}`}>
            <Icon name="plus" size={16} />
            New station
          </Link>
        ) : null}
      </div>
      <section aria-label="Stations">
        {all.length ? (
          <StationGrid stations={all} kind={kind} />
        ) : (
          <p className="sub">No stations yet.</p>
        )}
      </section>
    </>
  );
}
