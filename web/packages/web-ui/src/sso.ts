// Single sign-on on a sign-in page: the providers, and the result the server's callback leaves
// in the fragment of the app it started from (`/` or `/admin/`).
import { API_BASE, ok, type Api, type Schemas } from "@rabbit-ears/core";
import { tokens } from "./platform";

// The page a sign-on began on, such as /link?code= or /admin/households, kept for the trip to
// the provider: the server's callback returns only to the app's root.
const FROM = "rabbit-ears.sso.from";

const REASONS: Record<string, string> = {
  expired: "That sign-in expired or was started in another browser. Try again.",
  provider_error: "The sign-in provider could not sign you in. Try again, or use your password.",
  not_allowed: "This account is not allowed to sign in here.",
  no_account:
    "No account here is linked to that sign-in. Ask an admin to add you, or use your password.",
};

export type ReturnTo = Schemas["SsoReturnTo"];

/**
 * Takes an `#sso=` or `#sso_error=` fragment off the address. A code is exchanged for this
 * device's token, then done runs with the result as after a password sign-in; otherwise it
 * resolves to the sentence to show, if any.
 */
export async function ssoReturn(
  api: Api,
  deviceName: string,
  done: (r: Schemas["SignInResult"]) => void,
) {
  const f = new URLSearchParams(location.hash.slice(1));
  const code = f.get("sso");
  const reason = f.get("sso_error");
  if (code === null && reason === null) return undefined;
  let from: string | null = null;
  try {
    from = sessionStorage.getItem(FROM);
    sessionStorage.removeItem(FROM);
  } catch {
    /* storage blocked: the sign-on stays where the server sent it */
  }
  history.replaceState(history.state, "", from ?? location.pathname + location.search);
  if (code === null) return REASONS[reason!] ?? "Single sign-on failed. Try again.";
  try {
    const r = await ok(
      api.POST("/auth/sso/exchange", { body: { code, deviceName, platform: "web" } }),
    );
    tokens.set(r.token);
    done(r);
    return undefined;
  } catch {
    return REASONS.expired;
  }
}

/** The enabled providers; none when the list fails. */
export const ssoProviders = (api: Api) => ok(api.GET("/auth/sso-providers")).catch(() => []);

/** Where a provider's button goes; remember() keeps the page to come back to. */
export const ssoStart = (id: string, returnTo: ReturnTo) =>
  `${API_BASE}/auth/sso/${id}/start?returnTo=${returnTo}`;

export function rememberSsoStart() {
  try {
    sessionStorage.setItem(FROM, location.pathname + location.search + location.hash);
  } catch {
    /* storage blocked */
  }
}
