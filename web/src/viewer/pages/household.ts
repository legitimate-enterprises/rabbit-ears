import { ApiError, ok } from "../../shared/api";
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
    return kid.form;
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
  const path = (p: Account) => ({ params: { path: { profileId: p.id } } });

  // A confirm-style dialog around a form; submit runs act, errors stay in the dialog.
  const ask = (
    title: string,
    text: string,
    go: string,
    extra: Node[],
    act: () => Promise<unknown>,
  ) => {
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
  };
  // A profile another household holds too only leaves this one.
  const remove = (p: Account) =>
    ask(
      shared(p) ? `Remove ${p.name} from this household?` : `Remove ${p.name}?`,
      shared(p)
        ? `${p.name} stays in their other household${p.households! > 2 ? "s" : ""}. Nothing of theirs is deleted.`
        : p.kind === "kid"
          ? "Their account and watch history are deleted."
          : "Their account and watch history are deleted, and their devices are signed out.",
      "Remove",
      [],
      async () => (await ok(ctx.api.DELETE("/profiles/{profileId}", path(p))), ctx.reload()),
    );
  const toAdult = (p: Account) => {
    const email = input("email", { required: true, autocomplete: "off" });
    ask(
      `Change ${p.name} to an adult?`,
      "They join with a code like any adult you add, and keep their watch history.",
      "Change to adult",
      [field("Email", email)],
      async () => {
        const r = await ok(
          ctx.api.POST("/profiles/{profileId}/make-adult", {
            ...path(p),
            body: { email: email.value, expiresInDays: 7 },
          }),
        );
        showCode(p.name, r.joinCode);
      },
    );
  };
  const resend = (p: Account) =>
    run(
      ok(ctx.api.POST("/profiles/{profileId}/join-code", path(p))).then((r) =>
        showCode(p.name, r.joinCode),
      ),
    );
  // The offer sheet, as Add Friend: p is offered to whoever holds an email, and the answer says nothing of them.
  const offer = (p: Account) => {
    const email = input("email", {
      required: true,
      autocomplete: "off",
      placeholder: "name@example.com",
    });
    const d = ask(
      `Share ${p.name}`,
      `Offer ${p.name} to an adult in another household by their email. Once they accept, ${p.name} appears in Who's watching there with the same watch history, playlists and limits, and the adults there can change ${p.name}'s settings as you can.`,
      "Send Offer",
      [field("Email", email)],
      async () => {
        try {
          await ok(
            ctx.api.POST("/household/offers", {
              body: { profileId: p.id, email: email.value.trim() },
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
  };

  const act = (label: string, on: () => unknown) =>
    h("button.btn.s", { type: "button", onclick: on }, label);
  const hh = ctx.me.household;
  // Any adult whose own household this is renames it; /me again carries the new name.
  const rename = (name: string) =>
    nameDialog("Rename household", "Save", name, async (n) => {
      await ok(ctx.api.PUT("/household", { body: { name: n } }));
      ctx.reload();
    });
  const share = (p: Account) =>
    !p.pending && !p.revokedAt && act("Share with another household…", () => offer(p));
  const removeAct = (p: Account) =>
    act(shared(p) ? "Remove from this household…" : "Remove", () => remove(p));
  const actions = (p: Account) => {
    if (visiting) return [];
    if (p.present) return [act("Remove from this household…", () => remove(p))];
    const owned = isOwner && p.id !== ownerId;
    if (p.kind === "kid")
      return [
        h("a.btn.s", { href: `#/preferences/household/kid/${p.id}` }, "Edit"),
        share(p),
        owned && act("Change to adult", () => toAdult(p)),
        removeAct(p),
      ];
    if (!owned) return [share(p)];
    return [p.pending && act("Resend code", () => resend(p)), share(p), removeAct(p)];
  };
  const label = (p: Account) =>
    [
      p.id === ownerId ? "Owner" : p.pending ? "Invited" : p.kind === "kid" ? "Kid" : "Adult",
      p.pending &&
        (p.inviteExpiresAt
          ? `Code expires ${new Date(p.inviteExpiresAt).toLocaleDateString()}`
          : "Code expired"),
      p.kind === "kid" &&
        (p.filterMode === "allow_list"
          ? "Only titles you choose"
          : `Movies up to ${p.movieCeiling}, TV up to ${p.tvCeiling}`),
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
  ) =>
    h(
      "li",
      avatar(p, 40),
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
