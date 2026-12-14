// The active profile's Preferences: who they are and their Color beside the sections, and the
// chosen section's pane. Below the phone breakpoint the stylesheet shows the list alone until a
// section is picked, then that section alone. A kid sets only their own playback.
import { Suspense, useMemo, useState, type ReactNode } from "react";
import { Link, Navigate, useParams } from "react-router";
import { ok, type Schemas } from "@rabbit-ears/core";
import { Avatar, ErrorLine, Icon, messageOf } from "@rabbit-ears/web-ui";
import { useSession } from "../session";
import { Account, Password, Pin } from "../preferences/account";
import { PrefsContext, type Prefs } from "../preferences/context";
import Friends, { useFriendRequests } from "../preferences/friends";
import HouseholdPane from "../preferences/household";
import { Browsing, Playback, ThisBrowser, WhatsNew } from "../preferences/panes";
import { prefsRoute, SECTIONS, type HouseholdPage } from "../preferences/route";
import Troubleshooting from "../preferences/troubleshooting";
import { Swatches } from "../preferences/ui";

export default function PreferencesPage() {
  const { profile } = useSession();
  const args = (useParams()["*"] ?? "").split("/").filter(Boolean);
  // A kid sets only their own playback; any other address is that section.
  if (profile.kind === "kid" && (args[0] !== "playback" || args.length > 1))
    return <Navigate replace to="/preferences/playback" />;
  return <Preferences args={args} />;
}

function Preferences({ args }: { args: string[] }) {
  const { api, profile, reload } = useSession();
  const kid = profile.kind === "kid";
  const { section, picked, id, ...r } = prefsRoute(args);
  // A visiting adult has no PIN here and manages nothing; such an address shows its section.
  const sub = profile.present && r.sub !== "password" ? undefined : r.sub;
  const [error, setError] = useState<string>();
  const requests = useFriendRequests(!kid);
  const incoming = requests.data?.incoming.length ?? 0;

  const prefs: Prefs = useMemo(
    () => ({
      picked,
      fail: (x) => setError(messageOf(x)),
      async save(body: Schemas["ProfilePreferences"]) {
        try {
          await ok(
            api.PUT("/profiles/{profileId}/preferences", {
              params: { path: { profileId: profile.id } },
              body,
            }),
          );
          // The header, and every listing that hides kids' content, answer from /me again.
          await reload();
        } catch (x) {
          setError(messageOf(x));
        }
      },
    }),
    [api, profile.id, picked, reload],
  );

  let body: ReactNode;
  if (section === "browsing") body = <Browsing />;
  else if (section === "playback") body = <Playback />;
  else if (section === "this-browser") body = <ThisBrowser />;
  else if (section === "friends") body = <Friends />;
  else if (section === "household")
    body = <HouseholdPane sub={sub as HouseholdPage | undefined} id={id} />;
  else if (section === "whats-new") body = <WhatsNew />;
  else if (section === "troubleshooting") body = <Troubleshooting />;
  else if (sub === "password") body = <Password />;
  else if (sub === "pin") body = <Pin />;
  else body = <Account />;

  const cats = Object.entries(kid ? { playback: SECTIONS.playback } : SECTIONS);
  return (
    <PrefsContext.Provider value={prefs}>
      <div className={`prefs${picked ? " picked" : ""}`}>
        {picked && !sub ? (
          <Link className="up back" to="/preferences">
            <Icon name="back" size={16} />
            Preferences
          </Link>
        ) : null}
        <nav aria-label="Preferences sections">
          <h1>Preferences</h1>
          <div className="ident">
            <Avatar p={profile} size={40} />
            <b>{profile.name}</b>
          </div>
          {/* A Gravatar picture stands in for the color, which stays stored. */}
          {profile.avatarUrl || kid ? null : (
            <Swatches value={profile.color} onPick={(color) => void prefs.save({ color })} />
          )}
          {cats.map(([key, label]) => (
            <Link
              key={key}
              className="cat"
              to={`/preferences/${key}`}
              aria-current={key === section ? "page" : undefined}
              aria-label={
                key === "friends" && incoming
                  ? `Friends, ${incoming} request${incoming === 1 ? "" : "s"}`
                  : undefined
              }
            >
              {label}
              {key === "friends" ? (
                <span className="n" aria-hidden="true" hidden={!incoming}>
                  {incoming || ""}
                </span>
              ) : null}
            </Link>
          ))}
        </nav>
        <section className="pane">
          <PaneBody>{body}</PaneBody>
          <ErrorLine message={error} />
        </section>
      </div>
    </PrefsContext.Provider>
  );
}

/** A pane reads its own data while the sections beside it stay. */
const PaneBody = ({ children }: { children: ReactNode }) => (
  <Suspense fallback={<p className="sub">Loading</p>}>{children}</Suspense>
);
