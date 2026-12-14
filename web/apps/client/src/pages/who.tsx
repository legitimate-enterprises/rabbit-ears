// Who's watching: picks the profile this device acts as. Opening it locks the device until a
// profile is picked, so every page and the admin app answer device_locked until then.
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { ApiError, ok, type Schemas } from "@rabbit-ears/core";
import { Avatar, Brand, ErrorLine, Icon, messageOf, useDismiss } from "@rabbit-ears/web-ui";
import { profileTabs } from "../device";
import { safeThen } from "../hooks/use-to-who";
import { resetMusic } from "../music/engine";
import { useSession, type Session } from "../session";

type Profile = Schemas["Account"];

/** Unlocks p for this device, tells this browser's other tabs, and answers as p from then. */
async function unlock(
  s: Session,
  navigate: (to: string) => unknown,
  p: Profile,
  to: string,
  pin?: string,
) {
  await ok(
    s.api.POST("/profiles/{profileId}/unlock", {
      params: { path: { profileId: p.id } },
      body: pin ? { pin } : {},
    }),
  );
  profileTabs.postMessage("switched");
  await navigate(to);
  await s.reload();
}

export default function WhoPage() {
  const s = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [query] = useSearchParams();
  const then = safeThen(query.get("then"));
  // This tab's music stops with the profile it played for; a video stops as its player is left.
  useEffect(() => resetMusic(), []);
  // Locks once per visit. Unsent, the picker still shows: the device stays as it was, unlocked.
  useSuspenseQuery({
    queryKey: ["who-lock"],
    queryFn: () =>
      ok(s.api.POST("/me/lock")).then(
        () => {
          // A tab opened on a device already locked tells no one, or tabs would wake one another forever.
          if (!s.me.locked) profileTabs.postMessage("locked");
          // Stops the live follower; the pick's reload reads locked: false and starts it again.
          qc.setQueryData<typeof s.me>(["me"], (m) => m && { ...m, locked: true });
          return true;
        },
        (e) => {
          if (e instanceof ApiError && e.status === 401) throw e;
          return false;
        },
      ),
    gcTime: 0,
  });
  const [pinFor, setPinFor] = useState<Profile>();
  const pick = (p: Profile) =>
    p.hasPin ? setPinFor(p) : void unlock(s, navigate, p, then).catch(() => {});
  // Invited adults appear once they have joined.
  const ready = s.me.profiles.filter((p) => !p.pending && !p.revokedAt);
  const owner = s.me.profiles.find((p) => p.id === s.me.household?.adultId) ?? s.me.account;
  // The remembered profile is picked at once, as the page load asked.
  const picked = useRef(false);
  useEffect(() => {
    const remembered = ready.find((p) => p.id === query.get("pick"));
    if (remembered && !picked.current) {
      picked.current = true;
      pick(remembered);
    }
  });
  return (
    <>
      <header className="top">
        <Brand name={s.health.serverName ?? "Rabbit Ears"} mark={false} to={false} />
      </header>
      <div className="whopage">
        <h1 className="big">Who's watching?</h1>
        <div className="profiles">
          {ready.map((p) => (
            <a
              key={p.id}
              className="who"
              href="#"
              onClick={(e) => {
                e.preventDefault();
                pick(p);
              }}
            >
              <span className="big">
                <Avatar p={p} size={120} />
                {p.hasPin ? (
                  <span className="pin" role="img" aria-label="PIN required">
                    <Icon name="lock" size={16} />
                  </span>
                ) : null}
              </span>
              {p.name}
            </a>
          ))}
        </div>
        <p className="sub">
          This browser is in {owner.name}'s household.{" "}
          <a
            href="#"
            onClick={(e) => {
              e.preventDefault();
              s.signOut();
            }}
          >
            Not you? Sign in as someone else
          </a>
        </p>
      </div>
      {pinFor ? (
        <PinDialog
          p={pinFor}
          close={() => setPinFor(undefined)}
          enter={(pin) => unlock(s, navigate, pinFor, then, pin)}
        />
      ) : null}
    </>
  );
}

function PinDialog({
  p,
  close,
  enter,
}: {
  p: Profile;
  close: () => void;
  enter: (pin: string) => Promise<void>;
}) {
  const [pin, setPin] = useState("");
  const [err, setErr] = useState<string>();
  const [shake, setShake] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const dismiss = useDismiss(scrim, close);
  useEffect(() => field.current?.focus(), []);
  const typed = async (value: string) => {
    const v = value.replace(/\D/g, "");
    setPin(v);
    if (v.length < 4) return;
    try {
      await enter(v);
    } catch (e) {
      setPin("");
      setShake((n) => n + 1);
      setErr(
        e instanceof ApiError && e.code === "pin_locked"
          ? "Too many tries. Try again in 15 minutes."
          : e instanceof ApiError && e.status === 403
            ? "Wrong PIN."
            : messageOf(e),
      );
    }
  };
  return (
    <div className="scrim" ref={scrim} {...dismiss}>
      <div
        className="dialog pinbox"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pt"
        onClick={() => field.current?.focus()}
      >
        <Avatar p={p} size={72} />
        <h2 id="pt">Enter {p.name}'s PIN</h2>
        <div
          key={shake}
          className={`dots${shake ? " shake" : ""}`}
          role="img"
          aria-label={`PIN, ${pin.length} of 4 digits entered`}
        >
          {[0, 1, 2, 3].map((i) => (
            <i key={i} className={i < pin.length ? "on" : undefined} />
          ))}
        </div>
        <input
          ref={field}
          className="in hidden"
          type="password"
          inputMode="numeric"
          maxLength={4}
          autoComplete="off"
          aria-label={`${p.name}'s PIN`}
          value={pin}
          onChange={(e) => void typed(e.target.value)}
        />
        <ErrorLine message={err} />
        <p className="sub">Forgot PIN? An adult in your household can reset it</p>
        <button className="btn s wide" type="button" onClick={close}>
          Cancel
        </button>
      </div>
    </div>
  );
}
