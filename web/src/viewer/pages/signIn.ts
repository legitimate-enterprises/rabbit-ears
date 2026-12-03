import type { Api, Schemas } from "../../api/client";
import { ApiError, MIN_PASSWORD, ok, setToken, tooMany } from "../../shared/api";
import { errorLine, field, h, input, showError } from "../../shared/dom";
import { ssoButtons, ssoReturn } from "../sso";
import { icon, serverName } from "../ui";

type D = { api: Api; done: () => void; brand: () => HTMLElement };
const deviceName = () =>
  `${/Mac|iPhone|iPad|Win|Linux|Android/.exec(navigator.userAgent)?.[0] ?? "Web"} browser`;
const frame = (d: D, card: HTMLElement) => h("div.solo", h("header.top", d.brand()), card);
const submitButton = (label: string) => h("button.btn.p.wide", { type: "submit" }, label);

type SignInD = D & { invite: (code: string) => void; canReset: boolean };

export function signIn(root: HTMLElement, d: SignInD) {
  const email = input("email", { autocomplete: "username", required: true });
  const password = input("password", { autocomplete: "current-password", required: true });
  const err = errorLine();
  const form = h(
    "form.card",
    {
      onsubmit: async (e: Event) => {
        e.preventDefault();
        try {
          const r = await ok(
            d.api.POST("/auth/sign-in", {
              body: {
                email: email.value,
                password: password.value,
                deviceName: deviceName(),
                platform: "web",
              },
            }),
          );
          setToken(r.token);
          whichHousehold(root, d, r);
        } catch (x) {
          showError(
            err,
            x instanceof ApiError && x.status === 401
              ? "Email or password is wrong."
              : x instanceof ApiError && x.status === 429
                ? tooMany(x)
                : (x as Error).message,
          );
        }
      },
    },
    h("h1", `Sign in to ${serverName()}`),
    field("Email", email),
    field("Password", password),
    err,
    submitButton("Sign in"),
    d.canReset &&
      h(
        "a",
        { href: "#", onclick: (e: Event) => (e.preventDefault(), forgotStep(root, d)) },
        "Forgot password?",
      ),
    h(
      "a",
      { href: "#", onclick: (e: Event) => (e.preventDefault(), codeStep(root, d)) },
      "Have an invite code?",
    ),
  );
  root.replaceChildren(frame(d, form));
  void ssoReturn(d.api, deviceName(), (r) => whichHousehold(root, d, r)).then(
    (m) => m && showError(err, m),
  );
  void ssoButtons(d.api, "a.btn.s.wide").then((b) =>
    form.querySelector("button[type=submit]")!.after(...b),
  );
}

/**
 * After a sign-in of an adult in several households, asks which one this browser is in, their
 * own first and picked; only another one is a move. Then sign-in carries on as for one household.
 */
function whichHousehold(root: HTMLElement, d: D, r: Schemas["SignInResult"]) {
  const [own, ...others] = r.households ?? [];
  if (!others.length) return d.done();
  let picked = own.id;
  const err = errorLine();
  const row = (hh: Schemas["HouseholdChoice"], tag: string) =>
    h(
      "label.share",
      h("span.avatar.house", icon("house", 18)),
      h("b", hh.name, h("span.sub", tag)),
      h("input", {
        type: "radio",
        name: "household",
        checked: hh === own,
        onchange: () => (picked = hh.id),
      }),
    );
  const form = h(
    "form.card",
    {
      onsubmit: async (e: Event) => {
        e.preventDefault();
        try {
          // The api was made before the sign-in, so it carries no token of its own.
          if (picked !== own.id)
            await ok(
              d.api.PUT("/me/household", {
                body: { householdId: picked },
                headers: { Authorization: `Bearer ${r.token}` },
              }),
            );
          d.done();
        } catch (x) {
          showError(err, (x as Error).message);
        }
      },
    },
    h("h1", "Which household is this browser in?"),
    h(
      "p.sub",
      "You are in more than one. Who's watching shows the profiles of the household you pick.",
    ),
    h("div.shares", row(own, "Yours"), ...others.map((hh) => row(hh, "Visiting"))),
    err,
    submitButton("Continue"),
    h("p.sub", "Asked once, after signing in. Sign out to change it."),
  );
  root.replaceChildren(frame(d, form));
}

/** Typed text as XXXX-XXXX: uppercase, dash inserted after the fourth character. */
export const dashed = (typed: string) => {
  const v = typed
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase()
    .slice(0, 8);
  return v.length > 4 ? `${v.slice(0, 4)}-${v.slice(4)}` : v;
};

const backToSignIn = (root: HTMLElement, d: SignInD) =>
  h(
    "a",
    { href: "#", onclick: (e: Event) => (e.preventDefault(), signIn(root, d)) },
    "Back to sign in",
  );

