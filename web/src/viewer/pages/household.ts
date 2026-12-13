import { ApiError, ok } from "../../shared/api";
import { makeAdultCopy } from "../../shared/makeAdult";
import { dialog, errorLine, field, h, input, showError } from "../../shared/dom";
import type { Schemas } from "../../api/client";
import type { Ctx } from "../data";
import { toast } from "../handoff";
import { avatar, formEnd, icon } from "../ui";
import { day, gone } from "./friends";
import { nameDialog } from "./playlists";
import { addAdult, addKid, editKid, invite } from "./who";

type Account = Schemas["Account"];

const KIND = { kid: "Kid", adult: "Adult" } as const;
const shared = (p: Account) => (p.households ?? 1) > 1;

const path = (p: Account) => ({ params: { path: { profileId: p.id } } });

// A confirm-style dialog around a form; submit runs act, errors stay in the dialog.
function ask(
  title: string,
  text: string | Node,
  go: string,
  extra: Node[],
  act: () => Promise<unknown>,
) {
  const e = errorLine();
  const d = dialog(
    title,
    h(
      "form",
      {
        onsubmit: (ev: Event) => {
          ev.preventDefault();
          act().then(d.close, (x: Error) => showError(e, x.message));
        },
      },
      h("p.sub", text),
      ...extra,
      e,
      formEnd(() => d.close(), go),
    ),
  );
  return d;
}

/** Removes p, or only takes p out of this household when another holds them too; then done. */
function remove(ctx: Ctx, p: Account, done: () => void) {
  ask(
    shared(p) ? `Remove ${p.name} from this household?` : `Remove ${p.name}?`,
    shared(p)
      ? `${p.name} stays in their other household${p.households! > 2 ? "s" : ""}. Nothing of theirs is deleted.`
      : p.kind === "kid"
        ? "Their account and watch history are deleted."
        : "Their account and watch history are deleted, and their devices are signed out.",
    "Remove",
    [],
    async () => (await ok(ctx.api.DELETE("/profiles/{profileId}", path(p))), done()),
  );
}

/** Makes kid p a pending adult, then shows their join code. */
function toAdult(ctx: Ctx, p: Account, show: (jc: Schemas["JoinCode"]) => void) {
  const email = input("email", { required: true, autocomplete: "off" });
  const copy = makeAdultCopy(p.name);
  ask(copy.title, copy.warning, copy.action, [field("Email", email)], async () => {
    const r = await ok(
      ctx.api.POST("/profiles/{profileId}/make-adult", {
        ...path(p),
        body: { email: email.value, expiresInDays: 7 },
      }),
    );
    show(r.joinCode);
  });
}

// The offer sheet, as Add Friend: one of ps is offered to whoever holds an email, and the answer
// says nothing of them.
function offer(ctx: Ctx, ps: Account[]) {
  const pick = h(
    "select.in",
    ...ps.map((p) => h("option", { value: p.id }, p.name)),
  ) as HTMLSelectElement;
  const chosen = () => ps.find((p) => p.id === pick.value)!;
  const help = h("span");
  const describe = () => {
    const { name } = chosen();
    help.textContent = `Offer ${name} to an adult in another household by their email. Once they accept, ${name} appears in Who's watching there with the same watch history, playlists and limits, and the adults there can change ${name}'s settings as you can.`;
  };
  describe();
  pick.onchange = describe;
  const email = input("email", {
    required: true,
    autocomplete: "off",
    placeholder: "name@example.com",
  });
  const d = ask(
    "Share a Profile",
    help,
    "Send Offer",
    [field("Profile", pick), field("Email of an adult in the other household", email)],
    async () => {
      try {
        await ok(
          ctx.api.POST("/household/offers", {
            body: { profileId: chosen().id, email: email.value.trim() },
          }),
        );
      } catch (x) {
        if (x instanceof ApiError && x.status === 400)
          throw new Error("Enter a valid email address.", { cause: x });
        if (x instanceof ApiError && x.status === 429)
          throw new Error("You've sent a lot of offers today. Try again later.", { cause: x });
        throw x;
      }
      toast("If they're on this server, they'll get your offer.");
      ctx.reload();
    },
  );
  const send = d.box.querySelector<HTMLButtonElement>("button[type=submit]")!;
  send.disabled = true;
  email.oninput = () => (send.disabled = !email.value.trim() || !email.checkValidity());
  email.focus();
}

/**
 * A kid's Edit, below its form: what cannot be taken back, Make adult for the owner and
 * Remove. Make adult shows the join code in place of page.
 */
