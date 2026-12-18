// A TMDB title's page in Discover: what it is, its state, and Request: one button for a movie, a
// checklist of the seasons not yet in the library or requested for a show.
import { useState } from "react";
import { Link, useParams } from "react-router";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { ApiError, ok, type Schemas } from "@rabbit-ears/core";
import { placeholderKind } from "@rabbit-ears/core/artwork";
import { airDate, join, plural, runtime } from "@rabbit-ears/core/format";
import { Art, ErrorLine, Icon, messageOf } from "@rabbit-ears/web-ui";
import { Headline, Meta, Synopsis } from "../components/detail-parts";
import { BackLink } from "../components/tile";
import { useSession } from "../session";
import { Attribution, POLL, Stat, STATUS_LABEL, tintOf } from "./cards";

type Details = Schemas["DiscoverDetails"] & { reason?: string };

const requestError = (e: unknown) =>
  e instanceof ApiError && e.code === "available"
    ? "This title is already in the library."
    : e instanceof ApiError && e.code === "request_declined"
      ? "This title’s request was declined."
      : messageOf(e);

export default function DiscoverTitlePage({ kind }: { kind: "movie" | "show" }) {
  const { api } = useSession();
  const qc = useQueryClient();
  const tmdbId = Number(useParams().tmdbId);
  const key = ["discover", kind, tmdbId];
  const { data: d } = useSuspenseQuery({
    queryKey: key,
    queryFn: async (): Promise<Details> => {
      const params = { params: { path: { tmdbId } } };
      const t = await ok(
        kind === "movie"
          ? api.GET("/discover/movies/{tmdbId}", params)
          : api.GET("/discover/shows/{tmdbId}", params),
      );
      // The request's own page holds the reason; a reader who may not see it goes without.
      const why = t.request && ["declined", "failed"].includes(t.request.status);
      const reason = why
        ? await ok(
            api.GET("/requests/{requestId}", { params: { path: { requestId: t.request!.id } } }),
          ).then(
            (r) => r.reason,
            () => undefined,
          )
        : undefined;
      return { ...t, reason };
    },
    ...POLL,
  });
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const send = useMutation({
    mutationFn: (seasons?: number[]) =>
      ok(api.POST("/requests", { body: { kind, tmdbId, ...(seasons && { seasons }) } })),
    onSuccess: (r) =>
      qc.setQueryData<Details>(
        key,
        (old) =>
          old && {
            ...old,
            request: { id: r.id, status: r.status, mine: true },
            seasons: old.seasons.map((s) => ({
              ...s,
              requested: r.seasons.some((x) => x.number === s.number),
            })),
          },
      ),
    // A conflict means the title's state changed under the page.
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: key });
    },
  });

  const status = d.request?.status;
  const closed = status === "declined";
  const fresh = d.seasons.filter((s) => !s.available && !s.requested && picked.has(s.number));
  const toggle = (n: number) =>
    setPicked((p) => {
      const next = new Set(p);
      if (!next.delete(n)) next.add(n);
      return next;
    });
  const library = d.itemId ? (
    <Link className="btn s" to={`/${kind}/${d.itemId}`}>
      <span className="ok">
        <Icon name="check" size={16} />
      </span>
      Available
      <Icon name="ahead" size={16} />
    </Link>
  ) : null;
  // A movie shows any request that still holds it; a show, whose seasons say the rest, only a dead end.
  const badge =
    status && (kind === "movie" ? status !== "available" : closed || status === "failed") ? (
      <span className={`rstate c-${status}`}>{STATUS_LABEL[status]}</span>
    ) : null;
  const ask = (
    <button
      className="btn p"
      type="button"
      disabled={send.isPending || (kind === "show" && !fresh.length)}
      onClick={() => send.mutate(kind === "show" ? fresh.map((s) => s.number) : undefined)}
    >
      <Icon name="plus" size={16} />
      Request
    </button>
  );
  const lead = library ?? badge ?? (kind === "movie" ? ask : null);

  return (
    <>
      <BackLink to="/discover">Discover</BackLink>
      <div className="detail">
        <Art id={tintOf(tmdbId)} src={d.posterUrl} kind={placeholderKind(kind)} cls="poster220" />
        <div className="info">
          <Headline name={d.title} year={d.releaseDate?.slice(0, 4)} />
          <Meta>
            {runtime(d.runtimeMinutes)}
            {kind === "show" && d.seasons.length > 0 && plural(d.seasons.length, "season")}
            {d.genres.join(", ")}
            {kind === "movie" && !!d.releaseDate && `Released ${airDate(d.releaseDate)}`}
          </Meta>
          {lead ? (
            <div className="actions crow">
              <div className="lead">{lead}</div>
            </div>
          ) : null}
          {kind === "movie" ? (
            <ErrorLine message={send.error ? requestError(send.error) : undefined} />
          ) : null}
          {d.reason ? (
            <p className="reason">
              <b>Reason</b>
              {d.reason}
            </p>
          ) : null}
          <Synopsis text={d.overview} />
        </div>
      </div>
      {kind === "show" ? (
        <section aria-label="Seasons">
          <h2 className="sec">Seasons</h2>
          <ul className="seasons">
            {d.seasons.map((s) => {
              const held = s.available || s.requested;
              return (
                <li key={s.number}>
                  <label className={`season${held || closed ? " locked" : ""}`}>
                    <input
                      type="checkbox"
                      checked={held || picked.has(s.number)}
                      disabled={held || closed}
                      onChange={() => toggle(s.number)}
                    />
                    <span className="grow">
                      <b>{s.name || `Season ${s.number}`}</b>
                      <span className="sub">
                        {join(plural(s.episodes, "episode"), s.airDate?.slice(0, 4))}
                      </span>
                    </span>
                    {s.available ? (
                      <Stat status="available" />
                    ) : s.requested ? (
                      <Stat status={status ?? "pending"} />
                    ) : null}
                  </label>
                </li>
              );
            })}
          </ul>
          {closed ? null : (
            <div className="actions">
              {ask}
              <span className="sub" style={{ alignSelf: "center" }}>
                {fresh.length
                  ? `${plural(fresh.length, "season")} selected`
                  : "Nothing new to request"}
              </span>
            </div>
          )}
          <ErrorLine message={send.error ? requestError(send.error) : undefined} />
        </section>
      ) : null}
      <Attribution />
    </>
  );
}
