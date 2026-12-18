// The active profile's own requests, newest first, each with Withdraw.
import { Link } from "react-router";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { ok, type Schemas } from "@rabbit-ears/core";
import { placeholderKind } from "@rabbit-ears/core/artwork";
import { plural } from "@rabbit-ears/core/format";
import { Art, messageOf, toast } from "@rabbit-ears/web-ui";
import { useSession } from "../session";
import { Attribution, captionOf, DiscoverTabs, POLL, Stat, tintOf, titlePath } from "./cards";

type Request = Schemas["MediaRequest"];
const KEY = ["discover", "requests"];

function Row({ r, withdraw }: { r: Request; withdraw: () => void }) {
  const have = r.seasons.filter((s) => s.available).length;
  return (
    <li>
      <Art id={tintOf(r.tmdbId)} src={r.posterUrl} kind={placeholderKind(r.kind)} cls="mini" />
      <div className="what">
        <span className="line1">
          <Link to={titlePath(r)}>{r.title}</Link>
          <Stat status={r.status} />
        </span>
        <span className="sub">{captionOf(r)}</span>
        {r.seasons.length ? (
          <span className="sub">{`${have} of ${plural(r.seasons.length, "season")} available`}</span>
        ) : null}
        {r.reason ? (
          <span className="why">
            <b>Reason</b> {r.reason}
          </span>
        ) : null}
      </div>
      <button className="btn s" type="button" onClick={withdraw}>
        Withdraw
      </button>
    </li>
  );
}

export default function MyRequests() {
  const { api } = useSession();
  const qc = useQueryClient();
  const { data } = useSuspenseQuery({
    queryKey: KEY,
    queryFn: () => ok(api.GET("/requests", { params: { query: { mine: true } } })),
    ...POLL,
  });
  const withdraw = useMutation({
    mutationFn: (requestId: string) =>
      ok(api.DELETE("/requests/{requestId}", { params: { path: { requestId } } })),
    onSuccess: (_, id) =>
      qc.setQueryData<typeof data>(KEY, (d) => d && { items: d.items.filter((r) => r.id !== id) }),
    onError: (e) => {
      toast(messageOf(e));
      void qc.invalidateQueries({ queryKey: KEY });
    },
  });
  return (
    <>
      <div className="titlerow">
        <h1>Discover</h1>
        <DiscoverTabs current="requests" />
      </div>
      {data.items.length ? (
        <ul className="reqs">
          {data.items.map((r) => (
            <Row key={r.id} r={r} withdraw={() => withdraw.mutate(r.id)} />
          ))}
        </ul>
      ) : (
        <p className="sub">You have not requested anything yet.</p>
      )}
      <Attribution />
    </>
  );
}
