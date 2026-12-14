// Every station on the server, with a switch that makes one visible to the whole server.
import { useState } from "react";
import { useQueryClient, useSuspenseQueries } from "@tanstack/react-query";
import { MOVIE_RATINGS, ok, paged, TV_RATINGS, type Schemas } from "@rabbit-ears/core";
import { KIND, VIS } from "@rabbit-ears/core/format";
import { ErrorLine } from "@rabbit-ears/web-ui";
import {
  Card,
  Grid,
  Header,
  HouseholdPicker,
  SaveSwitch,
  Sub,
  Tag,
  type Col,
} from "../components/common";
import { useAdmin } from "../session";

type Station = Schemas["Station"];

const KEY = ["stations"];
const RATINGS: string[] = [...MOVIE_RATINGS, ...TV_RATINGS];

export default function StationsPage() {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const page = (offset: number) => ({ params: { query: { limit: 200, offset } } });
  // Read again on each visit, as stations, accounts and households change elsewhere.
  const [{ data: list }, { data: accounts }, { data: households }] = useSuspenseQueries({
    queries: [
      {
        queryKey: KEY,
        queryFn: () => paged((o) => ok(api.GET("/admin/stations", page(o)))),
        staleTime: 0,
      },
      {
        queryKey: [...KEY, "accounts"],
        queryFn: () => paged((o) => ok(api.GET("/accounts", page(o)))),
        staleTime: 0,
      },
      {
        queryKey: [...KEY, "households"],
        queryFn: () => paged((o) => ok(api.GET("/households", page(o)))),
        staleTime: 0,
      },
    ],
  });
  const [err, setErr] = useState<string>();
  const [household, setHousehold] = useState("");
  const owner = new Map(accounts.map((a) => [a.id, a.name]));
  const home = new Map(households.map((x) => [x.id, x.name]));
  const serverWide = list.filter((s) => s.visibility === "server").length;
  const setServerWide = async (s: Station, on: boolean) => {
    const out = await ok(
      api.PUT("/admin/stations/{stationId}/server-wide", {
        params: { path: { stationId: s.id } },
        body: { serverWide: on },
      }),
    );
    qc.setQueryData<Station[]>(KEY, (old) =>
      old?.map((x) => (x.id === s.id ? { ...x, visibility: out.visibility } : x)),
    );
  };
  const cols: Col<Station>[] = [
    { name: "Station", cell: (s) => <b>{s.name}</b> },
    { name: "Type", cell: (s) => KIND[s.kind] },
    { name: "Owner", cell: (s) => owner.get(s.ownerAccountId ?? "") ?? "" },
    { name: "Household", cell: (s) => home.get(s.ownerHouseholdId ?? "") ?? "" },
    {
      name: "Rating",
      cell: (s) => s.rating ?? <Sub>None</Sub>,
      sort: (s) => (s.rating ? RATINGS.indexOf(s.rating) : -1),
    },
    {
      name: "Visibility",
      cell: (s) => (
        <span>
          <Tag kind={s.visibility === "server" ? "warn" : ""}>{VIS[s.visibility]}</Tag>
        </span>
      ),
    },
    {
      name: "Server wide",
      cell: (s) => (
        <SaveSwitch
          label={`Server wide: ${s.name}`}
          checked={s.visibility === "server"}
          failed={setErr}
          save={(on) => setServerWide(s, on)}
        />
      ),
      sort: (s) => (s.visibility === "server" ? 1 : 0),
    },
  ];
  return (
    <div className="stack">
      <Header
        title="Stations"
        caption={`${list.length} station${list.length === 1 ? "" : "s"} · ${serverWide} server wide`}
      >
        <HouseholdPicker households={households} value={household} pick={setHousehold} />
      </Header>
      <ErrorLine message={err} />
      <Card title="Every station">
        <Grid
          cols={cols}
          items={list}
          empty="No stations yet."
          rowKey={(s) => s.id}
          only={(s) => !household || s.ownerHouseholdId === household}
        />
      </Card>
    </div>
  );
}
