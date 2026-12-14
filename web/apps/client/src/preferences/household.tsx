// Preferences' Household: the members of the device household with what the active adult may do
// to each, the offers to share a profile, and the pages that add a kid or an adult or edit a kid.
// Any adult edits and removes kids; only the owner resends codes and removes anyone else. An
// adult only visiting manages nothing. Each adult's own PIN, and a visiting adult's leaving, are
// on Account. The server enforces the same rule.
import { useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ApiError, ok, type Schemas } from "@rabbit-ears/core";
import { Avatar, Field, Icon, Input, messageOf, toast } from "@rabbit-ears/web-ui";
import { BackLink } from "../components/tile";
import { useSession } from "../session";
import { gone } from "./friends";
import { makeAdultCopy } from "@rabbit-ears/core/make-adult";
import { AddAdult, Invite, KidForm } from "./profile-forms";
import type { HouseholdPage } from "./route";
import { AskDialog, dayOf, Heading } from "./ui";

type Account = Schemas["Account"];

const KIND = { kid: "Kid", adult: "Adult" } as const;
const shared = (p: Account) => (p.households ?? 1) > 1;
const HOUSEHOLD = "/preferences/household";

/** Removes p, or only takes p out of this household when another holds them too; then done. */
function Remove({ p, close, done }: { p: Account; close: () => void; done: () => unknown }) {
  const { api } = useSession();
  return (
    <AskDialog
      title={shared(p) ? `Remove ${p.name} from this household?` : `Remove ${p.name}?`}
      text={
        shared(p)
          ? `${p.name} stays in their other household${p.households! > 2 ? "s" : ""}. Nothing of theirs is deleted.`
          : p.kind === "kid"
            ? "Their account and watch history are deleted."
            : "Their account and watch history are deleted, and their devices are signed out."
      }
      go="Remove"
      onClose={close}
      act={async () => {
        await ok(api.DELETE("/profiles/{profileId}", { params: { path: { profileId: p.id } } }));
        await done();
      }}
    />
  );
}

/** Makes kid p a pending adult, then shows their join code. */
function ToAdult({
  p,
  close,
  show,
}: {
  p: Account;
  close: () => void;
  show: (jc: Schemas["JoinCode"]) => void;
}) {
  const { api } = useSession();
  const [email, setEmail] = useState("");
  const copy = makeAdultCopy(p.name);
  return (
    <AskDialog
      title={copy.title}
      text={copy.warning}
      go={copy.action}
      onClose={close}
      act={async () => {
        const r = await ok(
          api.POST("/profiles/{profileId}/make-adult", {
            params: { path: { profileId: p.id } },
            body: { email, expiresInDays: 7 },
          }),
        );
        show(r.joinCode);
      }}
    >
      <Field label="Email">
        <Input
          type="email"
          required
          autoComplete="off"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </Field>
    </AskDialog>
  );
}

