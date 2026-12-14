// The Households page's dialogs and side sheets: a new account's join link, a temporary password,
// editing a profile or a household, moving a profile, making a kid an adult, and adding profiles.
import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MOVIE_RATINGS, ok, serverUrl, TV_RATINGS, type Schemas } from "@rabbit-ears/core";
import { local } from "@rabbit-ears/core/admin-format";
import { Dialog, ErrorLine, Field, Input, messageOf } from "@rabbit-ears/web-ui";
import { useAdmin } from "../session";
import { Confirming, Dangers, FormEnd, Setting, Sheet, Sub } from "./common";
import { CopyTextButton } from "./copy-text-button";
import { makeAdultCopy } from "@rabbit-ears/core/make-adult";

export type Account = Schemas["Account"];
export type Household = Schemas["Household"];
type JoinCode = Schemas["JoinCode"];

export const HOUSEHOLDS = ["households-page"];

/** Every household a profile is in, its own first. */
export const inHouseholds = (a: Account) =>
  a.householdIds ?? (a.householdId === undefined ? [] : [a.householdId]);

/** Reads the Households page again. */
export function useReload() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: HOUSEHOLDS });
}

/** A new account's join link and code; they pick a password when they open it. */
export function JoinDialog({
  name,
  code,
  close,
}: {
  name: string;
  code: JoinCode;
  close: () => void;
}) {
  const { health } = useAdmin();
  const url = serverUrl(health.publicUrl ?? location.origin, code.link) ?? "";
  return (
    <Dialog title={`${name}’s account is ready`} onClose={close}>
      <p className="sub">
        Send them this link any way you like. They pick a password when they open it.
      </p>
      <div className="row">
        <Input type="text" readOnly value={url} aria-label="Join link" />
        <CopyTextButton text={url} label="Copy link" primary />
      </div>
      <div className="row">
        <Sub>Or read out the code</Sub>
        <b className="code">{code.code}</b>
      </div>
      <p className="sub">
        {`Expires ${local(code.expiresAt)}. Until they sign in, the account appears under Awaiting sign-in, where you can copy the link again or revoke it.`}
      </p>
      <div className="end">
        <button type="button" className="ib p" onClick={close}>
          Done
        </button>
      </div>
    </Dialog>
  );
}

const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
/** Three groups of four, easy to read out: 60 bits. */
function temporaryPassword() {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return [...b]
    .map((x, i) => (i && i % 4 === 0 ? "-" : "") + ALPHABET[x % ALPHABET.length])
    .join("");
}

function TempPasswordDialog({
  name,
  password,
  close,
}: {
  name: string;
  password: string;
  close: () => void;
}) {
  return (
    <Dialog title={`${name}’s temporary password`} onClose={close}>
      <p className="sub">
        Give it to them. They sign in with it, then choose their own under Password.
      </p>
      <div className="row">
        <b className="code">{password}</b>
      </div>
      <div className="end">
        <button type="button" className="ib p" onClick={close}>
          Done
        </button>
      </div>
    </Dialog>
  );
}

function RatingMenu({
  id,
  value,
  all,
  set,
}: {
  id?: string;
  value: string;
  all: string[];
  set: (value: string) => void;
}) {
  return (
    <select id={id} className="in" value={value} onChange={(e) => set(e.currentTarget.value)}>
      <option value="">Not set</option>
      {all.map((r) => (
        <option key={r} value={r}>
          {r}
        </option>
      ))}
    </select>
  );
}

const FILTERS = (
  <>
    <option value="ratings">Ratings</option>
    <option value="allow_list">Allow list</option>
  </>
);

/** A kid's age rating ceilings, which a newly chosen birthday sets to those suggested. */
function useCeilings(start: { movie?: string; tv?: string }) {
  const { api } = useAdmin();
  const [movie, setMovie] = useState(start.movie ?? "");
  const [tv, setTv] = useState(start.tv ?? "");
  const suggest = async (birthday: string) => {
    if (!birthday) return;
    const s = await ok(api.GET("/ratings/suggestion", { params: { query: { birthday } } })).catch(
      () => undefined,
    );
    if (s) {
      setMovie(s.movieCeiling);
      setTv(s.tvCeiling);
    }
  };
  const fields = (
    <>
      <Field label="Max movie rating">
        <RatingMenu value={movie} all={MOVIE_RATINGS} set={setMovie} />
      </Field>
      <Field label="Max TV rating">
        <RatingMenu value={tv} all={TV_RATINGS} set={setTv} />
      </Field>
    </>
  );
  return { movie, tv, suggest, fields };
}

