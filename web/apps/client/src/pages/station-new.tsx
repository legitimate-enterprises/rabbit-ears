// The editor for a new station; its kind comes with the link that opened it.
import { useSearchParams } from "react-router";
import type { Schemas } from "@rabbit-ears/core";
import { StationEditor } from "../components/station-editor";

export default function StationNewPage() {
  const [q] = useSearchParams();
  return <StationEditor kind={(q.get("kind") ?? "movies") as Schemas["PlaylistKind"]} />;
}
