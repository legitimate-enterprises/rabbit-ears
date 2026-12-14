// Every occasion: when it shows, how many titles it holds, whether it is in season today, and a
// switch that turns it on or off.
import { useState } from "react";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { ok, paged, type Schemas } from "@rabbit-ears/core";
import {
  describeWindow,
  far,
  longDate,
  range,
  season,
  shortDate,
  startOfDay,
} from "@rabbit-ears/core/occasion-dates";
import { ErrorLine } from "@rabbit-ears/web-ui";
import { Card, Grid, Header, SaveSwitch, Sub, Tag, type Col } from "../components/common";
import { inputOf, members } from "../components/occasion-members";
import { useAdmin } from "../session";

type Occasion = Schemas["Occasion"];

// Missing values sort last when ascending.
const NONE = 1e15;

export default function OccasionsPage() {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const today = startOfDay(new Date());
  const year = today.getFullYear();
  const { data: rows } = useSuspenseQuery({
    queryKey: ["occasions"],
    staleTime: 0,
    queryFn: async () => {
      const all = await paged((offset) =>
        ok(api.GET("/occasions", { params: { query: { limit: 200, offset } } })),
      );
      // The server sends no member total, so each occasion's titles are counted by reading them.
      const counts = await Promise.all(all.map((o) => members(api, o.id).then((m) => m.length)));
      const now = startOfDay(new Date());
      // Ordered once, as read: switching one on or off does not move its row.
      return all
        .map((o, i) => ({ o, count: counts[i], s: season(o, now) }))
        .sort(
          (a, b) =>
            Number(b.o.active && b.s.inSeason) - Number(a.o.active && a.s.inSeason) ||
            (a.s.window?.first.getTime() ?? Infinity) - (b.s.window?.first.getTime() ?? Infinity) ||
            a.o.name.localeCompare(b.o.name),
        );
    },
  });
  const [err, setErr] = useState<string>();
  const noDate = `No date for ${year}`;
  const shown = rows.filter((r) => r.o.active && r.s.inSeason).length;
  const caption = `${rows.length} occasion${rows.length === 1 ? "" : "s"} · ${shown} in season today, ${longDate(today)}`;
  type Row = (typeof rows)[number];
  const setActive = async (o: Occasion, active: boolean) => {
    const out = await ok(
      api.PUT("/occasions/{occasionId}", {
        params: { path: { occasionId: o.id } },
        body: inputOf(o, active),
      }),
    );
    qc.setQueryData<Row[]>(["occasions"], (old) =>
      old?.map((r) => (r.o.id === o.id ? { ...r, o: out } : r)),
    );
  };
  const cols: Col<Row>[] = [
    {
      name: "Name",
      cell: ({ o }) => (
        <span className="named">
          <span className="swatches">
            {(o.colors ?? []).map((c, i) => (
              <i key={i} style={{ background: c }} />
            ))}
          </span>
          <b>{o.name}</b>
        </span>
      ),
      sort: (r) => r.o.name,
    },
    {
      name: "When",
      cell: ({ o, s }) =>
        s.window ? (
          <span>
            {`${longDate(s.window.anchor, far(s.window.anchor, today))} (${describeWindow(o.daysBefore, o.daysAfter)})`}
            <Sub>{range(s.window, today)}</Sub>
          </span>
        ) : (
          <span>{noDate}</span>
        ),
      sort: (r) => r.s.window?.anchor.getTime() ?? NONE,
    },
    { name: "Titles", cell: (r) => <span className="num">{r.count}</span>, sort: (r) => r.count },
    {
      name: "Today",
      cell: ({ o, s }) => (
        <span>
          {!o.active ? (
            <Sub>Off</Sub>
          ) : s.inSeason ? (
            <Tag kind="ok">In season</Tag>
          ) : (
            <Sub>{s.window ? `Starts ${shortDate(s.window.first, today)}` : noDate}</Sub>
          )}
        </span>
      ),
      sort: (r) =>
        !r.o.active ? 2 * NONE : r.s.inSeason ? -1 : (r.s.window?.first.getTime() ?? NONE),
    },
    {
      name: "Active",
      cell: ({ o }) => (
        <SaveSwitch
          label={`${o.name} active`}
          checked={o.active}
          failed={setErr}
          save={(on) => setActive(o, on)}
        />
      ),
      sort: (r) => Number(r.o.active),
    },
    {
      name: "",
      cell: ({ o }) => (
        <Link className="ib" to={`/occasions/${o.id}`} aria-label={`Edit ${o.name}`}>
          Edit
        </Link>
      ),
    },
  ];
  return (
    <div className="stack">
      <Header title="Occasions" caption={caption}>
        <Link className="ib p" to="/occasions/new">
          Add occasion
        </Link>
      </Header>
      {rows.length ? (
        <Card title="Every occasion">
          <Grid
            cols={cols}
            items={rows}
            empty=""
            rowKey={(r) => r.o.id}
            rowClass={(r) => (r.o.active ? undefined : "off")}
          />
          <ErrorLine message={err} />
        </Card>
      ) : (
        <Card title="No occasions yet.">
          <p className="sub">Add one to show seasonal titles on Home while it is in season.</p>
        </Card>
      )}
    </div>
  );
}
