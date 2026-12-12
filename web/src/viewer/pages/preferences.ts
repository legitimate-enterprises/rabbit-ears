import { ApiError, MIN_PASSWORD, ok } from "../../shared/api";
import { dialog, errorLine, field, h, input, showError } from "../../shared/dom";
import type { Schemas } from "../../api/client";
import type { Ctx } from "../data";
import { avatar, back, formEnd, icon, swatches } from "../ui";
import { remember, remembered } from "../device";
import { day, webChangelog } from "../../shared/changelog";
import { deleteAccountButton } from "./deleteAccount";
import { friendsPane } from "./friends";
import { householdPane, type HouseholdPage } from "./household";
import { skipped, skipSelect } from "./who";
import { troubleshooting } from "./troubleshooting";

const SECTIONS = {
  browsing: "Browsing",
  playback: "Playback",
  "this-browser": "This browser",
  friends: "Friends",
  household: "Household",
  account: "Account",
  "whats-new": "What's new",
  troubleshooting: "Troubleshooting",
} as const;
type Section = keyof typeof SECTIONS;
type Sub = "password" | "pin" | HouseholdPage;
const PAGES: Partial<Record<Section, readonly Sub[]>> = {
  account: ["password", "pin"],
  household: ["add-kid", "add-adult", "kid"],
};

/**
 * The section, its page and that page's id a #/preferences/<section>[/<page>[/<id>]] route
 * names. One named is picked; none, or one unknown, is Browsing unpicked, which a phone-width
 * window shows as the list of sections alone.
 */
export function prefsRoute(args: string[]): {
  section: Section;
  sub?: Sub;
  id?: string;
  picked: boolean;
} {
  const [s, page, id] = args;
  if (!(s in SECTIONS)) return { section: "browsing", picked: false };
  const section = s as Section;
  // A kid's page names the kid.
  const sub = PAGES[section]?.find((p) => p === page && (p !== "kid" || !!id));
  return { section, sub, id: sub === "kid" ? id : undefined, picked: true };
}

/** Each change saves the active adult's preferences at once and boots again, as /me changed. */
const saver = (ctx: Ctx, err: HTMLElement) => async (body: Schemas["ProfilePreferences"]) => {
  try {
    await ok(
      ctx.api.PUT("/profiles/{profileId}/preferences", {
        params: { path: { profileId: ctx.profile.id } },
        body,
      }),
    );
    // The header, and every listing that hides kids' content, answer from /me again.
    ctx.reload();
  } catch (x) {
    showError(err, (x as Error).message);
  }
};

const switchFor = (label: string, checked: boolean, onchange: () => void) =>
  h("input", {
    type: "checkbox",
    role: "switch",
    "aria-label": label,
    checked,
    onchange,
  }) as HTMLInputElement;

const row = (title: string, text: string, el: HTMLElement) =>
  h("div.row", h("span", h("b", title), h("br"), h("span.sub", text)), el);

/** A row that opens another page, its chevron decor. */
const link = (title: string, href: string, text?: string) =>
  h(
    "a.lnk",
    { href },
    h("span", h("b", title), text ? h("span.sub", text) : null),
    icon("ahead", 16),
  );

type HomeRow = Schemas["HomeRowSetting"];

const HOME_ROWS: Record<HomeRow["kind"], string> = {
  next_up: "Next up",
  on_now: "On now",
  occasion: "Occasions",
  recently_added: "Recently added",
  new_videos: "New from your channels",
};

/**
 * Home's rows after Resume, which is always first: each shown or not, and moved up or down. Each
 * change saves at once and redraws the list in place, focus staying on the control used, or on
 * the row's other move when that one reaches an end.
 */
