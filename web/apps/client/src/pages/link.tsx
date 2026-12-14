// Link a TV: an adult enters the code a TV shows, sees which device asked, and approves or denies
// it.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ApiError, ok } from "@rabbit-ears/core";
import { ago } from "@rabbit-ears/core/format";
import {
  Avatar,
  Brand,
  dashed,
  ErrorLine,
  Field,
  Icon,
  Input,
  messageOf,
} from "@rabbit-ears/web-ui";
import { useSession } from "../session";

const CODE = /^[0-9A-Z]{4}-[0-9A-Z]{4}$/;

function problem(x: unknown) {
  if (!(x instanceof ApiError)) return messageOf(x);
  if (x.status === 404)
    return "That code is unknown, has expired or was already used. Check the code on the TV or ask it for a new one.";
  if (x.status === 429) return "Too many tries. Wait a few minutes and try again.";
  return x.message;
}

/** The page's card under the brand and who is signed in; focus moves its title to the reader. */
function Card({ title, focus, children }: { title: string; focus?: boolean; children: ReactNode }) {
  const { health, profile } = useSession();
  const h1 = useRef<HTMLHeadingElement>(null);
  useEffect(() => void (focus && h1.current?.focus()), [focus]);
  return (
    <div className="solo">
      <header className="top">
        <Brand name={health.serverName ?? "Rabbit Ears"} />
        <span className="grow" />
        <Avatar p={profile} size={32} />
        {profile.name}
      </header>
      <div className="card">
        <h1 ref={h1} tabIndex={focus ? -1 : undefined}>
          {title}
        </h1>
        {children}
      </div>
    </div>
  );
}

const NeedsAdult = () => (
  <Card title="Link a TV">
    <p className="sub">
      Only the adult who signed in on this device can link a TV. Switch to their profile first.
    </p>
    <Link className="btn s" to="/who">
      Switch profile
    </Link>
  </Card>
);

export default function LinkPage() {
  const { api, profile, signOut } = useSession();
  const [params] = useSearchParams();
  const [code, setCode] = useState(() => dashed(params.get("code") ?? ""));
  const [acting, setActing] = useState(false);
  const [refused, setRefused] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [outcome, setOutcome] = useState<{ title: string; text: string }>();

  // Looked up once typed in full; a slower answer for an earlier code is a different query.
  const look = useQuery({
    queryKey: ["link", code],
    queryFn: () => ok(api.GET("/link/{code}", { params: { path: { code } } })),
    enabled: profile.kind === "adult" && CODE.test(code),
    staleTime: 0,
    gcTime: 0,
  });
  const lookStatus = look.error instanceof ApiError ? look.error.status : undefined;
  // A 401 is a dead device token.
  useEffect(() => {
    if (lookStatus === 401) signOut();
  }, [lookStatus, signOut]);

  if (profile.kind !== "adult" || refused || lookStatus === 403) return <NeedsAdult />;
  if (outcome)
    return (
      <Card title={outcome.title} focus>
        <p className="sub">{outcome.text}</p>
        <Link className="btn p" to="/">
          Done
        </Link>
      </Card>
    );

  const found = look.data;
  const err = failure ?? (look.error && lookStatus !== 401 ? problem(look.error) : undefined);
  const decide = async (yes: boolean) => {
    if (!found) return;
    setActing(true);
    const path = { params: { path: { code } } };
    try {
      if (yes) {
        await ok(api.POST("/link/{code}/approve", path));
        setOutcome({
          title: "TV linked",
          text: `${found.deviceName} will sign in to ${profile.name}’s household.`,
        });
      } else {
        await ok(api.POST("/link/{code}/deny", path));
        setOutcome({ title: "Not linked", text: `${found.deviceName} was not signed in.` });
      }
    } catch (x) {
      setActing(false);
      // A 403 means a kid or another adult's profile is active.
      if (x instanceof ApiError && x.status === 401) signOut();
      else if (x instanceof ApiError && x.status === 403) setRefused(true);
      else setFailure(problem(x));
    }
  };

  return (
    <Card title="Link a TV">
      <p className="sub">Enter the code shown on the TV.</p>
      <Field label="Code">
        <Input
          type="text"
          className="code"
          autoComplete="off"
          maxLength={9}
          aria-label="Code"
          autoCapitalize="characters"
          value={code}
          onChange={(e) => {
            setCode(dashed(e.target.value));
            setFailure(undefined);
          }}
        />
      </Field>
      <ErrorLine message={err} />
      <div className="found" aria-live="polite">
        {found && CODE.test(code) ? (
          <>
            <div className="device">
              <Icon name="tv" size={28} />
              <div>
                <b>{found.deviceName}</b>
                <span className="sub">Asked to sign in {ago(found.createdAt)}</span>
              </div>
            </div>
            {found.fromHomeNetwork ? null : (
              <p className="warn" role="alert">
                This device asked from outside your home network. Link it only if it is a TV you are
                setting up yourself right now.
              </p>
            )}
            <div className="pair">
              <button
                className="btn p"
                type="button"
                disabled={acting}
                onClick={() => void decide(true)}
              >
                Link this TV
              </button>
              <button
                className="btn s"
                type="button"
                disabled={acting}
                onClick={() => void decide(false)}
              >
                Cancel
              </button>
            </div>
            <p className="sub">The TV will show {profile.name}’s household. PINs still apply.</p>
          </>
        ) : null}
      </div>
    </Card>
  );
}
