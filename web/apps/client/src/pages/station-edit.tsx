// The editor for one of a household's stations.
import { useParams } from "react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ok } from "@rabbit-ears/core";
import { StationEditor } from "../components/station-editor";
import { useSession } from "../session";

export default function StationEditPage() {
  const stationId = useParams().id!;
  const { api } = useSession();
  const { data: s } = useSuspenseQuery({
    queryKey: ["station", stationId, "edit"],
    queryFn: () => ok(api.GET("/stations/{stationId}", { params: { path: { stationId } } })),
  });
  return <StationEditor station={s} kind={s.kind} />;
}
