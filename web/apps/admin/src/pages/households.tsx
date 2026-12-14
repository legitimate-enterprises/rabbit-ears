// Households, their profiles and devices, and the invitations awaiting sign-in: adding and editing
// profiles, moving them between households, and signing devices out. The admin sees every
// household, which the client's profile-visibility rules do not apply to.
import { useState } from "react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { MOVIE_RATINGS, ok, paged, TV_RATINGS, type Schemas } from "@rabbit-ears/core";
import { age, local } from "@rabbit-ears/core/admin-format";
import { modelName, simulated } from "@rabbit-ears/core/device-models";
import { Avatar } from "@rabbit-ears/web-ui";
import {
  Card,
  Confirming,
  Day,
  Grid,
  Header,
  HouseholdPicker,
  Sub,
  Tag,
  When,
  type Col,
} from "../components/common";
import {
  AddExistingDialog,
  AddProfileDialog,
  EditAccountSheet,
  HOUSEHOLDS,
  HouseholdSheet,
  inHouseholds,
  JoinDialog,
  useReload,
  type Account,
  type Household,
} from "../components/households-dialogs";
import { useAdmin } from "../session";

type Device = Schemas["Device"];
type JoinCode = Schemas["JoinCode"];
type Invite = { a: Account; active?: JoinCode };

const PLATFORMS: Record<string, string> = {
  web: "Web",
  ios: "iOS",
  macos: "macOS",
  tvos: "Apple TV",
  android: "Android",
  roku: "Roku",
};
const platformName = (p: string) => PLATFORMS[p] ?? p;

const ms = (iso?: string) => (iso ? Date.parse(iso) : 0);
/** Kids sort under adults by their ceiling, an allow list lowest of all. */
const rank = (all: string[], a: Account, ceiling?: string) =>
  a.kind === "adult"
    ? all.length + 1
    : a.filterMode === "allow_list"
      ? -1
      : all.indexOf(ceiling ?? "");
const ceilingCell = (a: Account, value?: string) =>
  a.kind === "adult" ? (
    <Sub>All</Sub>
  ) : a.filterMode === "allow_list" ? (
    "Allow list"
  ) : (
    (value ?? "-")
  );

