// The pieces most viewer pages are built of: a title's poster tile with its watched dot, a
// back link, and a labeled section.
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { Schemas } from "@rabbit-ears/core";
import { artKey, placeholderKind } from "@rabbit-ears/core/artwork";
import { title } from "@rabbit-ears/core/data";
import { episodeSubOut, movieSub, showSub } from "@rabbit-ears/core/format";
import type { WatchStatus } from "@rabbit-ears/core/watched";
import { Art, Icon } from "@rabbit-ears/web-ui";

type Item = Schemas["Item"];

/**
 * The subline of an item as a tile out of context shows it: a movie's, a show's, an episode's
 * with its show's name. seasons gives a show's season count when known.
 */
export const captionOf = (i: Item, seasons?: number) =>
  i.kind === "movie"
    ? movieSub(i)
    : i.kind === "episode"
      ? episodeSubOut(i, i.showTitle)
      : showSub(i, seasons);

/** The mark on a tile's art: a full dot for unwatched, a half one for partial, none once watched. */
export function WatchDot({ status }: { status: WatchStatus }) {
  if (status === "watched") return null;
  return (
    <span
      className={status === "partial" ? "dot half" : "dot"}
      role="img"
      aria-label={status === "partial" ? "Partly watched" : "Unwatched"}
    />
  );
}

/** A poster linking to the item's details, title and caption beneath; mark is drawn over its art. */
export function Tile({ item, caption, mark }: { item: Item; caption: string; mark?: ReactNode }) {
  return (
    <Link className="poster" to={`/${item.kind}/${item.id}`}>
      <Art id={item.id} src={artKey(item)} kind={placeholderKind(item.kind)} cls="p">
        {mark}
      </Art>
      <b>{title(item)}</b>
      <span className="sub">{caption}</span>
    </Link>
  );
}

export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link className="back" to={to}>
      <Icon name="back" size={16} />
      {children}
    </Link>
  );
}

export function Section({ label, children }: { label: string; children: ReactNode }) {
  return <section aria-label={label}>{children}</section>;
}
