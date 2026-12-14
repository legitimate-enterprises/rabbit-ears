// The tiles the browsing pages share beyond title posters: view tabs, collections, the play mark
// of Home's tiles, and people.
import type { ComponentProps, ReactNode } from "react";
import { Link } from "react-router";
import type { Schemas } from "@rabbit-ears/core";
import { artOf } from "@rabbit-ears/core/artwork";
import { plural } from "@rabbit-ears/core/format";
import { watchStatus } from "@rabbit-ears/core/watched";
import { Art, Icon } from "@rabbit-ears/web-ui";
import { WatchDot } from "./tile";

type Link = Omit<ComponentProps<typeof Link>, "to" | "className">;

/** A page's views as a row of links, each its own route; none for a single view. */
export function ViewTabs({
  views,
}: {
  views: ([label: string, to: string, current: boolean] | false)[];
}) {
  const tabs = views.filter((v) => v !== false);
  if (tabs.length < 2) return null;
  return (
    <nav className="vt" aria-label="View">
      {tabs.map(([label, to, current]) => (
        <Link key={label} to={to} aria-current={current ? "page" : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  );
}

function Poster({
  to,
  link,
  name,
  lines,
  children,
}: {
  to: string;
  link?: Link;
  name: string;
  lines: string[];
  children: ReactNode;
}) {
  return (
    <Link className="poster" to={to} {...link}>
      {children}
      <b>{name}</b>
      {lines.map((l) => (
        <span key={l} className="sub">
          {l}
        </span>
      ))}
    </Link>
  );
}

export function CollectionTile({ c }: { c: Schemas["Collection"] }) {
  const status = watchStatus({
    total: c.movieCount,
    watched: c.movieCount - c.unwatchedCount,
    started: c.inProgress,
  });
  return (
    <Poster to={`/collection/${c.id}`} name={c.name} lines={[plural(c.movieCount, "movie")]}>
      <Art id={c.id} src={artOf(c.posterUrl)} kind="collection" cls="p">
        <WatchDot status={status} />
      </Art>
    </Poster>
  );
}

/** A play arrow in a translucent circle, centered over a tile's art; the tile plays when activated. */
export const PlayMark = () => (
  <span className="playmark">
    <Icon name="play" size={20} />
  </span>
);

/** A colored circle, painted with the headshot when the provider has one, name and role below. */
export function PersonTile({ p, role }: { p: Schemas["Person"]; role?: string }) {
  return (
    <Link className="person" to={`/person/${p.id}`}>
      <Art id={p.id} src={p.headshotUrl} kind="person" cls="face" />
      <b>{p.name}</b>
      {role ? <span className="sub">{role}</span> : null}
    </Link>
  );
}