function homeRows(ctx: Ctx, err: HTMLElement) {
  const list = h("ol.homerows", { "aria-label": "Home rows" });
  const save = async (rows: HomeRow[], focus?: string) => {
    draw(rows, focus);
    try {
      const a = await ok(
        ctx.api.PUT("/profiles/{profileId}/preferences", {
          params: { path: { profileId: ctx.profile.id } },
          body: { homeRows: rows },
        }),
      );
      ctx.profile.homeRows = a.homeRows;
    } catch (x) {
      showError(err, (x as Error).message);
      draw(ctx.profile.homeRows ?? []);
    }
  };
  const draw = (rows: HomeRow[], focus?: string) => {
    list.replaceChildren(
      ...rows.map((r, i) => {
        const name = HOME_ROWS[r.kind];
        const move = (by: -1 | 1, dir: "up" | "down") =>
          h(
            "button.btn.s.move",
            {
              type: "button",
              "aria-label": `Move ${name} ${dir}`,
              disabled: !rows[i + by],
              onclick: () => {
                const next = [...rows];
                [next[i], next[i + by]] = [next[i + by], next[i]];
                const atEnd = !next[i + 2 * by];
                void save(next, `Move ${name} ${atEnd ? (dir === "up" ? "down" : "up") : dir}`);
              },
            },
            icon(dir === "up" ? "chev" : "down"),
          );
        const shown = h("input", {
          type: "checkbox",
          role: "switch",
          "aria-label": name,
          checked: r.enabled,
          onchange: () =>
            void save(
              rows.map((o) => (o === r ? { ...r, enabled: shown.checked } : o)),
              name,
            ),
        }) as HTMLInputElement;
        return h("li.row", h("b", name), h("span.end", shown, move(-1, "up"), move(1, "down")));
      }),
    );
    if (focus) list.querySelector<HTMLElement>(`[aria-label="${focus}"]`)?.focus();
  };
  draw(ctx.profile.homeRows ?? []);
  return list;
}

function browsing(ctx: Ctx, err: HTMLElement): Node[] {
  const save = saver(ctx, err);
  const hide = switchFor("Hide kids' content", !!ctx.profile.hideKidsContent, () =>
    save({ hideKidsContent: hide.checked }),
  );
  return [
    row(
      "Hide kids' content",
      "Leaves movies, shows and channels for kids out of what you browse.",
      hide,
    ),
    h("h3.sec", "Home"),
    h("p.sub", "Resume comes first. Choose which rows follow it, and in what order."),
    homeRows(ctx, err),
  ];
}

/** A language's name in English, else its code. */
const languageName = (code: string) => {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
};

/**
 * The languages of the library's tracks of a kind, and the profile's own when the library no
 * longer has it, after blank; choosing one saves it at once.
 */
function languageSelect(
  ctx: Ctx,
  label: string,
  key: "audioLanguage" | "subtitleLanguage",
  blank: string,
  save: (b: Schemas["ProfilePreferences"]) => Promise<void>,
) {
  const own = ctx.profile[key] ?? "";
  const option = (code: string) =>
    h("option", { value: code, selected: code === own }, code ? languageName(code) : blank);
  const s = h(
    "select.in",
    { "aria-label": label, onchange: () => void save({ [key]: s.value }) },
    option(""),
    own ? option(own) : null,
  ) as HTMLSelectElement;
  void ok(ctx.api.GET("/track-languages"))
    .then((l) => {
      const codes = key === "audioLanguage" ? l.audio : l.subtitle;
      const all = [...new Set([...codes, ...(own ? [own] : [])])].sort();
      s.replaceChildren(option(""), ...all.map(option));
    })
    .catch(() => {});
  return s;
}

function playback(ctx: Ctx, err: HTMLElement): Node[] {
  const save = saver(ctx, err);
  const auto = switchFor("Autoplay", ctx.profile.autoplay !== false, () =>
    save({ autoplay: auto.checked }),
  );
  const skipBy = (label: string, key: "skipForwardSeconds" | "skipBackSeconds") => {
    const s = skipSelect(label, ctx.profile[key], () => void save({ [key]: skipped(s) }));
    return s;
  };
  return [
    row("Autoplay", "Plays what's up next 10 seconds after a title ends.", auto),
    row(
      "Audio language",
      "Plays a title's audio in this language when it has it.",
      languageSelect(ctx, "Audio language", "audioLanguage", "File's default", save),
    ),
    row(
      "Subtitle language",
      "Shows subtitles in this language when the audio is in another, and its forced subtitles when not.",
      languageSelect(ctx, "Subtitle language", "subtitleLanguage", "Forced only", save),
    ),
    row(
      "Skip forward",
      "How far the player's forward button and → jump.",
      skipBy("Skip forward", "skipForwardSeconds"),
    ),
    row(
      "Skip back",
      "How far the player's back button and ← jump.",
      skipBy("Skip back", "skipBackSeconds"),
    ),
  ];
}

