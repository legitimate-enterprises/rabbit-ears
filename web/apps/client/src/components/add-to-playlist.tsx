// Add to playlist and Add to station: a button, or a row of a More menu, that opens a dialog of
// the lists the profile may add to (or a name for a new one) and adds to the pick. Adults only.
//
//   <AddToPlaylist kind="movies" what={item.id} edition={() => editionId} as="menu" />
//   <AddToPlaylist kind="music" ids={() => selectedIds} />
//
// what is a title's id or { collectionId }; ids appends many titles in one request instead. A
// title of several editions takes edition() when it names one, and otherwise asks which.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ok, paged, type Api, type Schemas } from "@rabbit-ears/core";
import { editionLabel, needsEdition, type Edition } from "@rabbit-ears/core/editions";
import type { PlaylistKind } from "@rabbit-ears/core/playlists";
import { Dialog, ErrorLine, Field, Input, MenuItem, messageOf } from "@rabbit-ears/web-ui";
import { useSession } from "../session";
import { FormEnd } from "./dialogs";
import { NameBadges } from "./status-marks";

export type AddWhat = string | { collectionId: string };

export interface AddToProps {
  kind: PlaylistKind;
  /** One title, or a collection, as one entry. */
  what?: AddWhat;
  /** Every title it names, appended in one request; read when the pick is made. */
  ids?: () => string[];
  /** The edition the page has chosen, if any. */
  edition?: () => string | undefined;
  /** A secondary button (the default), or a row of a More menu. */
  as?: "button" | "menu";
}

type Target = { id: string; name: string; shared?: boolean; smart?: boolean };