function kidActions(ctx: Ctx, p: Account, page: HTMLElement): Node[] {
  const isOwner = ctx.profile.id === ctx.me.household?.adultId;
  const back = () => ((location.hash = "#/preferences/household"), ctx.reload());
  const row = (label: string, text: string, go: string, on: () => void, danger = false) =>
    h(
      "div.row",
      h("span", h("b", label), h("br"), h("span.sub", text)),
      h(danger ? "button.btn.s.danger" : "button.btn.s", { type: "button", onclick: on }, go),
    );
  return [
    h(
      "div.dangers",
      isOwner &&
        row(
          `Make ${p.name} an adult`,
          "They lose their limits and join with a code.",
          `${makeAdultCopy(p.name).action}…`,
          () =>
            toAdult(ctx, p, (jc) =>
              page.replaceChildren(
                invite(
                  ctx,
                  p.name,
                  jc,
                  h("button.btn.p", { type: "button", onclick: back }, "Done"),
                ),
              ),
            ),
          true,
        ),
      shared(p)
        ? row(
            `Remove ${p.name} from this household`,
            "They stay in their other households.",
            "Remove…",
            () => remove(ctx, p, back),
            true,
          )
        : row(
            `Remove ${p.name}`,
            "Deletes their profile and watch history.",
            "Remove…",
            () => remove(ctx, p, back),
            true,
          ),
    ),
  ];
}

export type HouseholdPage = "add-kid" | "add-adult" | "kid";

/**
 * Preferences' Household pane, or one of its pages, which titles the pane's heading itself.
 * Visiting adults are kept from the pages by the route.
 */
export async function householdPane(
  ctx: Ctx,
  heading: HTMLElement,
  sub?: HouseholdPage,
  id?: string,
): Promise<Node[]> {
  if (sub === "add-kid") return ((heading.textContent = "Add a kid"), addKid(ctx));
  if (sub === "add-adult") return ((heading.textContent = "Add an adult"), addAdult(ctx));
  if (sub === "kid") {
    const kid = await editKid(ctx, id!);
    heading.textContent = `Edit ${kid.name}`;
    const page = h("div.kid", ...kid.form);
    page.append(...kidActions(ctx, kid.account, page));
    return [page];
  }
  return household(ctx);
}

/**
 * Members of the device household with what the active adult may do to each:
 * any adult edits and removes kids; only the owner resends codes and removes
 * anyone else. An adult only visiting manages nothing. Each adult's own PIN,
 * and a visiting adult's leaving, are on Preferences' Account. The server
 * enforces the same rule.
 */