/** Kept in this browser for the signed-in adult, never saved to the server. */
function thisBrowser(ctx: Ctx): Node[] {
  const account = ctx.me.account.id;
  const r = remembered(account);
  const toggle = (label: string, on: boolean) =>
    switchFor(label, on, () => {
      remember(account, { profile: keep.checked, skipPin: skip.checked });
      skipRow.hidden = !keep.checked;
    });
  const keep = toggle("Remember profile", r.profile);
  const skip = toggle("Skip PIN", r.skipPin);
  const skipRow = row("Skip PIN", "Opens without asking for that profile's PIN.", skip);
  skipRow.hidden = !r.profile;
  return [
    h("p.sub", `On this browser, for ${ctx.me.account.name}'s sign-in.`),
    row(
      "Remember profile",
      "Opens as the last profile used here instead of at Who's watching.",
      keep,
    ),
    skipRow,
  ];
}

function whatsNew(): Node[] {
  if (!webChangelog.length) return [h("p.sub", "Nothing here yet.")];
  return webChangelog.map((e) =>
    h("div.log", h("span.sub", day(e.date)), h("ul", ...e.changes.map((c) => h("li", c)))),
  );
}

/**
 * An adult only visiting this household leaves it; their own household and things stay. The
 * server signs out a device of the leaving adult's own; any other goes back to Who's watching.
 */
function leave(ctx: Ctx) {
  const e = errorLine();
  const d = dialog(
    "Leave this household?",
    h(
      "form",
      {
        onsubmit: (ev: Event) => {
          ev.preventDefault();
          ok(
            ctx.api.DELETE("/profiles/{profileId}", {
              params: { path: { profileId: ctx.profile.id } },
            }),
          ).then(
            () => {
              d.close();
              location.hash = "#/who";
              ctx.reload();
            },
            (x: Error) => showError(e, x.message),
          );
        },
      },
      h("p.sub", "You stay in your own household. Nothing of yours is deleted."),
      e,
      formEnd(() => d.close(), "Leave"),
    ),
  );
}

/** A visiting adult leaves in place of setting a PIN; Admin is the admin's only. */
function account(ctx: Ctx): Node[] {
  return [
    link("Password", "#/preferences/account/password"),
    ctx.profile.present
      ? row(
          "Leave this household",
          "You stay in your own household. Nothing of yours is deleted.",
          h("button.btn.s", { type: "button", onclick: () => leave(ctx) }, "Leave this household…"),
        )
      : link(
          "PIN",
          "#/preferences/account/pin",
          "Four digits, asked for when anyone switches to you.",
        ),
    ...(ctx.me.account.isAdmin ? [link("Admin", "#/admin")] : []),
    row(
      "Delete account",
      "Removes your account and what is yours from this server.",
      deleteAccountButton(ctx),
    ),
  ];
}

const toAccount = (ctx: Ctx) => {
  // The boot that follows draws Account, and /me again says whether a PIN is set.
  history.replaceState(null, "", "#/preferences/account");
  ctx.reload();
};

function password(ctx: Ctx): Node[] {
  const current = input("password", { required: true, autocomplete: "current-password" });
  const next = input("password", { required: true, autocomplete: "new-password" });
  const again = input("password", { required: true, autocomplete: "new-password" });
  const err = errorLine();
  const done = h("p.sub", { role: "status" });
  const form = h(
    "form",
    {
      onsubmit: async (e: Event) => {
        e.preventDefault();
        done.textContent = "";
        // Same rules as choosing one on a join link.
        if (next.value.length < MIN_PASSWORD)
          return showError(err, `Use at least ${MIN_PASSWORD} characters.`);
        if (next.value !== again.value) return showError(err, "The new passwords do not match.");
        try {
          await ok(
            ctx.api.PUT("/me/password", {
              body: { currentPassword: current.value, newPassword: next.value },
            }),
          );
          err.hidden = true;
          (form as HTMLFormElement).reset();
          done.textContent = "Password changed.";
        } catch (x) {
          showError(
            err,
            x instanceof ApiError && x.status === 403
              ? "The current password is wrong."
              : (x as Error).message,
          );
        }
      },
    },
    field("Current password", current),
    field("New password", next),
    field("Confirm new password", again),
    err,
    done,
    h("div.end", h("button.btn.p", { type: "submit" }, "Save")),
  );
  return [h("p.sub", `For ${ctx.profile.name}. Your other devices are signed out.`), form];
}