/** Asks which edition of a title; resolves its id, or undefined for Cancel or a dismissal. */
function EditionDialog({ editions, done }: { editions: Edition[]; done: (id?: string) => void }) {
  return (
    <Dialog title="Which edition?" onClose={() => done()}>
      <div className="choices">
        {editions.map((e) => (
          <button className="btn s wide" type="button" key={e.id} onClick={() => done(e.id)}>
            {editionLabel(e)}
          </button>
        ))}
      </div>
      <div className="end">
        <button className="btn s" type="button" onClick={() => done()}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}

function useAskEdition(): [(eds: Edition[]) => Promise<string | undefined>, ReactNode] {
  const [asking, setAsking] = useState<{ eds: Edition[]; done: (id?: string) => void }>();
  const ask = (eds: Edition[]) =>
    new Promise<string | undefined>((resolve) =>
      setAsking({
        eds,
        done: (id) => {
          setAsking(undefined);
          resolve(id);
        },
      }),
    );
  return [ask, asking ? <EditionDialog editions={asking.eds} done={asking.done} /> : null];
}

/**
 * Adds a collection as one entry, or a title with the edition edition() names; without one, a
 * title of several editions asks which.
 */
async function addEntry(
  api: Api,
  profileId: string,
  playlistId: string,
  what: AddWhat,
  edition: (() => string | undefined) | undefined,
  ask: (eds: Edition[]) => Promise<string | undefined>,
) {
  const add = (editionId?: string) =>
    ok(
      api.POST("/profiles/{profileId}/playlists/{playlistId}/entries", {
        params: { path: { profileId, playlistId } },
        body: typeof what === "string" ? { itemId: what, editionId } : what,
      }),
    );
  try {
    return await add(edition?.());
  } catch (x) {
    if (typeof what !== "string" || !needsEdition(x)) throw x;
    const it = await ok(api.GET("/items/{itemId}", { params: { path: { itemId: what } } }));
    const id = await ask(it.editions ?? []);
    // An empty message keeps the dialog open without an error line.
    if (id === undefined) throw new Error("", { cause: x });
    return add(id);
  }
}

/** Appends every item in ids in one request; a title of several editions takes its default. */
const addAll = (api: Api, profileId: string, playlistId: string, ids: string[]) =>
  ok(
    api.POST("/profiles/{profileId}/playlists/{playlistId}/entries/batch", {
      params: { path: { profileId, playlistId } },
      body: { entries: ids.map((itemId) => ({ itemId })) },
    }),
  );

/** The button (or menu row) that opens a dialog of choices from list, or a new one made by make, and adds to the pick. */
function AddButton<T extends Target>({
  label,
  scope,
  noun,
  list,
  make,
  put,
  as,
  after,
}: {
  label: string;
  /** Tells apart the lists this button may offer, for the cache. */
  scope: string;
  noun: string;
  list: () => Promise<T[]>;
  make: (name: string) => Promise<T>;
  put: (target: T) => Promise<unknown>;
  as: "button" | "menu";
  after?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<string>();
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  const choices = useRef<HTMLDivElement>(null);
  const targets = useQuery({
    queryKey: ["add-targets", label, scope],
    queryFn: list,
    enabled: open,
    staleTime: 0,
    gcTime: 0,
  });
  useEffect(() => {
    if (targets.data) choices.current?.querySelector("button")?.focus();
  }, [targets.data]);
  const text = added ?? label;
  const close = () => {
    setOpen(false);
    setError(undefined);
    setName("");
  };
  const add = async (target: T) => {
    await put(target);
    setAdded(`Added to ${target.name}`);
  };
  const fail = (x: unknown) => setError(messageOf(x));
  return (
    <>
      {as === "menu" ? (
        <MenuItem onSelect={() => setOpen(true)}>{text}</MenuItem>
      ) : (
        <button className="btn s" type="button" onClick={() => setOpen(true)}>
          {text}
        </button>
      )}
      {open ? (
        <Dialog title={label} onClose={close}>
          <div className="choices" ref={choices}>
            {targets.isPending ? <p className="sub">Loading</p> : null}
            {(targets.data ?? []).map((c) => (
              <button
                className="btn s wide"
                type="button"
                key={c.id}
                onClick={() => add(c).then(close, fail)}
              >
                {c.name}
                <NameBadges e={c} />
              </button>
            ))}
          </div>
          <form
            onSubmit={(ev) => {
              ev.preventDefault();
              make(name.trim()).then(add).then(close, fail);
            }}
          >
            <Field label={noun}>
              <Input
                type="text"
                required
                maxLength={100}
                placeholder={noun}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <ErrorLine message={error || (targets.error ? messageOf(targets.error) : undefined)} />
            <FormEnd onClose={close} label="Create and add" />
          </form>
        </Dialog>
      ) : null}
      {after}
    </>
  );
}

const writable = (api: Api, profileId: string, kind: PlaylistKind) =>
  paged((offset) =>
    ok(
      api.GET("/profiles/{profileId}/playlists", {
        params: { path: { profileId }, query: { kind, limit: 200, offset } },
      }),
    ),
  ).then((all) => all.filter((p) => p.access !== "read" && !p.smart));

/** Add to playlist: pick one of the playlists of kind the profile edits, or name a new one. */
export function AddToPlaylist({ kind, what, ids, edition, as = "button" }: AddToProps) {
  const { api, profile } = useSession();
  const qc = useQueryClient();
  const [ask, asking] = useAskEdition();
  if (profile.kind !== "adult") return null;
  return (
    <AddButton
      label="Add to playlist"
      scope={kind}
      noun="New playlist"
      as={as}
      after={asking}
      list={() => writable(api, profile.id, kind)}
      make={(name) =>
        ok(
          api.POST("/profiles/{profileId}/playlists", {
            params: { path: { profileId: profile.id } },
            body: { name, kind },
          }),
        )
      }
      put={async (pl) => {
        await (ids
          ? addAll(api, profile.id, pl.id, ids())
          : addEntry(api, profile.id, pl.id, what!, edition, ask));
        void qc.invalidateQueries({ queryKey: ["playlists"] });
        void qc.invalidateQueries({ queryKey: ["playlist", pl.id] });
      }}
    />
  );
}

type Station = Schemas["Station"];

const ownStations = async (api: Api, kind: PlaylistKind) =>
  (
    await paged((offset) =>
      ok(api.GET("/stations", { params: { query: { kind, limit: 200, offset } } })),
    )
  ).filter((s) => s.mine && !s.smart);

/**
 * Reschedule now? once the owner has saved a station or changed what it plays: Now ends the
 * schedule after what is on, Later keeps it. Either answer runs onDone, then closes.
 */
export function AskReschedule({
  stationId,
  onDone,
  onClose,
}: {
  stationId: string;
  onDone?: () => void;
  onClose: () => void;
}) {
  const { api } = useSession();
  const [error, setError] = useState<string>();
  const later = () => {
    onClose();
    onDone?.();
  };
  return (
    <Dialog title="Reschedule now?" onClose={later}>
      <p className="sub">
        Now: what is on finishes, then the new schedule starts. Later: what is scheduled plays out,
        and the change follows as the schedule is extended.
      </p>
      <ErrorLine message={error} />
      <div className="end">
        <button className="btn s" type="button" onClick={later}>
          Later
        </button>
        <button
          className="btn p"
          type="button"
          onClick={() =>
            ok(
              api.POST("/stations/{stationId}/reschedule", { params: { path: { stationId } } }),
            ).then(later, (x: unknown) => setError(messageOf(x)))
          }
        >
          Now
        </button>
      </div>
    </Dialog>
  );
}

/** Add to station: pick one of the adult's own stations of kind, or name a new one; the pick's playlist gets the entry. */
export function AddToStation({ kind, what, ids, edition, as = "button" }: AddToProps) {
  const { api, profile } = useSession();
  const [ask, asking] = useAskEdition();
  // A station just made has nothing scheduled to keep.
  const made = useRef(new Set<string>());
  const [reschedule, setReschedule] = useState<string>();
  if (profile.kind !== "adult") return null;
  return (
    <AddButton<Station>
      label="Add to station"
      scope={kind}
      noun="New station"
      as={as}
      after={
        <>
          {asking}
          {reschedule ? (
            <AskReschedule stationId={reschedule} onClose={() => setReschedule(undefined)} />
          ) : null}
        </>
      }
      list={() => ownStations(api, kind)}
      make={async (name) => {
        const st = await ok(api.POST("/stations", { body: { name, kind, order: "playlist" } }));
        made.current.add(st.id);
        return st;
      }}
      put={async (st) => {
        await (ids
          ? addAll(api, profile.id, st.playlistId, ids())
          : addEntry(api, profile.id, st.playlistId, what!, edition, ask));
        if (!made.current.has(st.id)) setReschedule(st.id);
      }}
    />
  );
}