/** A delete confirmation listing what goes for good, then what else happens. */
const Deletes = ({ name, items, after }: { name: string; items: string[]; after: string }) => (
  <div className="sub">
    <p>{`This permanently deletes ${name}’s:`}</p>
    <ul>
      {items.map((i) => (
        <li key={i}>{i}</li>
      ))}
    </ul>
    <p>{after}</p>
  </div>
);

/** A profile's single sign-on identities, each with Unlink. */
function Identities({ a }: { a: Account }) {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const key = ["identities", a.id];
  const { data } = useQuery({
    queryKey: key,
    gcTime: 0,
    queryFn: async () => {
      try {
        const [ids, providers] = await Promise.all([
          ok(
            api.GET("/accounts/{accountId}/identities", { params: { path: { accountId: a.id } } }),
          ),
          ok(api.GET("/admin/sso-providers", { params: { query: { limit: 200 } } })),
        ]);
        return { ids: ids.items, names: new Map(providers.items.map((p) => [p.id, p.name])) };
      } catch {
        return undefined;
      }
    },
  });
  if (!data?.ids.length) return null;
  return (
    <>
      <h3 className="sub">Single sign-on</h3>
      {data.ids.map((i) => {
        const via = data.names.get(i.providerId) ?? "a provider";
        return (
          <div className="row" key={i.id}>
            <b>{via}</b>
            <Sub>{i.email ?? i.subject}</Sub>
            <Confirming
              label="Unlink"
              question={`Unlink ${a.name} from ${via}?`}
              run={async () => {
                await ok(
                  api.DELETE("/accounts/{accountId}/identities/{identityId}", {
                    params: { path: { accountId: a.id, identityId: i.id } },
                  }),
                );
                await qc.invalidateQueries({ queryKey: key });
              }}
            />
          </div>
        );
      })}
    </>
  );
}

/**
 * Side sheet to edit any account through the admin accounts API, which reaches every household.
 * Kids keep no email and are never admins. signOut, absent for kids, who never sign in, signs out
 * their devices. others are the households a may move to as its own.
 */