async function household(ctx: Ctx): Promise<Node[]> {
  const ownerId = ctx.me.household?.adultId;
  const isOwner = ctx.profile.id === ownerId;
  const visiting = !!ctx.profile.present;
  const [{ items: members }, offers] = await Promise.all([
    ok(ctx.api.GET("/profiles")),
    visiting ? undefined : ok(ctx.api.GET("/household/offers")),
  ]);
  const page = h("div.household");
  const err = errorLine();
  // Membership changed, so Who's watching needs /me again.
  const doneBtn = () => h("button.btn.p", { type: "button", onclick: ctx.reload }, "Done");
  const showCode = (name: string, jc: Schemas["JoinCode"]) =>
    page.replaceChildren(invite(ctx, name, jc, doneBtn()));
  const run = (p: Promise<unknown>) => p.catch((e: Error) => showError(err, e.message));

  const resend = (p: Account) =>
    run(
      ok(ctx.api.POST("/profiles/{profileId}/join-code", path(p))).then((r) =>
        showCode(p.name, r.joinCode),
      ),
    );
  const act = (label: string, on: () => unknown) =>
    h("button.btn.s", { type: "button", onclick: on }, label);
  const hh = ctx.me.household;
  // Any adult whose own household this is renames it; /me again carries the new name.
  const rename = (name: string) =>
    nameDialog("Rename household", "Save", name, async (n) => {
      await ok(ctx.api.PUT("/household", { body: { name: n } }));
      ctx.reload();
    });
  // The profiles the server lets this adult offer: not one only visiting, nor one yet to join.
  const shareable = members.filter((p) => !p.present && !p.pending && !p.revokedAt);
  const removeAct = (p: Account) =>
    act(shared(p) ? "Remove from this household…" : "Remove", () => remove(ctx, p, ctx.reload));
  const actions = (p: Account) => {
    if (visiting) return [];
    if (p.present) return [act("Remove from this household…", () => remove(ctx, p, ctx.reload))];
    const owned = isOwner && p.id !== ownerId;
    // A kid's Make adult and Remove are on their Edit.
    if (p.kind === "kid")
      return [h("a.btn.s", { href: `#/preferences/household/kid/${p.id}` }, "Edit")];
    if (!owned) return [];
    return [p.pending && act("Resend code", () => resend(p)), removeAct(p)];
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
  const sharing = (p: Account) =>
    p.present
      ? "Visiting from another household"
      : shared(p)
        ? `In ${p.households} households`
        : "";
  const row = (
    p: Pick<Account, "id" | "name" | "color" | "avatarUrl">,
    sub: (Node | string)[],
    buttons: (HTMLElement | false | undefined)[],
    pic = p,
  ) =>
    h(
      "li",
      avatar(pic, 40),
      h("span", h("b", p.name), h("span.sub", ...sub)),
      h("span.grow"),
      ...buttons,
    );
  // Offers received and sent share one list; one sent shows only what was sent, the same whoever
  // holds the email.
  const offerPath = (id: string) => ({ params: { path: { offerId: id } } });
  const offerAct = (label: string, cls: string, on: () => Promise<unknown>) =>
    h(
      `button.btn.${cls}`,
      { type: "button", onclick: () => void on().catch((e: Error) => toast(e.message)) },
      label,
    );
  const received = (offers?.incoming ?? []).map((o) => {
    const li: HTMLElement = row(
      { id: o.profileId, name: o.profileName },
      [
        `${KIND[o.profileKind]} · ${o.fromName} offers to share ${o.profileName} with your household`,
      ],
      [
        offerAct("Decline", "s", async () => {
          li.remove();
          await gone(ok(ctx.api.DELETE("/household/offers/{offerId}", offerPath(o.id))));
          ctx.reload();
        }),
        offerAct("Accept", "p", async () => {
          try {
            await ok(ctx.api.POST("/household/offers/{offerId}/accept", offerPath(o.id)));
          } catch (e) {
            if (!(e instanceof ApiError) || ![404, 409].includes(e.status)) throw e;
            if (e.status === 409) toast(`${o.profileName} can no longer be added.`);
          }
          ctx.reload();
        }),
      ],
      { id: o.fromProfileId, name: o.fromName, color: o.fromColor, avatarUrl: o.fromAvatarUrl },
    );
    return li;
  });
  const sent = (offers?.outgoing ?? []).map((o) =>
    h(
      "li",
      h(
        "span",
        h("b", o.email),
        h("span.sub", `${o.profileName} · Sent ${day(o.createdAt)} · Expires ${day(o.expiresAt)}`),
      ),
      h("span.grow"),
      offerAct("Withdraw", "s", async () => {
        await gone(ok(ctx.api.DELETE("/household/offers/{offerId}", offerPath(o.id))));
        ctx.reload();
      }),
    ),
  );
  const list = (title: string, kind: Account["kind"]) => [
    h("h3.sec", title),
    h(
      "ul.members",
      { "aria-label": title },
      ...members
        .filter((p) => p.kind === kind)
        .map((p) => {
          const s = sharing(p);
          return row(p, [label(p), ...(s ? [" · ", icon("users", 13), s] : [])], actions(p));
        }),
    ),
  ];
  const add = (show: boolean, href: string, text: string) =>
    show ? h("div.end", h("a.btn.s", { href }, text)) : null;

  const parts = [
    hh && h("div.row", h("b", hh.name), !visiting && act("Rename", () => rename(hh.name))),
    err,
    ...list("Adults", "adult"),
    add(!visiting && isOwner, "#/preferences/household/add-adult", "Add adult"),
    ...list("Kids", "kid"),
    add(!visiting, "#/preferences/household/add-kid", "Add kid"),
    !visiting &&
      shareable.length > 0 &&
      h(
        "div.end",
        act("Share a Profile…", () => offer(ctx, shareable)),
      ),
    members.some(shared) &&
      h(
        "p.sub",
        "A shared profile is the same in every household it is in: one watch history, one set of playlists and limits. Adults in each of its households can change a kid's settings.",
      ),
    ...(received.length || sent.length
      ? [
          h("h3.sec", "Pending offers"),
          h("ul.members", { "aria-label": "Pending offers" }, ...received, ...sent),
        ]
      : []),
  ];
  for (const n of parts) if (n) page.append(n);
  return [page];
}
