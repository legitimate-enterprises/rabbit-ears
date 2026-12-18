// Discover: TMDB's five rows of titles to browse, or what a typed query finds, each marked with
// what the library and the requests say of it. The box keeps its query in ?q=.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ApiError, ok } from "@rabbit-ears/core";
import { SEARCH_DEBOUNCE_MS } from "@rabbit-ears/core/copy";
import { messageOf } from "@rabbit-ears/web-ui";
import { Section } from "../components/tile";
import { useSession } from "../session";
import { Attribution, DiscoverCard, DiscoverTabs, POLL, type DiscoverTitle } from "./cards";

const ROW_LABELS: Record<string, string> = {
  trending: "Trending",
  popular_movies: "Popular movies",
  popular_shows: "Popular shows",
  upcoming_movies: "Upcoming movies",
  upcoming_shows: "Upcoming shows",
};

const keyOf = (t: DiscoverTitle) => `${t.kind}-${t.tmdbId}`;

/** A query's answer, else its error or a loading line. */
function Await<T>({
  q,
  children,
  fail = messageOf,
}: {
  q: { data?: T; error: unknown };
  children: (data: T) => ReactNode;
  fail?: (e: unknown) => string;
}) {
  if (q.data) return children(q.data);
  if (q.error)
    return (
      <p className="err" role="alert">
        {fail(q.error)}
      </p>
    );
  return <p className="sub">Loading</p>;
}

function Rows() {
  const { api } = useSession();
  const rows = useQuery({
    queryKey: ["discover", "rows"],
    queryFn: () => ok(api.GET("/discover")),
    ...POLL,
  });
  return (
    <Await q={rows}>
      {({ rows }) =>
        rows
          .filter((r) => r.titles.length)
          .map((r) => (
            <Section key={r.id} label={ROW_LABELS[r.id] ?? r.id}>
              <div className="rowhead">
                <h2>{ROW_LABELS[r.id] ?? r.id}</h2>
              </div>
              <div className="strip">
                {r.titles.map((t) => (
                  <DiscoverCard key={keyOf(t)} t={t} />
                ))}
              </div>
            </Section>
          ))
      }
    </Await>
  );
}

const searchFailed = (e: unknown) =>
  e instanceof ApiError && e.code === "upstream_unavailable"
    ? "Search is unavailable right now. Try again in a moment."
    : messageOf(e);

function Results({ q }: { q: string }) {
  const { api } = useSession();
  const found = useQuery({
    queryKey: ["discover", "search", q],
    queryFn: () => ok(api.GET("/discover/search", { params: { query: { q } } })),
    placeholderData: keepPreviousData,
    ...POLL,
  });
  return (
    <Await q={found} fail={searchFailed}>
      {({ titles }) => {
        const group = (label: string, kind: string) => {
          const of = titles.filter((t) => t.kind === kind);
          return of.length ? (
            <Section label={label}>
              <h2 className="sec">{label}</h2>
              <div className="grid">
                {of.map((t) => (
                  <DiscoverCard key={keyOf(t)} t={t} />
                ))}
              </div>
            </Section>
          ) : null;
        };
        return titles.length ? (
          <>
            {group("Movies", "movie")}
            {group("TV", "show")}
          </>
        ) : (
          <p className="sub">{`Nothing matches “${q}”.`}</p>
        );
      }}
    </Await>
  );
}

export default function DiscoverPage() {
  const initial = useSearchParams()[0].get("q") ?? "";
  const [value, setValue] = useState(initial);
  const [q, setQ] = useState(initial.trim());
  const typing = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(typing.current), []);
  const search = (text: string) => {
    clearTimeout(typing.current);
    const t = text.trim();
    setQ(t);
    // Not a navigation: a new address remounts the page and takes the box's focus with it.
    history.replaceState(
      history.state,
      "",
      t ? `${location.pathname}?q=${encodeURIComponent(t)}` : location.pathname,
    );
  };
  return (
    <>
      <div className="titlerow">
        <h1>Discover</h1>
        <DiscoverTabs current="browse" />
      </div>
      <form
        className="dsearch"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          search(value);
        }}
      >
        <input
          className="in"
          type="search"
          aria-label="Search Discover"
          placeholder="Search movies and TV to request"
          value={value}
          onChange={(e) => {
            const v = e.target.value;
            setValue(v);
            clearTimeout(typing.current);
            typing.current = setTimeout(() => search(v), SEARCH_DEBOUNCE_MS);
          }}
        />
      </form>
      {q ? <Results q={q} /> : <Rows />}
      <Attribution />
    </>
  );
}