export function EditAccountSheet({
  a,
  isOwner,
  households,
  signOut,
  close,
  joined,
}: {
  a: Account;
  isOwner: boolean;
  households: Household[];
  signOut?: () => Promise<void>;
  close: () => void;
  joined: (name: string, code: JoinCode) => void;
}) {
  const { api } = useAdmin();
  const reload = useReload();
  const kid = a.kind === "kid";
  const [name, setName] = useState(a.name);
  const [email, setEmail] = useState(a.email ?? "");
  const [admin, setAdmin] = useState(a.isAdmin);
  const [birthday, setBirthday] = useState(a.birthday ?? "");
  const [mode, setMode] = useState<string>(a.filterMode);
  const ceilings = useCeilings({ movie: a.movieCeiling, tv: a.tvCeiling });
  const [moving, setMoving] = useState(false);
  const [making, setMaking] = useState(false);
  const [temp, setTemp] = useState<string>();
  const others = households.filter((x) => x.id !== a.householdId);
  const save = useMutation({
    mutationFn: () => {
      const body: Schemas["AccountInput"] = kid
        ? {
            kind: "kid",
            name: name.trim(),
            birthday: birthday || undefined,
            isAdmin: false,
            filterMode: mode as Schemas["FilterMode"],
            movieCeiling: (ceilings.movie || undefined) as Schemas["MovieRating"] | undefined,
            tvCeiling: (ceilings.tv || undefined) as Schemas["TvRating"] | undefined,
          }
        : {
            kind: "adult",
            name: name.trim(),
            email: email.trim(),
            isAdmin: admin,
            birthday: a.birthday,
            filterMode: a.filterMode,
          };
      return ok(api.PUT("/accounts/{accountId}", { params: { path: { accountId: a.id } }, body }));
    },
    onSuccess: () => {
      close();
      void reload();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const resetPassword = async () => {
    const password = temporaryPassword();
    await ok(
      api.PUT("/accounts/{accountId}/password", {
        params: { path: { accountId: a.id } },
        body: { password },
      }),
    );
    setTemp(password);
  };
  const memberships = inHouseholds(a);
  return (
    <Sheet title={`Edit ${a.name}`} onClose={close}>
      <form onSubmit={submit}>
        <Field label="Name">
          <Input
            type="text"
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </Field>
        {kid ? (
          <>
            <Field label="Birthday">
              <Input
                type="date"
                required
                value={birthday}
                onChange={(e) => {
                  setBirthday(e.currentTarget.value);
                  void ceilings.suggest(e.currentTarget.value);
                }}
              />
            </Field>
            <Field label="Filter">
              <select className="in" value={mode} onChange={(e) => setMode(e.currentTarget.value)}>
                {FILTERS}
              </select>
            </Field>
            {mode === "ratings" ? ceilings.fields : null}
          </>
        ) : (
          <>
            <Field label="Email">
              <Input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.currentTarget.value)}
              />
            </Field>
            <label className="row">
              <Input
                type="checkbox"
                checked={admin}
                onChange={(e) => setAdmin(e.currentTarget.checked)}
              />
              Admin (gives full control of this server)
            </label>
          </>
        )}
        <ErrorLine message={save.error ? messageOf(save.error) : undefined} />
        <FormEnd close={close} label="Save" />
      </form>
      {kid ? null : <Identities a={a} />}
      {memberships.length > 1 ? (
        <div>
          <h3 className="sub">Households</h3>
          {memberships.map((id) => {
            const hh = households.find((x) => x.id === id);
            return (
              <div className="row" key={id}>
                <b>{hh?.name ?? ""}</b>
                {hh?.adultId === a.id ? (
                  <Sub>Owner</Sub>
                ) : (
                  <Confirming
                    label="Remove from household"
                    question={`Remove ${a.name} from ${hh?.name ?? ""}?`}
                    run={async () => {
                      await ok(
                        api.DELETE("/households/{householdId}/members/{accountId}", {
                          params: { path: { householdId: id, accountId: a.id } },
                        }),
                      );
                      close();
                      void reload();
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>
      ) : null}
      <Dangers>
        {!isOwner && !a.pending && others.length ? (
          <Setting label="Move to another household">
            <button type="button" className="ib" onClick={() => setMoving(true)}>
              Move…
            </button>
          </Setting>
        ) : null}
        {kid ? (
          <Setting label="Make this kid an adult">
            <button type="button" className="ib" onClick={() => setMaking(true)}>
              {`${makeAdultCopy(a.name).action}…`}
            </button>
          </Setting>
        ) : null}
        {signOut && !a.pending ? (
          <Setting label="Lost a device?">
            <Confirming
              label="Sign out everywhere"
              question={`Sign out every device ${a.name} is signed in on?`}
              run={async () => {
                await signOut();
                close();
              }}
            />
          </Setting>
        ) : null}
        {!kid && !a.pending ? (
          <Setting label="Forgot their password?">
            <Confirming
              label="Reset password"
              question={`Give ${a.name} a temporary password? Their current one stops working and their devices are signed out.`}
              run={resetPassword}
            />
          </Setting>
        ) : null}
        {isOwner ? null : (
          <Setting label={kid ? "Delete profile" : "Delete account"}>
            <Confirming
              label="Delete"
              question={
                <Deletes
                  name={a.name}
                  items={
                    kid
                      ? [
                          "Profile",
                          "Watch history and favorites",
                          "Playlists, with their shares",
                          "Allow list",
                          "Downloads",
                        ]
                      : [
                          "Account and profile",
                          "Watch history and favorites",
                          "Playlists and stations, with their shares",
                          "Downloads",
                          "Single sign-on links and API keys",
                        ]
                  }
                  after={
                    kid
                      ? `Devices acting as ${a.name} go back to Who’s watching.`
                      : `Every device ${a.name} is signed in on is signed out.`
                  }
                />
              }
              run={async () => {
                await ok(
                  api.DELETE("/accounts/{accountId}", { params: { path: { accountId: a.id } } }),
                );
                close();
                void reload();
              }}
            />
          </Setting>
        )}
      </Dangers>
      {moving ? (
        <MoveDialog
          a={a}
          others={others}
          households={households}
          close={() => setMoving(false)}
          moved={() => {
            close();
            void reload();
          }}
        />
      ) : null}
      {making ? (
        <MakeAdultDialog
          kid={a}
          close={() => setMaking(false)}
          made={(code) => {
            close();
            void reload();
            joined(a.name, code);
          }}
        />
      ) : null}
      {temp ? (
        <TempPasswordDialog name={a.name} password={temp} close={() => setTemp(undefined)} />
      ) : null}
    </Sheet>
  );
}

/** Warns, asks for the email, makes kid a pending adult, then gives their join code. */
function MakeAdultDialog({
  kid,
  close,
  made,
}: {
  kid: Account;
  close: () => void;
  made: (code: JoinCode) => void;
}) {
  const { api } = useAdmin();
  const copy = makeAdultCopy(kid.name);
  const [email, setEmail] = useState("");
  const make = useMutation({
    mutationFn: () =>
      ok(
        api.POST("/accounts/{accountId}/make-adult", {
          params: { path: { accountId: kid.id } },
          body: { email: email.trim(), expiresInDays: 7 },
        }),
      ),
    onSuccess: (inv) => {
      close();
      made(inv.joinCode);
    },
  });
  return (
    <Dialog title={copy.title} onClose={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          make.mutate();
        }}
      >
        <p className="sub">{copy.warning}</p>
        <Field label="Email">
          <Input
            type="email"
            required
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.currentTarget.value)}
          />
        </Field>
        <ErrorLine message={make.error ? messageOf(make.error) : undefined} />
        <FormEnd close={close} label={copy.action} />
      </form>
    </Dialog>
  );
}

/** Asks which of others becomes a's own household, then moves a there. */
function MoveDialog({
  a,
  others,
  households,
  close,
  moved,
}: {
  a: Account;
  others: Household[];
  households: Household[];
  close: () => void;
  moved: () => void;
}) {
  const { api } = useAdmin();
  const [to, setTo] = useState(others[0].id);
  // Moving leaves the current household; only the other ones it is in stay.
  const stay = inHouseholds(a)
    .filter((id) => id !== a.householdId && id !== to)
    .map((id) => households.find((x) => x.id === id)?.name ?? "");
  const moving = `Move ${a.name} to ${others.find((x) => x.id === to)?.name ?? ""}.`;
  const move = useMutation({
    mutationFn: () =>
      ok(
        api.PUT("/accounts/{accountId}/household", {
          params: { path: { accountId: a.id } },
          body: { householdId: to },
        }),
      ),
    onSuccess: () => {
      close();
      moved();
    },
  });
  return (
    <Dialog title={`Move ${a.name}`} onClose={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          move.mutate();
        }}
      >
        <Field label="Household">
          <select className="in" value={to} onChange={(e) => setTo(e.currentTarget.value)}>
            {others.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </Field>
        <p className="sub notice">
          {stay.length
            ? `${moving} ${a.name} will remain a member of ${new Intl.ListFormat("en", { type: "conjunction" }).format(stay)}.`
            : moving}
        </p>
        <ErrorLine message={move.error ? messageOf(move.error) : undefined} />
        <FormEnd close={close} label="Move" />
      </form>
    </Dialog>
  );
}

/** Side sheet to rename a household or delete it; deleted runs after a delete. */
export function HouseholdSheet({
  hh,
  close,
  deleted,
}: {
  hh: Household;
  close: () => void;
  deleted: () => void;
}) {
  const { api } = useAdmin();
  const reload = useReload();
  const [name, setName] = useState(hh.name);
  const save = useMutation({
    mutationFn: () =>
      ok(
        api.PUT("/households/{householdId}", {
          params: { path: { householdId: hh.id } },
          body: { name: name.trim(), adultId: hh.adultId },
        }),
      ),
    onSuccess: () => {
      close();
      void reload();
    },
  });
  return (
    <Sheet title={`Edit ${hh.name}`} onClose={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Name">
          <Input
            type="text"
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </Field>
        <ErrorLine message={save.error ? messageOf(save.error) : undefined} />
        <FormEnd close={close} label="Save" />
      </form>
      <Dangers>
        <Setting label="Delete this household">
          <Confirming
            label="Delete"
            question={`Delete ${hh.name}? Every account with ${hh.name} as its primary household is deleted too, along with its watch history, playlists and downloads, and its devices are signed out.`}
            run={async () => {
              await ok(
                api.DELETE("/households/{householdId}", {
                  params: { path: { householdId: hh.id } },
                }),
              );
              close();
              deleted();
            }}
          />
        </Setting>
      </Dangers>
    </Sheet>
  );
}

const NEW = "new";

/**
 * Adds an adult, who gets a join link, or a kid to a household, first the one given. A new
 * household is made for a new adult, its owner, under the name given.
 */
export function AddProfileDialog({
  households,
  first,
  close,
  joined,
}: {
  households: Household[];
  first: string;
  close: () => void;
  joined: (name: string, code: JoinCode) => void;
}) {
  const { api } = useAdmin();
  const reload = useReload();
  const [where, setWhere] = useState(
    households.some((x) => x.id === first) ? first : (households[0]?.id ?? NEW),
  );
  const [householdName, setHouseholdName] = useState("");
  const [kind, setKind] = useState("adult");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [birthday, setBirthday] = useState("");
  const [mode, setMode] = useState("ratings");
  const ceilings = useCeilings({});
  const isNew = where === NEW;
  const kid = !isNew && kind === "kid";
  // The pending owner first, then their household, then the link that lets them in. A retry
  // after a later step failed reuses the owner already made.
  const owner = useRef<Account>(undefined);
  const addOwner = async () => {
    owner.current ??= await ok(
      api.POST("/accounts", {
        body: {
          kind: "adult",
          name: name.trim(),
          email: email.trim(),
          isAdmin: false,
          revoked: false,
        },
      }),
    );
    const acct = owner.current;
    await ok(api.POST("/households", { body: { name: householdName.trim(), adultId: acct.id } }));
    const code = await ok(
      api.POST("/join-codes", { body: { accountId: acct.id, expiresInDays: 7 } }),
    );
    return [acct.name, code] as const;
  };
  const add = useMutation({
    mutationFn: async () => {
      const path = { params: { path: { householdId: where } } };
      if (isNew) return addOwner();
      if (kid) {
        await ok(
          api.POST("/households/{householdId}/kids", {
            ...path,
            body: {
              name: name.trim(),
              birthday,
              filterMode: mode as Schemas["FilterMode"],
              movieCeiling: (ceilings.movie || undefined) as Schemas["MovieRating"] | undefined,
              tvCeiling: (ceilings.tv || undefined) as Schemas["TvRating"] | undefined,
            },
          }),
        );
        return undefined;
      }
      const inv = await ok(
        api.POST("/households/{householdId}/adults", {
          ...path,
          body: { name: name.trim(), email: email.trim(), expiresInDays: 7 },
        }),
      );
      return [inv.account.name, inv.joinCode] as const;
    },
    onSuccess: (who) => {
      close();
      if (who) joined(...who);
    },
    onSettled: () => void reload(),
  });
  const pick = (id: string) => {
    setWhere(id);
    if (id === NEW) setKind("adult");
  };
  return (
    <Dialog title="Add profile" onClose={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <Field label="Household">
          <select className="in" value={where} onChange={(e) => pick(e.currentTarget.value)}>
            {households.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
            <option value={NEW}>New household…</option>
          </select>
        </Field>
        {isNew ? (
          <div className="fresh">
            <Field label="Household name">
              <Input
                type="text"
                required
                maxLength={100}
                value={householdName}
                onChange={(e) => setHouseholdName(e.currentTarget.value)}
              />
            </Field>
            <hr />
          </div>
        ) : (
          <Field label="Kind">
            <select className="in" value={kind} onChange={(e) => setKind(e.currentTarget.value)}>
              <option value="adult">Adult</option>
              <option value="kid">Kid</option>
            </select>
          </Field>
        )}
        <Field label="Name">
          <Input
            type="text"
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </Field>
        {kid ? (
          <>
            <Field label="Birthday">
              <Input
                type="date"
                required
                value={birthday}
                onChange={(e) => {
                  setBirthday(e.currentTarget.value);
                  void ceilings.suggest(e.currentTarget.value);
                }}
              />
            </Field>
            <Field label="Filter">
              <select className="in" value={mode} onChange={(e) => setMode(e.currentTarget.value)}>
                {FILTERS}
              </select>
            </Field>
            {mode === "ratings" ? ceilings.fields : null}
          </>
        ) : (
          <Field label="Email">
            <Input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.currentTarget.value)}
            />
          </Field>
        )}
        <ErrorLine message={add.error ? messageOf(add.error) : undefined} />
        <FormEnd close={close} label="Add profile" />
      </form>
    </Dialog>
  );
}

/** Puts one of the joined profiles not yet in hh into it, as an accepted offer does. */
export function AddExistingDialog({
  hh,
  candidates,
  close,
}: {
  hh: Household;
  candidates: Account[];
  close: () => void;
}) {
  const { api } = useAdmin();
  const reload = useReload();
  const [who, setWho] = useState(candidates[0]?.id ?? "");
  const add = useMutation({
    mutationFn: () =>
      ok(
        api.PUT("/households/{householdId}/members/{accountId}", {
          params: { path: { householdId: hh.id, accountId: who } },
        }),
      ),
    onSuccess: () => {
      close();
      void reload();
    },
  });
  return (
    <Dialog title={`Add an existing profile to ${hh.name}`} onClose={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <Field label="Profile">
          <select
            className="in"
            required
            value={who}
            onChange={(e) => setWho(e.currentTarget.value)}
          >
            {candidates.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </Field>
        <ErrorLine message={add.error ? messageOf(add.error) : undefined} />
        <FormEnd close={close} label="Add" />
      </form>
    </Dialog>
  );
}