/** Asks for an email to mail a reset link to; the answer is the same whether or not it has an account. */
function forgotStep(root: HTMLElement, d: SignInD) {
  const email = input("email", { autocomplete: "username", required: true });
  const err = errorLine();
  root.replaceChildren(
    frame(
      d,
      h(
        "form.card",
        {
          onsubmit: async (e: Event) => {
            e.preventDefault();
            try {
              await ok(d.api.POST("/auth/password-resets", { body: { email: email.value } }));
              root.replaceChildren(
                frame(
                  d,
                  h(
                    "div.card",
                    h("h1", "Check your email"),
                    h("p.sub", "If that address has an account, a reset link is on its way."),
                    backToSignIn(root, d),
                  ),
                ),
              );
            } catch (x) {
              showError(
                err,
                x instanceof ApiError && x.status === 429 ? tooMany(x) : (x as Error).message,
              );
            }
          },
        },
        h("h1", "Reset your password"),
        h("p.sub", "We'll email you a link to choose a new one."),
        field("Email", email),
        err,
        submitButton("Send Reset Link"),
        backToSignIn(root, d),
      ),
    ),
  );
}

/** Manual entry of an XXXX-XXXX code. */
function codeStep(root: HTMLElement, d: SignInD) {
  const code = input("text", { autocomplete: "off", maxLength: 9, required: true });
  code.addEventListener("input", () => (code.value = dashed(code.value)));
  root.replaceChildren(
    frame(
      d,
      h(
        "form.card",
        {
          onsubmit: (e: Event) => (
            e.preventDefault(),
            code.value.length === 9 && d.invite(code.value)
          ),
        },
        h("h1", "Enter your invite code"),
        field("Invite code", code),
        submitButton("Continue"),
      ),
    ),
  );
}

export async function accept(root: HTMLElement, d: D & { code: string }) {
  let preview;
  try {
    preview = await ok(d.api.GET("/join/{code}", { params: { path: { code: d.code } } }));
  } catch (x) {
    const limited = x instanceof ApiError && x.status === 429;
    const back = h("a", { href: "/" }, "Sign in");
    return void root.replaceChildren(
      frame(
        d,
        h(
          "div.card",
          h("h1", limited ? tooMany(x) : "This invite is no longer valid."),
          limited ? null : h("p.sub", "Ask whoever invited you for a new one."),
          back,
        ),
      ),
    );
  }
  const name = input("text", { value: preview.name, required: true, maxLength: 100 });
  const pw = newPassword();
  const err = errorLine();
  const who = preview.invitedBy ?? "Someone";
  root.replaceChildren(
    frame(
      d,
      h(
        "form.card",
        {
          onsubmit: async (e: Event) => {
            e.preventDefault();
            if (!pw.valid()) return;
            try {
              const r = await ok(
                d.api.POST("/join/{code}", {
                  params: { path: { code: d.code } },
                  body: {
                    name: name.value,
                    password: pw.value(),
                    deviceName: deviceName(),
                    platform: "web",
                  },
                }),
              );
              setToken(r.token);
              whichHousehold(root, d, r);
            } catch (x) {
              showError(err, (x as Error).message);
            }
          },
        },
        h("h1", `${who} invited you to ${serverName()}`),
        h("p.sub", "Create your account to join."),
        field("Name", name),
        ...pw.fields,
        err,
        submitButton("Create account"),
        h("p.sub", "This device will show your household. You can add kids after you sign in."),
      ),
    ),
  );
}

/** A new password typed twice; valid() says what is wrong with it before it is sent. */
function newPassword() {
  const pw = input("password", { autocomplete: "new-password", required: true });
  const again = input("password", { autocomplete: "new-password", required: true });
  const err = h("span.err", { hidden: true });
  const valid = () => {
    err.textContent =
      pw.value.length < MIN_PASSWORD
        ? `Use at least ${MIN_PASSWORD} characters.`
        : pw.value !== again.value
          ? "The passwords do not match."
          : "";
    err.hidden = !err.textContent;
    return err.hidden;
  };
  return {
    value: () => pw.value,
    valid,
    fields: [field("Password", pw), field("Confirm password", again), err],
  };
}

/** The page a mailed reset link opens: a new password, then signed in as after a join. */
export function reset(root: HTMLElement, d: D & { token: string }) {
  const pw = newPassword();
  const err = errorLine();
  const gone = () =>
    root.replaceChildren(
      frame(
        d,
        h(
          "div.card",
          h("h1", "This reset link is no longer valid."),
          h("p.sub", "Ask for a new one from the sign-in page."),
          h("a", { href: "/" }, "Sign in"),
        ),
      ),
    );
  // A link cut short in copying can never work.
  if (!/^[A-Za-z0-9_-]{43}$/.test(d.token)) return gone();
  root.replaceChildren(
    frame(
      d,
      h(
        "form.card",
        {
          onsubmit: async (e: Event) => {
            e.preventDefault();
            if (!pw.valid()) return;
            try {
              const r = await ok(
                d.api.POST("/auth/password-resets/{token}", {
                  params: { path: { token: d.token } },
                  body: { password: pw.value(), deviceName: deviceName(), platform: "web" },
                }),
              );
              setToken(r.token);
              whichHousehold(root, d, r);
            } catch (x) {
              if (x instanceof ApiError && x.status === 404) return gone();
              showError(
                err,
                x instanceof ApiError && x.status === 429 ? tooMany(x) : (x as Error).message,
              );
            }
          },
        },
        h("h1", "Choose a new password"),
        h("p.sub", `For your account on ${serverName()}. Your other devices will be signed out.`),
        ...pw.fields,
        err,
        submitButton("Set Password"),
      ),
    ),
  );
}
