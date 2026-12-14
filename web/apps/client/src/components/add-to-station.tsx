// Add to station: an adult picks one of their own stations of a kind, or names a new one, and
// what the page shows is added to the station's playlist. Used from a title's More menu and from
// a grid's selection bar; a kid sees nothing.
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ok, paged, type Schemas } from "@rabbit-ears/core";
import { editionLabel, needsEdition } from "@rabbit-ears/core/editions";
import type { Station } from "@rabbit-ears/core/stations";
import { Dialog, ErrorLine, Field, Icon, Input, messageOf } from "@rabbit-ears/web-ui";
import { useSession } from "../session";
import { useReschedule } from "./station-dialogs";

/** What is added: one title, a collection as one entry, or each of several titles. */
export type AddWhat = string | { collectionId: string } | { itemIds: string[] };

export interface AddToStationProps {
  /** The kind of station to offer; what is added must be of it. */
  kind: Schemas["PlaylistKind"];
  /** What to add, or a function asked for it when the button is pressed. */
  what: AddWhat | (() => AddWhat);
  /** The edition a title's page has chosen; without one, a title of several editions asks. */
  edition?: () => string | undefined;
  /** A button of its own, or a row of a More menu. */
  as?: "button" | "menuitem";
  /** Added to the button's classes, as "act" in a selection bar. */
  className?: string;
  disabled?: boolean;
}

const BADGES = { shared: "Shared", smart: "Smart Playlist" } as const;

const badges = (s: { shared?: boolean; smart?: boolean }) =>
  (["shared", "smart"] as const)
    .filter((k) => s[k])
    .map((k) => (
      <span key={k} className="nb">
        <span role="img" aria-label={BADGES[k]} title={BADGES[k]}>
          <Icon name={k === "shared" ? "users" : "sparkle"} size={12} />
        </span>
      </span>
    ));

export function AddToStation({
  kind,
  what,
  edition,
  as = "button",
  className,
  disabled,
}: AddToStationProps) {
  const { api, profile } = useSession();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<string>();
  const [error, setError] = useState<string>();
  const [name, setName] = useState("");
  const [asking, setAsking] = useState<{
    editions: Schemas["Edition"][];
    pick: (id?: string) => void;
  }>();
  const { ask, dialog } = useReschedule();
  const stations = useQuery({
    queryKey: ["stations", kind],
    queryFn: () =>
      paged((offset) =>
        ok(api.GET("/stations", { params: { query: { kind, limit: 200, offset } } })),
      ),
    enabled: open,
  });
  if (profile.kind !== "adult") return null;

  const askEdition = (editions: Schemas["Edition"][]) =>
    new Promise<string | undefined>((done) =>
      setAsking({
        editions,
        pick: (id) => (setAsking(undefined), done(id)),
      }),
    );

  const put = async (playlistId: string) => {
    const w = typeof what === "function" ? what() : what;
    const path = { params: { path: { profileId: profile.id, playlistId } } };
    if (typeof w === "object" && "itemIds" in w)
      return ok(
        api.POST("/profiles/{profileId}/playlists/{playlistId}/entries/batch", {
          ...path,
          body: { entries: w.itemIds.map((itemId) => ({ itemId })) },
        }),
      );
    const add = (editionId?: string) =>
      ok(
        api.POST("/profiles/{profileId}/playlists/{playlistId}/entries", {
          ...path,
          body: typeof w === "string" ? { itemId: w, editionId } : w,
        }),
      );
    try {
      return await add(edition?.());
    } catch (x) {
      if (typeof w !== "string" || !needsEdition(x)) throw x;
      const it = await ok(api.GET("/items/{itemId}", { params: { path: { itemId: w } } }));
      const id = await askEdition(it.editions ?? []);
      // An empty message keeps the dialog open without an error line.
      if (id === undefined) throw new Error("", { cause: x });
      return add(id);
    }
  };

  // A station just made has nothing scheduled to keep, so only an existing one asks.
  const addTo = async (s: Station, made = false) => {
    try {
      setError(undefined);
      await put(s.playlistId);
      setAdded(s.name);
      setOpen(false);
      void qc.invalidateQueries({ queryKey: ["station", s.id] });
      if (!made) ask(s.id);
    } catch (x) {
      setError(messageOf(x));
    }
  };

  const create = async (e: FormEvent) => {
    e.preventDefault();
    try {
      setError(undefined);
      const s = await ok(
        api.POST("/stations", { body: { name: name.trim(), kind, order: "playlist" } }),
      );
      void qc.invalidateQueries({ queryKey: ["stations"] });
      await addTo(s, true);
    } catch (x) {
      setError(messageOf(x));
    }
  };

  const show = () => {
    setName("");
    setError(undefined);
    setOpen(true);
  };
  const label = added ? `Added to ${added}` : "Add to station";
  const own = (stations.data ?? []).filter((s) => s.mine && !s.smart);
  return (
    <>
      {as === "menuitem" ? (
        <button type="button" className="opt" role="menuitem" onClick={show}>
          <span className="grow">{label}</span>
        </button>
      ) : (
        <button
          type="button"
          className={["btn s", className].filter(Boolean).join(" ")}
          disabled={disabled}
          onClick={show}
        >
          {label}
        </button>
      )}
      {open ? (
        <Dialog
          title="Add to station"
          onClose={() => {
            setOpen(false);
            setError(undefined);
          }}
        >
          <div className="choices">
            {stations.isPending ? <p className="sub">Loading</p> : null}
            {own.map((s) => (
              <button key={s.id} type="button" className="btn s wide" onClick={() => void addTo(s)}>
                {s.name}
                {badges(s)}
              </button>
            ))}
          </div>
          <form onSubmit={(e) => void create(e)}>
            <Field label="New station">
              <Input
                type="text"
                required
                maxLength={100}
                placeholder="New station"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <ErrorLine
              message={error ?? (stations.error ? messageOf(stations.error) : undefined)}
            />
            <div className="end">
              <button className="btn s" type="button" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button className="btn p" type="submit">
                Create and add
              </button>
            </div>
          </form>
        </Dialog>
      ) : null}
      {asking ? (
        <Dialog title="Which edition?" onClose={() => asking.pick()}>
          <div className="choices">
            {asking.editions.map((e) => (
              <button
                key={e.id}
                type="button"
                className="btn s wide"
                onClick={() => asking.pick(e.id)}
              >
                {editionLabel(e)}
              </button>
            ))}
          </div>
          <div className="end">
            <button className="btn s" type="button" onClick={() => asking.pick()}>
              Cancel
            </button>
          </div>
        </Dialog>
      ) : null}
      {dialog}
    </>
  );
}
