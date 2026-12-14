// The pieces a title's details page is laid out with: the header's lines, the key/value list, the
// episode row, and the Next and Previous cards that end a page.
import { Fragment, type MouseEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ok, type Api, type Schemas } from "@rabbit-ears/core";
import { artKey } from "@rabbit-ears/core/artwork";
import {
  inProgress,
  resumeFraction,
  title,
  type Item,
  type WatchState,
} from "@rabbit-ears/core/data";
import { episodeSub, formatParts, left, SEP } from "@rabbit-ears/core/format";
import { mbps, resolutionLabel } from "@rabbit-ears/core/quality";
import { watchStatus } from "@rabbit-ears/core/watched";
import { Art, Icon } from "@rabbit-ears/web-ui";
import { deviceSnapshot } from "../player/device";
import { useSession } from "../session";
import { WatchDot } from "./tile";
import { WatchedBar } from "./watched-bar";

export const seasonName = (se: Item) =>
  se.seasonNumber === 0 ? "Specials" : `Season ${se.seasonNumber}`;

export const Synopsis = ({ text }: { text?: string }) =>
  text ? <p className="synopsis">{text}</p> : null;

/** The detail header's title: "name (YYYY)" and the rating badge, which is the only badge. */
export function Headline({
  name,
  year,
  rating,
  cls = "big",
}: {
  name: string;
  year?: string | number;
  rating?: string;
  cls?: string;
}) {
  return (
    <h1 className={cls}>
      {year ? `${name} (${year})` : name}
      {rating ? (
        <>
          {" "}
          <span className="rated">{rating}</span>
        </>
      ) : null}
    </h1>
  );
}

/** The line under the title: its bits joined by a separator; a bit that is not there leaves no mark. */
export function Meta({ children }: { children: (ReactNode | false | undefined | null)[] }) {
  const bits = children.filter(Boolean);
  return (
    <div className="meta">
      {bits.map((b, i) => (
        <Fragment key={i}>
          {i ? (
            <span className="sep" aria-hidden="true">
              {SEP.trim()}
            </span>
          ) : null}
          {typeof b === "string" ? <span>{b}</span> : b}
        </Fragment>
      ))}
    </div>
  );
}

/** The line above a title: each part a link, joined by the separator. */
export function Crumb({ parts }: { parts: [label: string, to: string][] }) {
  return (
    <div className="crumb">
      {parts.map(([label, to], i) => (
        <Fragment key={to}>
          {i ? SEP : ""}
          <Link to={to}>{label}</Link>
        </Fragment>
      ))}
    </div>
  );
}

/** Sub-line 2: icon and text for the file Play uses; hidden when the file has nothing to say. */
export function FormatLine({ tracks }: { tracks: Parameters<typeof formatParts>[0] }) {
  const parts = formatParts(tracks);
  return (
    <div className="fmt" hidden={!parts.length}>
      {parts.map((p) => (
        <span key={p.icon}>
          <Icon name={p.icon} size={16} />
          {p.text}
        </span>
      ))}
    </div>
  );
}

/** Labeled rows of details; a row without a value is left out. */
export function Kv({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="kv">
      {rows
        .filter(([, v]) => v)
        .map(([k, v]) => (
          <Fragment key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </Fragment>
        ))}
    </dl>
  );
}

type File = Schemas["MediaFile"];

/**
 * The Video row's line for file f of itemId: resolution, HDR, codec and bitrate, then what the
 * server's playability answer says play would do on this device. Nothing until the file has a
 * video track; the snapshot is the one play starts with.
 */
export function useVideoLine(itemId: string, f?: File): ReactNode {
  const { api } = useSession();
  const v = f?.tracks.find((t) => t.kind === "video");
  const verdict = useQuery({
    queryKey: ["playability", itemId, f?.id],
    queryFn: async () =>
      ok(
        api.POST("/items/{itemId}/playability", {
          params: { path: { itemId } },
          body: await deviceSnapshot(),
        }),
      ).then(
        (p) => p.verdict as string,
        () => "",
      ),
    enabled: !!v,
  });
  if (!f || !v || verdict.data === undefined) return undefined;
  const direct = verdict.data === "direct_play";
  return (
    <span>
      {[
        v.width && v.height ? resolutionLabel(v.width, v.height) : "",
        v.hdrFormat?.toUpperCase().replace("_", " "),
        v.codec.toUpperCase(),
        f.bitrate ? mbps(f.bitrate) : "",
      ]
        .filter(Boolean)
        .join(" - ") + " - "}
      <span className={direct ? "ok" : "warn"}>
        {direct
          ? "Direct play on this device"
          : verdict.data
            ? "Converted for this device"
            : "No way to play this on this device"}
      </span>
    </span>
  );
}

export const mediaFiles = async (api: Api, itemId: string) =>
  (await ok(api.GET("/media-files", { params: { query: { itemId } } }))).items as File[];

/**
 * The section that ends a title's page, one card each: what is next, then what came before. A
 * card takes the current page's place in history so Back skips it.
 */
export function Neighbors<T>({
  noun,
  next,
  previous,
  card,
}: {
  noun: "film" | "episode" | "video";
  next?: T;
  previous?: T;
  card: (x: T) => ReactNode;
}) {
  const navigate = useNavigate();
  const replace = (e: MouseEvent) => {
    const a = (e.target as Element).closest("a");
    if (!a || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    void navigate(a.getAttribute("href")!, { replace: true });
  };
  return (
    <>
      {(
        [
          ["Next", next],
          ["Previous", previous],
        ] as const
      ).map(([dir, x]) =>
        x ? (
          <section aria-label={`${dir} ${noun}`} key={dir}>
            <h2 className="sec">{`${dir} ${noun}`}</h2>
            <div className={noun === "episode" ? "eps" : "strip"} onClickCapture={replace}>
              {card(x)}
            </div>
          </section>
        ) : null,
      )}
    </>
  );
}

/** An episode as a row: its still, name, line and synopsis; numbered inside its season. */
export function EpisodeRow({
  e,
  w,
  current,
  numbered,
}: {
  e: Item;
  w?: WatchState;
  current?: boolean;
  numbered?: boolean;
}) {
  const frac = resumeFraction(w, (e.metadata?.runtimeMinutes ?? 0) * 60000);
  const rt = e.metadata?.runtimeMinutes;
  const marker = inProgress(w) ? left(rt, w!.positionMs) : undefined;
  const line = episodeSub(e);
  return (
    <Link className="ep" to={`/episode/${e.id}`} aria-current={current ? "true" : undefined}>
      <Art id={e.id} src={artKey(e)} kind="show" cls="thumb200" exposed={frac !== undefined}>
        <WatchDot status={watchStatus(w)} />
        {frac === undefined ? null : <WatchedBar fraction={frac} />}
      </Art>
      <span>
        <b>{numbered ? `${e.episodeNumber}. ${title(e)}` : title(e)}</b>
        <span className="sub">
          {line}
          {marker ? (
            <>
              {line ? SEP : ""}
              <span className="amber">{marker}</span>
            </>
          ) : null}
        </span>
        {e.metadata?.overview ? <span className="desc">{e.metadata.overview}</span> : null}
      </span>
    </Link>
  );
}
