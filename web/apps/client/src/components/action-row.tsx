// The controls of a details page: Play and what it plays as a span, then Shuffle, Watched,
// Favorite and More as one group. A phone gives Play and its span a row, the group the next.
import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { join } from "@rabbit-ears/core/format";
import { Icon, messageOf, toast } from "@rabbit-ears/web-ui";
import { startRun, type Pick } from "@rabbit-ears/core/shuffle-run";
import type { WatchTogether } from "./together-row";

export function ActionRow({
  play,
  span,
  shuffle,
  watch,
  fav,
  more,
}: {
  play?: ReactNode;
  span?: ReactNode;
  shuffle?: ReactNode;
  watch?: ReactNode;
  fav?: ReactNode;
  more?: ReactNode;
}) {
  return (
    <div className="actions crow">
      <div className="lead">
        {play}
        {span}
      </div>
      <div className="icons">
        {shuffle}
        {watch}
        {fav}
        {more}
      </div>
    </div>
  );
}

/** What a container's Play plays: "4 of 27" in bold, then the title; one line, cut to fit. */
export function PlaySpan({ head, name }: { head: string; name: string }) {
  return (
    <span className="span1" title={join(head, name)}>
      <b>{head}</b>
      {name && ` · ${name}`}
    </span>
  );
}

/**
 * The Play link to `to`. Inside a Watch together it reads Play together and plays for every
 * member instead of going to the player alone.
 */
export function PlayLink({
  to,
  label,
  together,
}: {
  to: string;
  label: string;
  together?: WatchTogether;
}) {
  return (
    <Link className="btn p" to={to} onClick={together?.play?.onClick}>
      <Icon name="play" size={16} />
      {together?.play?.label ?? label}
    </Link>
  );
}

/** Shuffle: an icon alone, whose press draws a run from picks and plays its first; none without picks. */
export function ShuffleButton({ picks }: { picks: Pick[] }) {
  const navigate = useNavigate();
  if (!picks.length) return null;
  return (
    <button
      className="btn s ico"
      type="button"
      aria-label="Shuffle"
      title="Shuffle"
      onClick={() => {
        try {
          void navigate(startRun(picks)!);
        } catch (x) {
          toast(messageOf(x));
        }
      }}
    >
      <Icon name="shuffle" size={16} />
    </button>
  );
}
