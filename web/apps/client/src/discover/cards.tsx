// The pieces Discover's pages share: a title's poster card with its status, the status labels,
// the view tabs and TMDB's attribution.
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ok, type Schemas } from "@rabbit-ears/core";
import { placeholderKind } from "@rabbit-ears/core/artwork";
import { join } from "@rabbit-ears/core/format";
import { Art } from "@rabbit-ears/web-ui";
import { ViewTabs } from "../components/browse-tiles";
import { useSession } from "../session";
import "@rabbit-ears/web-ui/discover.css";

export type DiscoverTitle = Schemas["DiscoverTitle"];
type Status = Schemas["MediaRequestStatus"];

export const STATUS_LABEL: Record<Status, string> = {
  pending: "Requested",
  approved: "Approved",
  processing: "Processing",
  failed: "Failed",
  declined: "Declined",
  available: "Available",
};

/** What a page shows of a title's state: in the library, else its request's status. */
export const stateOf = (t: Pick<DiscoverTitle, "itemId" | "request">): Status | undefined =>
  t.itemId ? "available" : t.request?.status;

/** How a list of titles is read again: on a return to the window and every 30 s. */
export const POLL = { staleTime: 0, refetchOnWindowFocus: true, refetchInterval: 30_000 } as const;

export const kindLabel = (kind: string) => (kind === "movie" ? "Movie" : "TV");

export const captionOf = (t: { kind: string; releaseDate?: string }) =>
  join(kindLabel(t.kind), t.releaseDate?.slice(0, 4));

/** What colors a title's placeholder: its TMDB id's digits, which end the way a tint reads. */
export const tintOf = (tmdbId: number) => String(tmdbId).padStart(2, "0");

/** The page of a title in Discover. */
export const titlePath = (t: Pick<DiscoverTitle, "kind" | "tmdbId">) =>
  `/discover/${t.kind}/${t.tmdbId}`;

/** A poster linking to the library's page for a title it has, else to Discover's. */
export function DiscoverCard({ t }: { t: DiscoverTitle }) {
  const state = stateOf(t);
  return (
    <Link className="poster" to={t.itemId ? `/${t.kind}/${t.itemId}` : titlePath(t)}>
      <Art
        id={tintOf(t.tmdbId)}
        src={t.posterUrl}
        kind={placeholderKind(t.kind)}
        cls="p"
        exposed={!!state}
      >
        {state ? <span className={`badge c-${state}`}>{STATUS_LABEL[state]}</span> : null}
      </Art>
      <b>{t.title}</b>
      <span className="sub">{captionOf(t)}</span>
    </Link>
  );
}

/** A status as a tag, as a list shows it beside a title. */
export const Stat = ({ status }: { status: Status }) => (
  <span className={`stat c-${status}`}>{STATUS_LABEL[status]}</span>
);

export const DiscoverTabs = ({ current }: { current: "browse" | "requests" }) => (
  <ViewTabs
    views={[
      ["Browse", "/discover", current === "browse"],
      ["My requests", "/discover/requests", current === "requests"],
    ]}
  />
);

/** TMDB's notice, as its terms require at the foot of every page that shows its data. */
export function Attribution() {
  const { api } = useSession();
  const { data } = useQuery({
    queryKey: ["attribution"],
    queryFn: () => ok(api.GET("/attribution")),
  });
  if (!data) return null;
  return (
    <p className="sub attrib">
      {data.text}{" "}
      <a href={data.url} target="_blank" rel="noreferrer">
        {data.provider}
      </a>
    </p>
  );
}