function pin(ctx: Ctx): Node[] {
  const code = input("password", {
    required: true,
    inputMode: "numeric",
    maxLength: 4,
    pattern: "[0-9]{4}",
    autocomplete: "off",
  });
  const err = errorLine();
  const path = { params: { path: { profileId: ctx.profile.id } } };
  const run = (p: Promise<unknown>) =>
    p.then(
      () => toAccount(ctx),
      (x: Error) => showError(err, x.message),
    );
  return [
    h("p.sub", "Four digits, asked for when anyone switches to you."),
    h(
      "form",
      {
        onsubmit: (e: Event) => {
          e.preventDefault();
          void run(
            ok(ctx.api.PUT("/profiles/{profileId}/pin", { ...path, body: { pin: code.value } })),
          );
        },
      },
      field("PIN", code),
      err,
      h(
        "div.end",
        ctx.profile.hasPin &&
          h(
            "button.btn.s",
            {
              type: "button",
              onclick: () => void run(ok(ctx.api.DELETE("/profiles/{profileId}/pin", path))),
            },
            "Remove PIN",
          ),
        h("button.btn.p", { type: "submit" }, "Save"),
      ),
    ),
  ];
}

/**
 * The active adult's Preferences: who they are and their Color beside the sections, and the
 * chosen section's pane. Below the phone breakpoint the stylesheet shows the list alone until
 * a section is picked, then that section alone.
 */
export async function preferences(ctx: Ctx, args: string[]): Promise<HTMLElement[]> {
  // A kid sets only their own playback; any other address is that section.
  const kid = ctx.profile.kind === "kid";
  if (kid && (args[0] !== "playback" || args.length > 1)) {
    history.replaceState(null, "", "#/preferences/playback");
    args = ["playback"];
  }
  const { section, picked, id, ...r } = prefsRoute(args);
  // A visiting adult has no PIN here and manages nothing; such an address shows its section.
  const sub = ctx.profile.present && r.sub !== "password" ? undefined : r.sub;
  const err = errorLine();
  const count = h("span.n", { "aria-hidden": "true", hidden: true });
  const cats = Object.entries(kid ? { playback: SECTIONS.playback } : SECTIONS).map(
    ([key, label]) =>
      h(
        "a.cat",
        {
          href: `#/preferences/${key}`,
          "aria-current": key === section ? "page" : undefined,
        },
        label,
        key === "friends" ? count : null,
      ),
  );
  const friendsLink = cats.find((c) => c.getAttribute("href") === "#/preferences/friends");
  const badge = (n: number) => {
    count.textContent = n ? String(n) : "";
    count.hidden = !n;
    if (n) friendsLink?.setAttribute("aria-label", `Friends, ${n} request${n === 1 ? "" : "s"}`);
    else friendsLink?.removeAttribute("aria-label");
  };
  const title =
    sub === "password"
      ? "Change password"
      : sub === "pin"
        ? ctx.profile.hasPin
          ? "Change your PIN"
          : "Set a PIN"
        : SECTIONS[section];
  const heading = h("h2", { tabindex: "-1" }, title);
  const body =
    section === "browsing"
      ? browsing(ctx, err)
      : section === "playback"
        ? playback(ctx, err)
        : section === "this-browser"
          ? thisBrowser(ctx)
          : section === "friends"
            ? await friendsPane(ctx, heading, badge)
            : section === "household"
              ? await householdPane(ctx, heading, sub as HouseholdPage | undefined, id)
              : section === "whats-new"
                ? whatsNew()
                : section === "troubleshooting"
                  ? troubleshooting(ctx)
                  : sub === "password"
                    ? password(ctx)
                    : sub === "pin"
                      ? pin(ctx)
                      : account(ctx);
  if (section !== "friends" && !kid)
    ok(ctx.api.GET("/friend-requests")).then(
      (q) => badge(q.incoming.length),
      () => {},
    );
  const pane = h(
    "section.pane",
    sub ? back(SECTIONS[section], `#/preferences/${section}`) : null,
    section === "friends" ? null : heading,
    ...body,
    err,
  );
  const nav = h(
    "nav",
    { "aria-label": "Preferences sections" },
    h("h1", "Preferences"),
    h("div.ident", avatar(ctx.profile, 40), h("b", ctx.profile.name)),
    // A Gravatar picture stands in for the color, which stays stored.
    ctx.profile.avatarUrl || kid
      ? null
      : swatches(ctx.profile.color, (color) => void saver(ctx, err)({ color })),
    ...cats,
  );
  if (picked)
    // Choosing a section replaced the link that had focus; its heading takes it.
    setTimeout(() => {
      if (
        heading.isConnected &&
        (!document.activeElement || document.activeElement === document.body)
      )
        heading.focus();
    });
  return [
    h(
      `div.prefs${picked ? ".picked" : ""}`,
      picked && !sub
        ? h("a.up.back", { href: "#/preferences" }, icon("back", 16), "Preferences")
        : null,
      nav,
      pane,
    ),
  ];
}