// The offer sheet, as Add Friend: one of ps is offered to whoever holds an email, and the answer
// says nothing of them.
function Offer({ ps, close }: { ps: Account[]; close: () => void }) {
  const { api, reload } = useSession();
  const [id, setId] = useState(ps[0].id);
  const [email, setEmail] = useState("");
  const { name } = ps.find((p) => p.id === id)!;
  return (
    <AskDialog
      title="Share a Profile"
      text={`Offer ${name} to an adult in another household by their email. Once they accept, ${name} appears in Who's watching there with the same watch history, playlists and limits, and the adults there can change ${name}'s settings as you can.`}
      go="Send Offer"
      onClose={close}
      disabled={!email.trim() || !/^[^\s@]+@[^\s@]+$/.test(email.trim())}
      act={async () => {
        try {
          await ok(api.POST("/household/offers", { body: { profileId: id, email: email.trim() } }));
        } catch (x) {
          if (x instanceof ApiError && x.status === 400)
            throw new Error("Enter a valid email address.", { cause: x });
          if (x instanceof ApiError && x.status === 429)
            throw new Error("You've sent a lot of offers today. Try again later.", { cause: x });
          throw x;
        }
        toast("If they're on this server, they'll get your offer.");
        await reload();
      }}
    >
      <Field label="Profile">
        <select className="in" value={id} onChange={(e) => setId(e.target.value)}>
          {ps.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Email of an adult in the other household">
        <Input
          type="email"
          required
          autoComplete="off"
          placeholder="name@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </Field>
    </AskDialog>
  );
}

function RenameHousehold({ name: current, close }: { name: string; close: () => void }) {
  const { api, reload } = useSession();
  const [name, setName] = useState(current);
  return (
    <AskDialog
      title="Rename household"
      go="Save"
      onClose={close}
      act={async () => {
        await ok(api.PUT("/household", { body: { name: name.trim() } }));
        await reload();
      }}
    >
      <Field label="Name">
        <Input
          type="text"
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
    </AskDialog>
  );
}

const Act = ({ label, onClick }: { label: string; onClick: () => unknown }) => (
  <button className="btn s" type="button" onClick={() => void onClick()}>
    {label}
  </button>
);

function Entry({
  p,
  sub,
  pic = p,
  children,
}: {
  p: Pick<Account, "id" | "name" | "color" | "avatarUrl">;
  sub: ReactNode;
  pic?: Pick<Account, "id" | "name" | "color" | "avatarUrl">;
  children?: ReactNode;
}) {
  return (
    <li>
      <Avatar p={pic} size={40} />
      <span>
        <b>{p.name}</b>
        <span className="sub">{sub}</span>
      </span>
      <span className="grow" />
      {children}
    </li>
  );
}

function Household() {
  const { api, me, profile, reload } = useSession();
  const ownerId = me.household?.adultId;
  const isOwner = profile.id === ownerId;
  const visiting = !!profile.present;
  const { data } = useSuspenseQuery({
    queryKey: ["household", profile.id],
    queryFn: async () => {
      const [{ items: members }, offers] = await Promise.all([
        ok(api.GET("/profiles")),
        visiting ? undefined : ok(api.GET("/household/offers")),
      ]);
      return { members, offers };
    },
    meta: { live: ["household"] },
  });
  const { members, offers } = data;
  const [err, setErr] = useState<string>();
  const [removing, setRemoving] = useState<Account>();
  const [renaming, setRenaming] = useState(false);
  const [sharing, setSharing] = useState(false);
  // A join code shown in place of the page; Membership changed, so Who's watching needs /me again.
  const [code, setCode] = useState<{ name: string; jc: Schemas["JoinCode"] }>();
  const hh = me.household;
  const run = (p: Promise<unknown>) => p.catch((e: unknown) => setErr(messageOf(e)));

  if (code)
    return (
      <>
        <Heading>Household</Heading>
        <div className="household">
          <Invite
            name={code.name}
            joinCode={code.jc}
            done={
              <button
                className="btn p"
                type="button"
                onClick={() => (setCode(undefined), void reload())}
              >
                Done
              </button>
            }
          />
        </div>
      </>
    );

  // The profiles the server lets this adult offer: not one only visiting, nor one yet to join.
  const shareable = members.filter((p) => !p.present && !p.pending && !p.revokedAt);
  const actions = (p: Account) => {
    if (visiting) return null;
    if (p.present)
      return <Act label="Remove from this household…" onClick={() => setRemoving(p)} />;
    const owned = isOwner && p.id !== ownerId;
    // A kid's Make adult and Remove are on their Edit.
    if (p.kind === "kid")
      return (
        <Link className="btn s" to={`${HOUSEHOLD}/kid/${p.id}`}>
          Edit
        </Link>
      );
    if (!owned) return null;
    return (
      <>
        {p.pending ? (
          <Act
            label="Resend code"
            onClick={() =>
              run(
                ok(
                  api.POST("/profiles/{profileId}/join-code", {
                    params: { path: { profileId: p.id } },
                  }),
                ).then((r) => setCode({ name: p.name, jc: r.joinCode })),
              )
            }
          />
        ) : null}
        <Act
          label={shared(p) ? "Remove from this household…" : "Remove"}
          onClick={() => setRemoving(p)}
        />
      </>
    );
  };
  const label = (p: Account) =>
    [
      p.id === ownerId ? "Owner" : p.pending ? "Invited" : p.kind === "kid" ? null : "Adult",
      p.pending &&
        (p.inviteExpiresAt
          ? `Code expires ${new Date(p.inviteExpiresAt).toLocaleDateString()}`
          : "Code expired"),
      p.kind === "kid" &&
        (p.filterMode === "allow_list"
          ? "Only titles you choose"
          : `${p.movieCeiling} / ${p.tvCeiling}`),
      p.hasPin && "PIN",
      p.revokedAt && "Revoked",
    ]
      .filter(Boolean)
      .join(" · ");
  const sharingOf = (p: Account) =>
    p.present
      ? "Visiting from another household"
      : shared(p)
        ? `In ${p.households} households`
        : "";

  // Offers received and sent share one list; one sent shows only what was sent, the same whoever
  // holds the email.
  const offerAct = (label: string, cls: string, on: () => Promise<unknown>) => (
    <button
      className={`btn ${cls}`}
      type="button"
      onClick={() => void on().catch((e: unknown) => toast(messageOf(e)))}
    >
      {label}
    </button>
  );
  const offerPath = (offerId: string) => ({ params: { path: { offerId } } });
  const received = (offers?.incoming ?? []).map((o) => (
    <Entry
      key={o.id}
      p={{ id: o.profileId, name: o.profileName }}
      sub={`${KIND[o.profileKind]} · ${o.fromName} offers to share ${o.profileName} with your household`}
      pic={{
        id: o.fromProfileId,
        name: o.fromName,
        color: o.fromColor,
        avatarUrl: o.fromAvatarUrl,
      }}
    >
      {offerAct("Decline", "s", async () => {
        await gone(ok(api.DELETE("/household/offers/{offerId}", offerPath(o.id))));
        await reload();
      })}
      {offerAct("Accept", "p", async () => {
        try {
          await ok(api.POST("/household/offers/{offerId}/accept", offerPath(o.id)));
        } catch (e) {
          if (!(e instanceof ApiError) || ![404, 409].includes(e.status)) throw e;
          if (e.status === 409) toast(`${o.profileName} can no longer be added.`);
        }
        await reload();
      })}
    </Entry>
  ));
  const sent = (offers?.outgoing ?? []).map((o) => (
    <li key={o.id}>
      <span>
        <b>{o.email}</b>
        <span className="sub">
          {o.profileName} · Sent {dayOf(o.createdAt)} · Expires {dayOf(o.expiresAt)}
        </span>
      </span>
      <span className="grow" />
      {offerAct("Withdraw", "s", async () => {
        await gone(ok(api.DELETE("/household/offers/{offerId}", offerPath(o.id))));
        await reload();
      })}
    </li>
  ));

  const list = (title: string, kind: Account["kind"]) => (
    <>
      <h3 className="sec">{title}</h3>
      <ul className="members" aria-label={title}>
        {members
          .filter((p) => p.kind === kind)
          .map((p) => {
            const s = sharingOf(p);
            return (
              <Entry
                key={p.id}
                p={p}
                sub={
                  <>
                    {label(p)}
                    {s ? (
                      <>
                        {" · "}
                        <Icon name="users" size={13} />
                        {s}
                      </>
                    ) : null}
                  </>
                }
              >
                {actions(p)}
              </Entry>
            );
          })}
      </ul>
    </>
  );
  const add = (show: boolean, to: string, text: string) =>
    show ? (
      <div className="end">
        <Link className="btn s" to={to}>
          {text}
        </Link>
      </div>
    ) : null;

  return (
    <>
      <Heading>Household</Heading>
      <div className="household">
        {hh ? (
          <div className="row">
            <b>{hh.name}</b>
            {visiting ? null : <Act label="Rename" onClick={() => setRenaming(true)} />}
          </div>
        ) : null}
        <p className="err" role="alert" hidden={!err}>
          {err}
        </p>
        {list("Adults", "adult")}
        {add(!visiting && isOwner, `${HOUSEHOLD}/add-adult`, "Add adult")}
        {list("Kids", "kid")}
        {add(!visiting, `${HOUSEHOLD}/add-kid`, "Add kid")}
        {!visiting && shareable.length > 0 ? (
          <div className="end">
            <Act label="Share a Profile…" onClick={() => setSharing(true)} />
          </div>
        ) : null}
        {members.some(shared) ? (
          <p className="sub">
            A shared profile is the same in every household it is in: one watch history, one set of
            playlists and limits. Adults in each of its households can change a kid's settings.
          </p>
        ) : null}
        {received.length || sent.length ? (
          <>
            <h3 className="sec">Pending offers</h3>
            <ul className="members" aria-label="Pending offers">
              {received}
              {sent}
            </ul>
          </>
        ) : null}
        {removing ? (
          <Remove p={removing} close={() => setRemoving(undefined)} done={reload} />
        ) : null}
        {renaming && hh ? (
          <RenameHousehold name={hh.name} close={() => setRenaming(false)} />
        ) : null}
        {sharing ? <Offer ps={shareable} close={() => setSharing(false)} /> : null}
      </div>
    </>
  );
}

/** A kid's Edit, below its form: what cannot be taken back, Make adult for the owner and Remove. */
function KidEdit({ id }: { id: string }) {
  const { api, me, profile, reload } = useSession();
  const navigate = useNavigate();
  const { data: kid } = useSuspenseQuery({
    queryKey: ["profile", id],
    queryFn: () => ok(api.GET("/profiles/{profileId}", { params: { path: { profileId: id } } })),
    meta: { live: ["household"] },
  });
  const [removing, setRemoving] = useState(false);
  const [asking, setAsking] = useState(false);
  const [code, setCode] = useState<Schemas["JoinCode"]>();
  const isOwner = profile.id === me.household?.adultId;
  const back = () => {
    void navigate(HOUSEHOLD);
    return reload();
  };
  const dangerRow = (label: string, text: string, go: string, on: () => void) => (
    <div className="row">
      <span>
        <b>{label}</b>
        <br />
        <span className="sub">{text}</span>
      </span>
      <button className="btn s danger" type="button" onClick={on}>
        {go}
      </button>
    </div>
  );
  return (
    <>
      <Heading>Edit {kid.name}</Heading>
      <div className="kid">
        {code ? (
          <Invite
            name={kid.name}
            joinCode={code}
            done={
              <button className="btn p" type="button" onClick={() => void back()}>
                Done
              </button>
            }
          />
        ) : (
          <>
            <KidForm kid={kid} />
            <div className="dangers">
              {isOwner
                ? dangerRow(
                    `Make ${kid.name} an adult`,
                    "They lose their limits and join with a code.",
                    `${makeAdultCopy(kid.name).action}…`,
                    () => setAsking(true),
                  )
                : null}
              {shared(kid)
                ? dangerRow(
                    `Remove ${kid.name} from this household`,
                    "They stay in their other households.",
                    "Remove…",
                    () => setRemoving(true),
                  )
                : dangerRow(
                    `Remove ${kid.name}`,
                    "Deletes their profile and watch history.",
                    "Remove…",
                    () => setRemoving(true),
                  )}
            </div>
          </>
        )}
      </div>
      {removing ? <Remove p={kid} close={() => setRemoving(false)} done={back} /> : null}
      {asking ? <ToAdult p={kid} close={() => setAsking(false)} show={setCode} /> : null}
    </>
  );
}

/** The Household section, or one of its pages; a visiting adult is kept from the pages by the route. */
export default function HouseholdPane({ sub, id }: { sub?: HouseholdPage; id?: string }) {
  if (sub === "add-kid")
    return (
      <>
        <BackLink to={HOUSEHOLD}>Household</BackLink>
        <Heading>Add a kid</Heading>
        <KidForm />
      </>
    );
  if (sub === "add-adult")
    return (
      <>
        <BackLink to={HOUSEHOLD}>Household</BackLink>
        <Heading>Add an adult</Heading>
        <AddAdult />
      </>
    );
  if (sub === "kid")
    return (
      <>
        <BackLink to={HOUSEHOLD}>Household</BackLink>
        <KidEdit id={id!} />
      </>
    );
  return <Household />;
}
