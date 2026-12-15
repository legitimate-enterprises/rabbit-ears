// A profile's playlists as tiles, and the New playlist button that makes one: the Playlists view
// of the Movies, TV, Music and YouTube pages. Each holds one library kind; kids own none and
// only read what is shared with them.
import { useState } from "react";
import { useNavigate, Link } from "react-router";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { ok, paged } from "@rabbit-ears/core";
import { count, sharedBy, type Playlist, type PlaylistKind } from "@rabbit-ears/core/playlists";
import { createSmart } from "@rabbit-ears/core/rules";
import { Art, Icon } from "@rabbit-ears/web-ui";
import { useSession, type Session } from "../session";
import { NameDialog } from "./dialogs";
import { RuleEditor } from "./rule-editor";
import { marked, StatusMarks } from "./status-marks";
import { Section } from "./tile";

/** A playlist's art with its Shared and Smart marks; exposed only when it carries marks. */
export function PlaylistCover({ p, cls }: { p: Playlist; cls: string }) {
  return (
    <Art
      id={p.id}
      src={(p.imageUrl ?? p.posterUrl) || undefined}
      kind="playlist"
      cls={cls}
      exposed={marked(p)}
    >
      <StatusMarks e={p} />
    </Art>
  );
}

export function PlaylistTile({ p }: { p: Playlist }) {
  return (
    <Link className="poster" to={`/playlist/${p.id}`}>
      <PlaylistCover p={p} cls="sq" />
      <b>{p.name}</b>
      <span className="sub">{count(p)}</span>
      {p.ownerName ? <span className="sub">{sharedBy(p)}</span> : null}
    </Link>
  );
}

/** Every playlist of kind the profile may see. */
export const listPlaylists = ({ api, profile }: Session, kind: PlaylistKind) =>
  paged((offset) =>
    ok(
      api.GET("/profiles/{profileId}/playlists", {
        params: { path: { profileId: profile.id }, query: { kind, limit: 200, offset } },
      }),
    ),
  );

/**
 * Whether the profile gets a Playlists view of kind: an adult always, a kid once a playlist of
 * kind is shared with them. A failed check shows none.
 */
export const hasPlaylists = (s: Session, kind: PlaylistKind) =>
  s.profile.kind === "adult"
    ? Promise.resolve(true)
    : ok(
        s.api.GET("/profiles/{profileId}/playlists", {
          params: { path: { profileId: s.profile.id }, query: { kind, limit: 1 } },
        }),
      ).then(
        (p) => p.items.length > 0,
        () => false,
      );

/** Whether the page of kind offers a Playlists view; read again when a playlist changes. */
export function usePlaylistsShown(kind: PlaylistKind) {
  const session = useSession();
  return useSuspenseQuery({
    queryKey: ["playlists", "shown", kind],
    queryFn: () => hasPlaylists(session, kind),
    meta: { live: ["playlist"] },
  }).data;
}

/**
 * The Playlists view of kind: the profile's playlists as tiles and, for an adult, a New
 * playlist button whose dialog opens the new one (its Smart switch opens the rule editor first).
 */
export function PlaylistsView({ kind }: { kind: PlaylistKind }) {
  const session = useSession();
  const { api, profile } = session;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: tiles } = useSuspenseQuery({
    queryKey: ["playlists", kind],
    queryFn: () => listPlaylists(session, kind),
    // Each tile's unwatched count and progress derive from its rows.
    meta: { live: ["playlist"], watch: () => "aggregate" },
  });
  const [naming, setNaming] = useState(false);
  const [smart, setSmart] = useState<string>();
  const adult = profile.kind === "adult";
  const path = { profileId: profile.id };
  const create = (name: string, k: PlaylistKind) =>
    ok(api.POST("/profiles/{profileId}/playlists", { params: { path }, body: { name, kind: k } }));
  return (
    <>
      <div className="filters">
        <span className="grow" />
        {adult ? (
          <button className="btn s" type="button" onClick={() => setNaming(true)}>
            <Icon name="plus" size={16} />
            New playlist
          </button>
        ) : null}
      </div>
      <Section label="Playlists">
        {tiles.length ? (
          <div className="grid sq">
            {tiles.map((p) => (
              <PlaylistTile key={p.id} p={p} />
            ))}
          </div>
        ) : (
          <p className="sub">No playlists yet.</p>
        )}
      </Section>
      {naming ? (
        <NameDialog
          heading="New playlist"
          go="Create"
          act={async (name) => {
            const made = await create(name, kind);
            void qc.invalidateQueries({ queryKey: ["playlists"] });
            void navigate(`/playlist/${made.id}`);
          }}
          smart={setSmart}
          onClose={() => setNaming(false)}
        />
      ) : null}
      {smart !== undefined ? (
        <RuleEditor
          heading="New smart playlist"
          kind={kind}
          kindChoice="choose"
          save={async (d) => {
            const made = await createSmart(
              () => create(smart, d.kind),
              (playlistId) =>
                ok(
                  api.PUT("/profiles/{profileId}/playlists/{playlistId}/rules", {
                    params: { path: { ...path, playlistId } },
                    body: d.rules,
                  }),
                ),
              (playlistId) =>
                ok(
                  api.DELETE("/profiles/{profileId}/playlists/{playlistId}", {
                    params: { path: { ...path, playlistId } },
                  }),
                ),
            );
            void qc.invalidateQueries({ queryKey: ["playlists"] });
            void navigate(`/playlist/${made.id}`);
          }}
          onClose={() => setSmart(undefined)}
        />
      ) : null}
    </>
  );
}
