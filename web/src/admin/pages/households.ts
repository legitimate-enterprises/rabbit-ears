import type { Ctx } from "../app";
import { makeAdultCopy } from "../../shared/makeAdult";
import { ok, paged } from "../../shared/api";
import {
  card,
  confirming,
  dangers,
  householdPicker,
  sheet,
  copy,
  day,
  formEnd,
  grid,
  header,
  setting,
  when,
} from "../common";
import { dialog, errorLine, field, h, input, showError, sub, tag } from "../../shared/dom";
import { age, local } from "../format";
import { modelName, simulated } from "../deviceModels";
import { platformName } from "./logs";
import { MOVIE_RATINGS, TV_RATINGS, type Schemas } from "../../api/client";
import { tint } from "../../api/uid";

type Account = Schemas["Account"];
const AVATARS = ["#3c4170", "#2e6b8a", "#5a3a5a", "#5b6b3f", "#6b3a2e", "#2b5a4a"];
const avatar = (a: Account) =>
  h(
    "span.avatar",
    {
      style: `background:${AVATARS[tint(a.id, AVATARS.length)]}`,
      "aria-hidden": "true",
    },
    a.name.slice(0, 1).toUpperCase(),
  );

function joinDialog(ctx: Ctx, name: string, jc: Schemas["JoinCode"]) {
  const url = new URL(jc.link, ctx.health.publicUrl ?? location.origin).href;
  const link = input("text", { readOnly: true, value: url, "aria-label": "Join link" });
  const btn = h("button.ib.p", { type: "button" }, "Copy link");
  btn.onclick = () => {
    void copy(url);
    btn.textContent = "Copied";
    setTimeout(() => (btn.textContent = "Copy link"), 2000);
  };
  const { box, close } = dialog(`${name}'s account is ready`);
  box.append(
    h("p.sub", "Send them this link any way you like. They pick a password when they open it."),
    h("div.row", link, btn),
    h("div.row", sub("Or read out the code"), h("b.code", jc.code)),
    h(
      "p.sub",
      `Expires ${local(jc.expiresAt)}. Until they sign in, the account appears under Awaiting sign-in, where you can copy the link again or revoke it.`,
    ),
    h("div.end", h("button.ib.p", { type: "button", onclick: close }, "Done")),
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

function tempDialog(name: string, password: string) {
  const { box, close } = dialog(`${name}'s temporary password`);
  box.append(
    h("p.sub", "Give it to them. They sign in with it, then choose their own under Password."),
    h("div.row", h("b.code", password)),
    h("div.end", h("button.ib.p", { type: "button", onclick: close }, "Done")),
  );
}

async function resetPassword(ctx: Ctx, a: Account) {
  const password = temporaryPassword();
  await ok(
    ctx.api.PUT("/accounts/{accountId}/password", {
      params: { path: { accountId: a.id } },
      body: { password },
    }),
  );
  tempDialog(a.name, password);
}

const select = (current: string | undefined, ...opts: [string, string][]) =>
  h(
    "select.in",
    ...opts.map(([v, t]) => h("option", { value: v, selected: v === (current ?? "") }, t)),
  ) as HTMLSelectElement;
const ratings = (current: string | undefined, all: string[]) =>
  select(current, ["", "Not set"], ...all.map((r): [string, string] => [r, r]));

async function identities(ctx: Ctx, a: Account, slot: HTMLElement) {
  const accountId = a.id;
  const [ids, providers] = await Promise.all([
    ok(ctx.api.GET("/accounts/{accountId}/identities", { params: { path: { accountId } } })),
    ok(ctx.api.GET("/admin/sso-providers", { params: { query: { limit: 200 } } })),
  ]).catch(() => [undefined, undefined]);
  if (!ids?.items.length) return void slot.replaceChildren();
  const name = new Map(providers!.items.map((p) => [p.id, p.name]));
  slot.replaceChildren(
    h("h3.sub", "Single sign-on"),
    ...ids.items.map((i) => {
      const via = name.get(i.providerId) ?? "a provider";
      return h(
        "div.row",
        h("b", via),
        sub(i.email ?? i.subject),
        confirming("Unlink", `Unlink ${a.name} from ${via}?`, async () => {
          await ok(
            ctx.api.DELETE("/accounts/{accountId}/identities/{identityId}", {
              params: { path: { accountId, identityId: i.id } },
            }),
          );
          await identities(ctx, a, slot);
        }),
      );
    }),
  );
}

/** Sets the ceilings to those suggested for a newly chosen birthday, as the clients do. */
function suggesting(
  ctx: Ctx,
  birthday: HTMLInputElement,
  movie: HTMLSelectElement,
  tv: HTMLSelectElement,
) {
  birthday.onchange = async () => {
    if (!birthday.value) return;
    const s = await ok(
      ctx.api.GET("/ratings/suggestion", { params: { query: { birthday: birthday.value } } }),
    ).catch(() => undefined);
    if (s) [movie.value, tv.value] = [s.movieCeiling, s.tvCeiling];
  };
}

/**
 * Side sheet to edit any account through the admin accounts API, which
 * reaches every household. Kids keep no email and are never admins.
 * signOut, absent for kids, who never sign in, signs out their devices.
 * others are the households a may move to as its own.
 */
function editSheet(
  ctx: Ctx,
  a: Account,
  isOwner: boolean,
  reload: () => void,
  memberships: (close: () => void) => Node | null,
  others: Schemas["Household"][],
  signOut?: () => Promise<void>,
) {
  const kid = a.kind === "kid";
  const name = input("text", { required: true, maxLength: 100, value: a.name });
  const email = input("email", { required: true, value: a.email ?? "" });
  const admin = input("checkbox", { checked: a.isAdmin });
  const birthday = input("date", { required: true, value: a.birthday ?? "" });
  const mode = select(a.filterMode, ["ratings", "Ratings"], ["allow_list", "Allow list"]);
  const movie = ratings(a.movieCeiling, MOVIE_RATINGS);
  const tv = ratings(a.tvCeiling, TV_RATINGS);
  suggesting(ctx, birthday, movie, tv);
  const ceilings = [field("Max movie rating", movie), field("Max TV rating", tv)];
  const byMode = () => ceilings.forEach((f) => (f.hidden = mode.value !== "ratings"));
  mode.onchange = byMode;
  byMode();
  const err = errorLine();
  const ssoSlot = h("div");
  if (!kid) void identities(ctx, a, ssoSlot);
  const { box, close } = sheet(`Edit ${a.name}`);
  const body = (): Schemas["AccountInput"] =>
    kid
      ? {
          kind: "kid",
          name: name.value.trim(),
          birthday: birthday.value || undefined,
          isAdmin: false,
          filterMode: mode.value as Schemas["FilterMode"],
          movieCeiling: (movie.value || undefined) as Schemas["MovieRating"] | undefined,
          tvCeiling: (tv.value || undefined) as Schemas["TvRating"] | undefined,
        }
      : {
          kind: "adult",
          name: name.value.trim(),
          email: email.value.trim(),
          isAdmin: admin.checked,
          birthday: a.birthday,
          filterMode: a.filterMode,
        };
  box.append(
    h(
      "form",
      {
        onsubmit: async (e: Event) => {
          e.preventDefault();
          try {
            await ok(
              ctx.api.PUT("/accounts/{accountId}", {
                params: { path: { accountId: a.id } },
                body: body(),
              }),
            );
            close();
            reload();
          } catch (x) {
            showError(err, (x as Error).message);
          }
        },
      },
      field("Name", name),
      ...(kid
        ? [field("Birthday", birthday), field("Filter", mode), ...ceilings]
        : [
            field("Email", email),
            h("label.row", admin, "Admin (gives full control of this server)"),
          ]),
      err,
      formEnd(close, "Save"),
    ),
    ...(kid ? [] : [ssoSlot]),
    memberships(close) ?? "",
    dangers(
      !isOwner && !a.pending && others.length
        ? setting(
            "Move to another household",
            null,
            h(
              "button.ib",
              {
                type: "button",
                onclick: () => moveHousehold(ctx, a, others, () => (close(), reload())),
              },
              "Move…",
            ),
          )
        : null,
      kid
        ? setting(
            "Make this kid an adult",
            null,
            h(
              "button.ib",
              { type: "button", onclick: () => makeAdult(ctx, a, () => (close(), reload())) },
              `${makeAdultCopy(a.name).action}…`,
            ),
          )
        : null,
      signOut && !a.pending
        ? setting(
            "Lost a device?",
            null,
            confirming(
              "Sign out everywhere",
              `Sign out every device ${a.name} is signed in on?`,
              async () => {
                await signOut();
                close();
              },
            ),
          )
        : null,
      !kid && !a.pending
        ? setting(
            "Forgot their password?",
            null,
            confirming(
              "Reset password",
              `Give ${a.name} a temporary password? Their current one stops working and their devices are signed out.`,
              () => resetPassword(ctx, a),
            ),
          )
        : null,
      isOwner
        ? null
        : setting(
            kid ? "Delete profile" : "Delete account",
            null,
            confirming(
              "Delete",
              deletes(
                a.name,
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
                    ],
                kid
                  ? `Devices acting as ${a.name} go back to Who's watching.`
                  : `Every device ${a.name} is signed in on is signed out.`,
              ),
              async () => {
                await ok(
                  ctx.api.DELETE("/accounts/{accountId}", {
                    params: { path: { accountId: a.id } },
                  }),
                );
                close();
                reload();
              },
            ),
          ),
    ),
  );
}

/** A delete confirmation listing what goes for good, then what else happens. */
const deletes = (name: string, items: string[], after: string) =>
  h(
    "div.sub",
    h("p", `This permanently deletes ${name}'s:`),
    h("ul", ...items.map((i) => h("li", i))),
    h("p", after),
  );

/** Warns, asks for the email, makes kid a pending adult, then shows their join code. */
function makeAdult(ctx: Ctx, kid: Account, made: () => void) {
  const copy = makeAdultCopy(kid.name);
  const email = input("email", { required: true, autocomplete: "off" });
  const err = errorLine();
  const { box, close } = dialog(copy.title);
  box.append(
    h(
      "form",
      {
        onsubmit: async (e: Event) => {
          e.preventDefault();
          try {
            const inv = await ok(
              ctx.api.POST("/accounts/{accountId}/make-adult", {
                params: { path: { accountId: kid.id } },
                body: { email: email.value.trim(), expiresInDays: 7 },
              }),
            );
            close();
            made();
            joinDialog(ctx, kid.name, inv.joinCode);
          } catch (x) {
            showError(err, (x as Error).message);
          }
        },
      },
      h("p.sub", copy.warning),
      field("Email", email),
      err,
      formEnd(close, copy.action),
    ),
  );
}

/** Asks which of others becomes a's own household, then moves a there. */
function moveHousehold(ctx: Ctx, a: Account, others: Schemas["Household"][], moved: () => void) {
  const to = select(undefined, ...others.map((hh): [string, string] => [hh.id, hh.name]));
  // Moving leaves the current household; only the other ones it is in stay.
  const notice = h("p.sub.notice");
  const say = () => {
    const stay = inHouseholds(a)
      .filter((id) => id !== a.householdId && id !== to.value)
      .map((id) => others.find((hh) => hh.id === id)?.name ?? "");
    const moving = `Move ${a.name} to ${to.selectedOptions[0]?.textContent ?? ""}.`;
    notice.textContent = stay.length
      ? `${moving} ${a.name} will remain a member of ${new Intl.ListFormat("en", { type: "conjunction" }).format(stay)}.`
      : moving;
  };
  to.addEventListener("change", say);
  say();
  const err = errorLine();
  const { box, close } = dialog(`Move ${a.name}`);
  box.append(
    h(
      "form",
      {
        onsubmit: async (e: Event) => {
          e.preventDefault();
          try {
            await ok(
              ctx.api.PUT("/accounts/{accountId}/household", {
                params: { path: { accountId: a.id } },
                body: { householdId: to.value },
              }),
            );
            close();
            moved();
          } catch (x) {
            showError(err, (x as Error).message);
          }
        },
      },
      field("Household", to),
      notice,
      err,
      formEnd(close, "Move"),
    ),
  );
}

/** Side sheet to rename a household or delete it; deleted runs after a delete. */
function householdSheet(
  ctx: Ctx,
  hh: Schemas["Household"],
  reload: () => void,
  deleted: () => void,
) {
  const name = input("text", { required: true, maxLength: 100, value: hh.name });
  const err = errorLine();
  const { box, close } = sheet(`Edit ${hh.name}`);
  box.append(
    h(
      "form",
      {
        onsubmit: async (e: Event) => {
          e.preventDefault();
          try {
            await ok(
              ctx.api.PUT("/households/{householdId}", {
                params: { path: { householdId: hh.id } },
                body: { name: name.value.trim(), adultId: hh.adultId },
              }),
            );
            close();
            reload();
          } catch (x) {
            showError(err, (x as Error).message);
          }
        },
      },
      field("Name", name),
      err,
      formEnd(close, "Save"),
    ),
    dangers(
      setting(
        "Delete this household",
        null,
        confirming(
          "Delete",
          `Delete ${hh.name}? Every account with ${hh.name} as its primary household is deleted too, along with its watch history, playlists and downloads, and its devices are signed out.`,
          async () => {
            await ok(
              ctx.api.DELETE("/households/{householdId}", {
                params: { path: { householdId: hh.id } },
              }),
            );
            close();
            deleted();
          },
        ),
      ),
    ),
  );
}

const NEW = "new";

/**
 * Adds an adult, who gets a join link, or a kid to a household, first the one given. A new
 * household is made for a new adult, its owner, under the name given.
 */
function addProfile(
  ctx: Ctx,
  households: Schemas["Household"][],
  first: string,
  reload: () => void,
) {
  const where = select(first, ...households.map((x): [string, string] => [x.id, x.name]), [
    NEW,
    "New household…",
  ]);
  const hhName = input("text", { maxLength: 100 });
  const kind = select("adult", ["adult", "Adult"], ["kid", "Kid"]);
  const name = input("text", { required: true, maxLength: 100 });
  const email = input("email", { required: true });
  const birthday = input("date");
  const mode = select("ratings", ["ratings", "Ratings"], ["allow_list", "Allow list"]);
  const movie = ratings(undefined, MOVIE_RATINGS);
  const tv = ratings(undefined, TV_RATINGS);
  suggesting(ctx, birthday, movie, tv);
  const fresh = h("div.fresh", field("Household name", hhName), h("hr"));
  const kindField = field("Kind", kind);
  const adultFields = [field("Email", email)];
  const kidFields = [field("Birthday", birthday), field("Filter", mode)];
  const ceilings = [field("Max movie rating", movie), field("Max TV rating", tv)];
  const shown = () => {
    const isNew = where.value === NEW;
    if (isNew) kind.value = "adult";
    const kid = kind.value === "kid";
    fresh.hidden = !isNew;
    hhName.required = isNew;
    kindField.hidden = isNew;
    adultFields.forEach((f) => (f.hidden = kid));
    email.required = !kid;
    kidFields.forEach((f) => (f.hidden = !kid));
    ceilings.forEach((f) => (f.hidden = !kid || mode.value !== "ratings"));
    birthday.required = kid;
  };
  where.onchange = kind.onchange = mode.onchange = shown;
  shown();
  const err = errorLine();
  const { box, close } = dialog("Add profile");
  // The pending owner first, then their household, then the link that lets them in. A retry
  // after a later step failed reuses the owner already made.
  let owner: Account | undefined;
  const addOwner = async () => {
    const acct = (owner ??= await ok(
      ctx.api.POST("/accounts", {
        body: {
          kind: "adult",
          name: name.value.trim(),
          email: email.value.trim(),
          isAdmin: false,
          revoked: false,
        },
      }),
    ));
    await ok(
      ctx.api.POST("/households", { body: { name: hhName.value.trim(), adultId: acct.id } }),
    );
    const jc = await ok(
      ctx.api.POST("/join-codes", { body: { accountId: acct.id, expiresInDays: 7 } }),
    );
    return [acct.name, jc] as const;
  };
  box.append(
    h(
      "form",
      {
        onsubmit: async (e: Event) => {
          e.preventDefault();
          const path = { params: { path: { householdId: where.value } } };
          try {
            if (where.value === NEW) {
              const [who, jc] = await addOwner();
              close();
              joinDialog(ctx, who, jc);
            } else if (kind.value === "kid") {
              await ok(
                ctx.api.POST("/households/{householdId}/kids", {
                  ...path,
                  body: {
                    name: name.value.trim(),
                    birthday: birthday.value,
                    filterMode: mode.value as Schemas["FilterMode"],
                    movieCeiling: (movie.value || undefined) as Schemas["MovieRating"] | undefined,
                    tvCeiling: (tv.value || undefined) as Schemas["TvRating"] | undefined,
                  },
                }),
              );
              close();
            } else {
              const inv = await ok(
                ctx.api.POST("/households/{householdId}/adults", {
                  ...path,
                  body: { name: name.value.trim(), email: email.value.trim(), expiresInDays: 7 },
                }),
              );
              close();
              joinDialog(ctx, inv.account.name, inv.joinCode);
            }
            reload();
          } catch (x) {
            showError(err, (x as Error).message);
            reload();
          }
        },
      },
      field("Household", where),
      fresh,
      kindField,
      field("Name", name),
      ...adultFields,
      ...kidFields,
      ...ceilings,
      err,
      formEnd(close, "Add profile"),
    ),
  );
}

export async function households(ctx: Ctx): Promise<HTMLElement[]> {
  const root = h("div.stack");
  await fill(ctx, root);
  return [root];
}

async function fill(ctx: Ctx, root: HTMLElement) {
  const { api } = ctx;
  const reload = () => void fill(ctx, root);
  const q = (offset: number) => ({ params: { query: { limit: 200, offset } } });
  const [hhs, accts, devs] = await Promise.all([
    paged((o) => ok(api.GET("/households", q(o)))),
    paged((o) => ok(api.GET("/accounts", q(o)))),
    paged((o) => ok(api.GET("/devices", q(o)))),
  ]);
  const byId = new Map(accts.map((a) => [a.id, a]));
  const live = devs.filter((d) => !d.revokedAt);
  const revoke = async (d: Schemas["Device"]) =>
    ok(
      api.PUT("/devices/{deviceId}", {
        params: { path: { deviceId: d.id } },
        body: { name: d.name, revoked: true },
      }),
    );
  // This browser's own device goes last: once it is revoked the rest would answer 401.
  const signOut = async (ds: Schemas["Device"][]) => {
    await Promise.all(ds.filter((d) => d.id !== ctx.me.device.id).map(revoke));
    const own = ds.find((d) => d.id === ctx.me.device.id);
    if (!own) return reload();
    await revoke(own);
    ctx.signedOut();
  };
  const ownerName = (hh: Schemas["Household"]) => byId.get(hh.adultId)?.name ?? "-";
  const households = [...hhs].sort(
    (a, b) =>
      Number(b.id === ctx.me.household?.id) - Number(a.id === ctx.me.household?.id) ||
      a.name.localeCompare(b.name),
  );
  const named = (id?: string) => hhs.find((x) => x.id === id)?.name ?? "";
  const owns = (a: Account) => hhs.some((x) => x.adultId === a.id);
  const joined = accts.filter((a) => !a.pending && !a.revokedAt);
  const membersOf = (hh: Schemas["Household"]) =>
    accts.filter((a) => inHouseholds(a).includes(hh.id) && !a.pending);
  // A profile is seen when a device last acted as it, its adult's devices acting as no other.
  const seen = new Map<string, string>();
  for (const d of devs) {
    const who = d.profileId ?? d.accountId;
    if (d.lastSeenAt && d.lastSeenAt > (seen.get(who) ?? "")) seen.set(who, d.lastSeenAt);
  }
  const ms = (iso?: string) => (iso ? Date.parse(iso) : 0);
  const rank = (all: string[], a: Account, ceiling?: string) =>
    a.kind === "adult"
      ? all.length + 1
      : a.filterMode === "allow_list"
        ? -1
        : all.indexOf(ceiling ?? "");
  const ceiling = (a: Account, value?: string) =>
    a.kind === "adult" ? sub("All") : a.filterMode === "allow_list" ? "Allow list" : (value ?? "-");

  const hhGrid = grid<Schemas["Household"]>(
    [
      { name: "Name", cell: (hh) => h("b", hh.name) },
      { name: "Owner", cell: ownerName },
      {
        name: "Adults",
        cell: (hh) => String(membersOf(hh).filter((a) => a.kind === "adult").length),
        sort: (hh) => membersOf(hh).filter((a) => a.kind === "adult").length,
      },
      {
        name: "Kids",
        cell: (hh) => String(membersOf(hh).filter((a) => a.kind === "kid").length),
        sort: (hh) => membersOf(hh).filter((a) => a.kind === "kid").length,
      },
      { name: "Added", cell: (hh) => day(hh.createdAt), sort: (hh) => ms(hh.createdAt) },
      {
        name: "",
        cell: (hh) =>
          h(
            "span",
            h(
              "button.ib",
              {
                type: "button",
                onclick: () =>
                  addExisting(
                    ctx,
                    hh,
                    hh.name,
                    joined.filter((a) => !membersOf(hh).includes(a)),
                    reload,
                  ),
              },
              "Add existing profile…",
            ),
            h(
              "button.ib",
              {
                type: "button",
                onclick: () =>
                  householdSheet(ctx, hh, reload, () =>
                    // Its devices went with it, this browser's among them when it is ours.
                    hh.id === ctx.me.household?.id ? ctx.signedOut() : reload(),
                  ),
              },
              "Edit",
            ),
          ),
      },
    ],
    households,
    "No households yet. Add an adult to get started.",
  );

  // Remove from household takes a profile out of one of several households, never its owner's.
  const memberships = (a: Account) => (close: () => void) =>
    inHouseholds(a).length > 1
      ? h(
          "div",
          h("h3.sub", "Households"),
          ...inHouseholds(a).map((id) =>
            h(
              "div.row",
              h("b", named(id)),
              hhs.find((x) => x.id === id)?.adultId === a.id
                ? sub("Owner")
                : confirming(
                    "Remove from household",
                    `Remove ${a.name} from ${named(id)}?`,
                    async () => {
                      await ok(
                        api.DELETE("/households/{householdId}/members/{accountId}", {
                          params: { path: { householdId: id, accountId: a.id } },
                        }),
                      );
                      close();
                      reload();
                    },
                  ),
            ),
          ),
        )
      : null;
  const profiles = grid<Account>(
    [
      {
        name: "Name",
        cell: (a) =>
          h(
            "span",
            avatar(a),
            h("b", a.name),
            a.id === ctx.me.account.id ? tag("You", "ok") : null,
          ),
        sort: (a) => a.name,
      },
      { name: "Email", cell: (a) => a.email ?? sub("-") },
      {
        name: "Role",
        cell: (a) =>
          h(
            "span",
            owns(a) ? "Owner" : a.kind === "adult" ? "Adult" : "Kid",
            a.isAdmin ? tag("Admin", "warn") : null,
          ),
      },
      { name: "Household", cell: (a) => named(inHouseholds(a)[0]) || sub("-") },
      {
        name: "Also in",
        cell: (a) => inHouseholds(a).slice(1).map(named).join(", ") || sub("-"),
      },
      {
        name: "Age",
        cell: (a) => (a.birthday ? String(age(a.birthday)) : "-"),
        sort: (a) => (a.birthday ? age(a.birthday) : -1),
      },
      {
        name: "Max movie rating",
        cell: (a) => ceiling(a, a.movieCeiling),
        sort: (a) => rank(MOVIE_RATINGS, a, a.movieCeiling),
      },
      {
        name: "Max TV rating",
        cell: (a) => ceiling(a, a.tvCeiling),
        sort: (a) => rank(TV_RATINGS, a, a.tvCeiling),
      },
      { name: "Last seen", cell: (a) => when(seen.get(a.id)), sort: (a) => ms(seen.get(a.id)) },
      { name: "Added", cell: (a) => day(a.createdAt), sort: (a) => ms(a.createdAt) },
      {
        name: "",
        cell: (a) =>
          h(
            "button.ib",
            {
              onclick: () =>
                editSheet(
                  ctx,
                  a,
                  owns(a),
                  reload,
                  memberships(a),
                  hhs.filter((x) => x.id !== a.householdId),
                  a.kind === "adult"
                    ? () => signOut(live.filter((d) => d.accountId === a.id))
                    : undefined,
                ),
            },
            "Edit",
          ),
      },
    ],
    // By household, adults first, then the eldest kid, then by name.
    accts
      .filter((a) => !a.pending)
      .sort(
        (a, b) =>
          named(inHouseholds(a)[0]).localeCompare(named(inHouseholds(b)[0])) ||
          Number(a.kind === "kid") - Number(b.kind === "kid") ||
          (a.kind === "kid" ? (a.birthday ?? "").localeCompare(b.birthday ?? "") : 0) ||
          a.name.localeCompare(b.name),
      ),
    "No profiles.",
  );

  const devices = grid<Schemas["Device"]>(
    [
      {
        name: "Name",
        cell: (d) =>
          h("span", h("b", d.name), d.id === ctx.me.device.id ? tag("This browser", "ok") : null),
      },
      {
        name: "Model",
        cell: (d) =>
          d.model
            ? h("span", modelName(d.model), simulated(d.model) ? tag("Simulator") : null)
            : "-",
      },
      {
        name: "Client",
        cell: (d) => [platformName(d.platform), d.appVersion].filter(Boolean).join(" "),
      },
      { name: "Household", cell: (d) => named(d.householdId) },
      { name: "Profile", cell: (d) => byId.get(d.profileId ?? d.accountId)?.name ?? "-" },
      { name: "Last seen", cell: (d) => when(d.lastSeenAt), sort: (d) => ms(d.lastSeenAt) },
      { name: "Added", cell: (d) => day(d.createdAt), sort: (d) => ms(d.createdAt) },
      {
        name: "",
        cell: (d) =>
          confirming("Revoke", `Revoke ${d.name}? It must sign in again.`, () => signOut([d])),
      },
    ],
    live,
    "No devices.",
  );

  const pending = accts.filter((a) => a.pending && !a.revokedAt);
  const invites = await Promise.all(
    pending.map(async (a) => {
      const codes = await ok(api.GET("/join-codes", { params: { query: { accountId: a.id } } }));
      const active = codes.items.find(
        (c) => !c.usedAt && !c.revokedAt && Date.parse(c.expiresAt) > Date.now(),
      );
      return { a, active };
    }),
  );
  const awaiting = grid<(typeof invites)[number]>(
    [
      { name: "Name", cell: ({ a }) => a.name },
      { name: "Email", cell: ({ a }) => sub(a.email ?? "") },
      { name: "Role", cell: () => tag("Adult") },
      {
        name: "Created",
        cell: ({ a }) => sub(local(a.createdAt)),
        sort: ({ a }) => ms(a.createdAt),
      },
      {
        name: "Expires",
        cell: ({ active }) => sub(active ? local(active.expiresAt) : "Expired"),
        sort: ({ active }) => (active ? ms(active.expiresAt) : 0),
      },
      {
        name: "",
        cell: ({ a, active }) =>
          h(
            "span",
            h(
              "button.ib",
              {
                onclick: async () => {
                  const jc =
                    active ??
                    (await ok(
                      api.POST("/join-codes", { body: { accountId: a.id, expiresInDays: 7 } }),
                    ));
                  joinDialog(ctx, a.name, jc);
                },
              },
              "Copy link",
            ),
            confirming("Revoke", `Revoke ${a.name}'s invitation?`, async () => {
              if (active)
                await ok(
                  api.DELETE("/join-codes/{joinCodeId}", {
                    params: { path: { joinCodeId: active.id } },
                  }),
                );
              await ok(
                api.DELETE("/accounts/{accountId}", { params: { path: { accountId: a.id } } }),
              );
              reload();
            }),
          ),
      },
    ],
    invites,
    "",
  );

  const { select: pick, el: picker } = householdPicker(households, (id) => {
    hhGrid.only((hh) => !id || hh.id === id);
    profiles.only((a) => !id || inHouseholds(a).includes(id));
    devices.only((d) => !id || d.householdId === id);
    awaiting.only(({ a }) => !id || inHouseholds(a).includes(id));
  });

  root.replaceChildren(
    header(
      "Households",
      `${households.length} households · ${members(accts)} profiles · ${live.length} devices`,
      ...(picker ? [picker] : []),
    ),
    card("Households", hhGrid.el),
    titled(
      card("Profiles", profiles.el),
      h(
        "button.ib",
        {
          type: "button",
          onclick: () =>
            addProfile(ctx, households, pick.value || ctx.me.household?.id || "", reload),
        },
        "Add profile",
      ),
    ),
    card("Devices", devices.el),
    ...(invites.length ? [card("Awaiting sign-in", awaiting.el)] : []),
  );
}

/** Puts an action on a card's title line. */
const titled = (c: HTMLElement, action: HTMLElement) => (c.querySelector("h2")!.append(action), c);

const members = (a: Account[]) => a.filter((x) => !x.pending).length;

/** Every household a profile is in, its own first. */
const inHouseholds = (a: Account) =>
  a.householdIds ?? (a.householdId === undefined ? [] : [a.householdId]);

/** Puts one of the joined profiles not yet in hh into it, as an accepted offer does. */
function addExisting(
  ctx: Ctx,
  hh: Schemas["Household"],
  name: string,
  candidates: Account[],
  reload: () => void,
) {
  const pick = select(undefined, ...candidates.map((a): [string, string] => [a.id, a.name]));
  pick.required = true;
  const err = errorLine();
  const { box, close } = dialog(`Add an existing profile to ${name}`);
  box.append(
    h(
      "form",
      {
        onsubmit: async (e: Event) => {
          e.preventDefault();
          try {
            await ok(
              ctx.api.PUT("/households/{householdId}/members/{accountId}", {
                params: { path: { householdId: hh.id, accountId: pick.value } },
              }),
            );
            close();
            reload();
          } catch (x) {
            showError(err, (x as Error).message);
          }
        },
      },
      field("Profile", pick),
      err,
      formEnd(close, "Add"),
    ),
  );
}