export default function HouseholdsPage() {
  const { api, me, signOut } = useAdmin();
  const reload = useReload();
  // Read again on each visit; a pending adult's join code is found among the account's codes.
  const { data } = useSuspenseQuery({
    queryKey: HOUSEHOLDS,
    staleTime: 0,
    queryFn: async () => {
      const q = (offset: number) => ({ params: { query: { limit: 200, offset } } });
      const [hhs, accts, devs] = await Promise.all([
        paged((o) => ok(api.GET("/households", q(o)))),
        paged((o) => ok(api.GET("/accounts", q(o)))),
        paged((o) => ok(api.GET("/devices", q(o)))),
      ]);
      const invites: Invite[] = await Promise.all(
        accts
          .filter((a) => a.pending && !a.revokedAt)
          .map(async (a) => {
            const codes = await ok(
              api.GET("/join-codes", { params: { query: { accountId: a.id } } }),
            );
            const active = codes.items.find(
              (c) => !c.usedAt && !c.revokedAt && Date.parse(c.expiresAt) > Date.now(),
            );
            return { a, active };
          }),
      );
      return { hhs, accts, devs, invites };
    },
  });
  const { hhs, accts, devs, invites } = data;
  const [household, setHousehold] = useState("");
  const [editing, setEditing] = useState<Account>();
  const [editingHousehold, setEditingHousehold] = useState<Household>();
  const [adding, setAdding] = useState(false);
  const [addingTo, setAddingTo] = useState<Household>();
  const [joined, setJoined] = useState<{ name: string; code: JoinCode }>();

  const byId = new Map(accts.map((a) => [a.id, a]));
  const live = devs.filter((d) => !d.revokedAt);
  const revoke = (d: Device) =>
    ok(
      api.PUT("/devices/{deviceId}", {
        params: { path: { deviceId: d.id } },
        body: { name: d.name, revoked: true },
      }),
    );
  // This browser's own device goes last: once it is revoked the rest would answer 401.
  const signOutDevices = async (ds: Device[]) => {
    await Promise.all(ds.filter((d) => d.id !== me.device.id).map(revoke));
    const own = ds.find((d) => d.id === me.device.id);
    if (!own) return void reload();
    await revoke(own);
    signOut();
  };
  const ownerName = (hh: Household) => byId.get(hh.adultId)?.name ?? "-";
  const households = [...hhs].sort(
    (a, b) =>
      Number(b.id === me.household?.id) - Number(a.id === me.household?.id) ||
      a.name.localeCompare(b.name),
  );
  const named = (id?: string) => hhs.find((x) => x.id === id)?.name ?? "";
  const owns = (a: Account) => hhs.some((x) => x.adultId === a.id);
  const joinedAccounts = accts.filter((a) => !a.pending && !a.revokedAt);
  const membersOf = (hh: Household) =>
    accts.filter((a) => inHouseholds(a).includes(hh.id) && !a.pending);
  const adultsIn = (hh: Household) => membersOf(hh).filter((a) => a.kind === "adult").length;
  const kidsIn = (hh: Household) => membersOf(hh).filter((a) => a.kind === "kid").length;
  // A profile is seen when a device last acted as it, its adult's devices acting as no other.
  const seen = new Map<string, string>();
  for (const d of devs) {
    const who = d.profileId ?? d.accountId;
    if (d.lastSeenAt && d.lastSeenAt > (seen.get(who) ?? "")) seen.set(who, d.lastSeenAt);
  }
  const shownProfiles = accts
    .filter((a) => !a.pending)
    // By household, adults first, then the eldest kid, then by name.
    .sort(
      (a, b) =>
        named(inHouseholds(a)[0]).localeCompare(named(inHouseholds(b)[0])) ||
        Number(a.kind === "kid") - Number(b.kind === "kid") ||
        (a.kind === "kid" ? (a.birthday ?? "").localeCompare(b.birthday ?? "") : 0) ||
        a.name.localeCompare(b.name),
    );

  const householdCols: Col<Household>[] = [
    { name: "Name", cell: (hh) => <b>{hh.name}</b> },
    { name: "Owner", cell: ownerName },
    { name: "Adults", cell: (hh) => String(adultsIn(hh)), sort: adultsIn },
    { name: "Kids", cell: (hh) => String(kidsIn(hh)), sort: kidsIn },
    { name: "Added", cell: (hh) => <Day iso={hh.createdAt} />, sort: (hh) => ms(hh.createdAt) },
    {
      name: "",
      cell: (hh) => (
        <span>
          <button type="button" className="ib" onClick={() => setAddingTo(hh)}>
            Add existing profile…
          </button>
          <button type="button" className="ib" onClick={() => setEditingHousehold(hh)}>
            Edit
          </button>
        </span>
      ),
    },
  ];
  const profileCols: Col<Account>[] = [
    {
      name: "Name",
      cell: (a) => (
        <span>
          <Avatar p={a} size={24} />
          <b>{a.name}</b>
          {a.id === me.account.id ? <Tag kind="ok">You</Tag> : null}
        </span>
      ),
      sort: (a) => a.name,
    },
    { name: "Email", cell: (a) => a.email ?? <Sub>-</Sub> },
    {
      name: "Role",
      cell: (a) => (
        <span>
          {owns(a) ? "Owner" : a.kind === "adult" ? "Adult" : "Kid"}
          {a.isAdmin ? <Tag kind="warn">Admin</Tag> : null}
        </span>
      ),
    },
    { name: "Household", cell: (a) => named(inHouseholds(a)[0]) || <Sub>-</Sub> },
    {
      name: "Also in",
      cell: (a) => inHouseholds(a).slice(1).map(named).join(", ") || <Sub>-</Sub>,
    },
    {
      name: "Age",
      cell: (a) => (a.birthday ? String(age(a.birthday)) : "-"),
      sort: (a) => (a.birthday ? age(a.birthday) : -1),
    },
    {
      name: "Max movie rating",
      cell: (a) => ceilingCell(a, a.movieCeiling),
      sort: (a) => rank(MOVIE_RATINGS, a, a.movieCeiling),
    },
    {
      name: "Max TV rating",
      cell: (a) => ceilingCell(a, a.tvCeiling),
      sort: (a) => rank(TV_RATINGS, a, a.tvCeiling),
    },
    {
      name: "Last seen",
      cell: (a) => <When iso={seen.get(a.id)} />,
      sort: (a) => ms(seen.get(a.id)),
    },
    { name: "Added", cell: (a) => <Day iso={a.createdAt} />, sort: (a) => ms(a.createdAt) },
    {
      name: "",
      cell: (a) => (
        <button type="button" className="ib" onClick={() => setEditing(a)}>
          Edit
        </button>
      ),
    },
  ];
  const deviceCols: Col<Device>[] = [
    {
      name: "Name",
      cell: (d) => (
        <span>
          <b>{d.name}</b>
          {d.id === me.device.id ? <Tag kind="ok">This browser</Tag> : null}
        </span>
      ),
    },
    {
      name: "Model",
      cell: (d) =>
        d.model ? (
          <span>
            {modelName(d.model)}
            {simulated(d.model) ? <Tag>Simulator</Tag> : null}
          </span>
        ) : (
          "-"
        ),
    },
    {
      name: "Client",
      cell: (d) => [platformName(d.platform), d.appVersion].filter(Boolean).join(" "),
    },
    { name: "Household", cell: (d) => named(d.householdId) },
    { name: "Profile", cell: (d) => byId.get(d.profileId ?? d.accountId)?.name ?? "-" },
    { name: "Last seen", cell: (d) => <When iso={d.lastSeenAt} />, sort: (d) => ms(d.lastSeenAt) },
    { name: "Added", cell: (d) => <Day iso={d.createdAt} />, sort: (d) => ms(d.createdAt) },
    {
      name: "",
      cell: (d) => (
        <Confirming
          label="Revoke"
          question={`Revoke ${d.name}? It must sign in again.`}
          run={() => signOutDevices([d])}
        />
      ),
    },
  ];
  const inviteCols: Col<Invite>[] = [
    { name: "Name", cell: ({ a }) => a.name },
    { name: "Email", cell: ({ a }) => <Sub>{a.email ?? ""}</Sub> },
    { name: "Role", cell: () => <Tag>Adult</Tag> },
    {
      name: "Created",
      cell: ({ a }) => <Sub>{local(a.createdAt)}</Sub>,
      sort: ({ a }) => ms(a.createdAt),
    },
    {
      name: "Expires",
      cell: ({ active }) => <Sub>{active ? local(active.expiresAt) : "Expired"}</Sub>,
      sort: ({ active }) => (active ? ms(active.expiresAt) : 0),
    },
    {
      name: "",
      cell: ({ a, active }) => (
        <span>
          <button
            type="button"
            className="ib"
            onClick={async () => {
              const code =
                active ??
                (await ok(
                  api.POST("/join-codes", { body: { accountId: a.id, expiresInDays: 7 } }),
                ));
              setJoined({ name: a.name, code });
            }}
          >
            Copy link
          </button>
          <Confirming
            label="Revoke"
            question={`Revoke ${a.name}'s invitation?`}
            run={async () => {
              if (active)
                await ok(
                  api.DELETE("/join-codes/{joinCodeId}", {
                    params: { path: { joinCodeId: active.id } },
                  }),
                );
              await ok(
                api.DELETE("/accounts/{accountId}", { params: { path: { accountId: a.id } } }),
              );
              void reload();
            }}
          />
        </span>
      ),
    },
  ];
  const inHousehold = (a: Account) => !household || inHouseholds(a).includes(household);
  return (
    <div className="stack">
      <Header
        title="Households"
        caption={`${households.length} households · ${accts.filter((x) => !x.pending).length} profiles · ${live.length} devices`}
      >
        <HouseholdPicker households={households} value={household} pick={setHousehold} />
      </Header>
      <Card title="Households">
        <Grid
          cols={householdCols}
          items={households}
          empty="No households yet. Add an adult to get started."
          rowKey={(hh) => hh.id}
          only={(hh) => !household || hh.id === household}
        />
      </Card>
      <Card
        title="Profiles"
        action={
          <button type="button" className="ib" onClick={() => setAdding(true)}>
            Add profile
          </button>
        }
      >
        <Grid
          cols={profileCols}
          items={shownProfiles}
          empty="No profiles."
          rowKey={(a) => a.id}
          only={inHousehold}
        />
      </Card>
      <Card title="Devices">
        <Grid
          cols={deviceCols}
          items={live}
          empty="No devices."
          rowKey={(d) => d.id}
          only={(d) => !household || d.householdId === household}
        />
      </Card>
      {invites.length ? (
        <Card title="Awaiting sign-in">
          <Grid
            cols={inviteCols}
            items={invites}
            empty=""
            rowKey={({ a }) => a.id}
            only={({ a }) => inHousehold(a)}
          />
        </Card>
      ) : null}
      {editing ? (
        <EditAccountSheet
          a={editing}
          isOwner={owns(editing)}
          households={hhs}
          signOut={
            editing.kind === "adult"
              ? () => signOutDevices(live.filter((d) => d.accountId === editing.id))
              : undefined
          }
          close={() => setEditing(undefined)}
          joined={(name, code) => setJoined({ name, code })}
        />
      ) : null}
      {editingHousehold ? (
        <HouseholdSheet
          hh={editingHousehold}
          close={() => setEditingHousehold(undefined)}
          // Its devices went with it, this browser's among them when it is ours.
          deleted={() => (editingHousehold.id === me.household?.id ? signOut() : void reload())}
        />
      ) : null}
      {adding ? (
        <AddProfileDialog
          households={households}
          first={household || me.household?.id || ""}
          close={() => setAdding(false)}
          joined={(name, code) => setJoined({ name, code })}
        />
      ) : null}
      {addingTo ? (
        <AddExistingDialog
          hh={addingTo}
          candidates={joinedAccounts.filter((a) => !membersOf(addingTo).includes(a))}
          close={() => setAddingTo(undefined)}
        />
      ) : null}
      {joined ? <JoinDialog {...joined} close={() => setJoined(undefined)} /> : null}
    </div>
  );
}
