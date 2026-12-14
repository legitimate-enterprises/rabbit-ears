// The owner's Share sheet: each household they are in and each profile they may share with, or
// already have, with an access control that writes at once. A kid only views.
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ok, paged, type Api, type Schemas } from "@rabbit-ears/core";
import { plural } from "@rabbit-ears/core/format";
import { Avatar, Dialog, ErrorLine, Icon, messageOf } from "@rabbit-ears/web-ui";
import { useSession } from "../session";

type Access = Schemas["PlaylistShareAccess"];
const ACCESS: [Access | "", string][] = [
  ["", "Not shared"],
  ["read", "Can view"],
  ["write", "Can edit"],
];

/** The writes behind one access control: share, change the access, stop sharing. */
interface Writes {
  create: (a: Access) => Promise<unknown>;
  change: (a: Access) => Promise<unknown>;
  remove: () => Promise<unknown>;
}

/**
 * A control holds still while its write is out, so writes never overlap; a failed one shows why
 * and puts the control back on the access the server still holds.
 */
function AccessControl({
  name,
  value,
  kid,
  writes,
  onError,
}: {
  name: string;
  value: Access | undefined;
  kid: boolean;
  writes: Writes;
  onError: (message?: string) => void;
}) {
  const [now, setNow] = useState<Access | "">(value ?? "");
  const [busy, setBusy] = useState(false);
  const select = useRef<HTMLSelectElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (!busy && refocus.current) {
      refocus.current = false;
      select.current?.focus();
    }
  }, [busy]);
  return (
    <select
      className="in"
      ref={select}
      aria-label={`Access for ${name}`}
      value={now}
      disabled={busy}
      onChange={(e) => {
        onError(undefined);
        const to = e.target.value as Access | "";
        refocus.current = document.activeElement === select.current;
        setBusy(true);
        (!now ? writes.create(to as Access) : !to ? writes.remove() : writes.change(to))
          .then(
            () => setNow(to),
            (x: unknown) => onError(messageOf(x)),
          )
          .finally(() => setBusy(false));
      }}
    >
      {(kid ? ACCESS.slice(0, 2) : ACCESS).map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
}

const page = <T,>(get: (offset: number) => Promise<{ items: T[]; nextOffset?: number }>) =>
  paged(get);

async function load(api: Api, profileId: string, playlistId: string) {
  const base = { path: { profileId, playlistId } };
  const [households, hshares, shares, candidates] = await Promise.all([
    ok(api.GET("/profiles/{profileId}/share-households", { params: { path: { profileId } } })),
    page((offset) =>
      ok(
        api.GET("/profiles/{profileId}/playlists/{playlistId}/household-shares", {
          params: { ...{ path: base.path }, query: { limit: 200, offset } },
        }),
      ),
    ),
    page((offset) =>
      ok(
        api.GET("/profiles/{profileId}/playlists/{playlistId}/shares", {
          params: { path: base.path, query: { limit: 200, offset } },
        }),
      ),
    ),
    page((offset) =>
      ok(
        api.GET("/profiles/{profileId}/share-candidates", {
          params: { path: { profileId }, query: { limit: 200, offset } },
        }),
      ),
    ),
  ]);
  return { households: households.items, hshares, shares, candidates };
}

/** Closing either way (Done, Escape, the scrim) calls onDone, so the page beneath follows the changes. */
export function ShareDialog({
  playlist,
  onDone,
}: {
  playlist: Pick<Schemas["Playlist"], "id" | "name">;
  onDone: () => void;
}) {
  const { api, profile } = useSession();
  const [error, setError] = useState<string>();
  const data = useQuery({
    queryKey: ["playlist-shares", playlist.id],
    queryFn: () => load(api, profile.id, playlist.id),
    staleTime: 0,
    gcTime: 0,
  });
  const path = { profileId: profile.id, playlistId: playlist.id };
  const d = data.data;
  const shown = error ?? (data.error ? messageOf(data.error) : undefined);
  const named = new Map(
    d && d.households.length > 1 ? d.households.map((h) => [h.id, h.name]) : [],
  );
  const ids = new Set(d?.candidates.map((c) => c.profileId));
  const who = d ? [...d.candidates, ...d.shares.filter((s) => !ids.has(s.profileId))] : [];
  return (
    <Dialog title="Share" onClose={onDone}>
      <p className="sub">{playlist.name}</p>
      <section aria-label="Households">
        <h2>Households</h2>
        <ul className="shares">
          {(d?.households ?? []).map((hh) => {
            const one = { params: { path: { ...path, householdId: hh.id } } };
            return (
              <li className="share" key={hh.id}>
                <span className="avatar house">
                  <Icon name="house" size={18} />
                </span>
                <b>
                  {hh.name}
                  <span className="sub">{plural(hh.profiles, "profile")}</span>
                </b>
                <AccessControl
                  name={hh.name}
                  value={d!.hshares.find((s) => s.householdId === hh.id)?.access}
                  kid={false}
                  onError={setError}
                  writes={{
                    create: (access) =>
                      ok(
                        api.POST("/profiles/{profileId}/playlists/{playlistId}/household-shares", {
                          params: { path },
                          body: { householdId: hh.id, access },
                        }),
                      ),
                    change: (access) =>
                      ok(
                        api.PUT(
                          "/profiles/{profileId}/playlists/{playlistId}/household-shares/{householdId}",
                          { ...one, body: { access } },
                        ),
                      ),
                    remove: () =>
                      ok(
                        api.DELETE(
                          "/profiles/{profileId}/playlists/{playlistId}/household-shares/{householdId}",
                          one,
                        ),
                      ),
                  }}
                />
              </li>
            );
          })}
        </ul>
      </section>
      <section aria-label="Profiles">
        <h2>Profiles</h2>
        {d && !who.length ? (
          <p className="sub">No one else to share with yet.</p>
        ) : (
          <ul className="shares">
            {who.map((c) => {
              const one = { params: { path: { ...path, shareProfileId: c.profileId } } };
              const sub = [named.get(c.householdId!), c.kind === "kid" && "Kid"]
                .filter(Boolean)
                .join(" · ");
              return (
                <li className="share" key={c.profileId}>
                  <Avatar
                    p={{ id: c.profileId, name: c.name, color: c.color, avatarUrl: c.avatarUrl }}
                    size={36}
                  />
                  <b>
                    {c.name}
                    {sub ? <span className="sub">{sub}</span> : null}
                  </b>
                  <AccessControl
                    name={c.name}
                    value={d!.shares.find((s) => s.profileId === c.profileId)?.access}
                    kid={c.kind === "kid"}
                    onError={setError}
                    writes={{
                      create: (access) =>
                        ok(
                          api.POST("/profiles/{profileId}/playlists/{playlistId}/shares", {
                            params: { path },
                            body: { profileId: c.profileId, access },
                          }),
                        ),
                      change: (access) =>
                        ok(
                          api.PUT(
                            "/profiles/{profileId}/playlists/{playlistId}/shares/{shareProfileId}",
                            { ...one, body: { access } },
                          ),
                        ),
                      remove: () =>
                        ok(
                          api.DELETE(
                            "/profiles/{profileId}/playlists/{playlistId}/shares/{shareProfileId}",
                            one,
                          ),
                        ),
                    }}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <ErrorLine message={shown} />
      <div className="end">
        <button className="btn s" type="button" onClick={onDone}>
          Done
        </button>
      </div>
    </Dialog>
  );
}
