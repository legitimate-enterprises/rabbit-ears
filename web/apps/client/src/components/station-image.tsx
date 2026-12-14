// The custom image the owner of a station sets: a file from the device, one of its titles'
// artwork, or a link the server fetches once. The server checks and keeps it.
import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { ok, paged, type Api, type Schemas } from "@rabbit-ears/core";
import { artChoices, type Target } from "@rabbit-ears/core/cover-image";
import { Art, Dialog, ErrorLine, Field, Input, messageOf } from "@rabbit-ears/web-ui";
import { useSession } from "../session";

type Body = Schemas["CustomImageInput"];
type Owner = { profileId: string; playlistId: string };

function put(api: Api, t: Target, body: Body | Blob) {
  const file = body instanceof Blob;
  const opts = {
    body: body as Body,
    ...(file
      ? {
          bodySerializer: (b: unknown) => b as BodyInit,
          headers: { "Content-Type": "application/octet-stream" },
        }
      : {}),
  };
  return "station" in t
    ? ok(api.PUT("/stations/{stationId}/image", { params: { path: t.station }, ...opts }))
    : ok(
        api.PUT("/profiles/{profileId}/playlists/{playlistId}/image", {
          params: { path: t.playlist },
          ...opts,
        }),
      );
}

const remove = (api: Api, t: Target) =>
  "station" in t
    ? ok(api.DELETE("/stations/{stationId}/image", { params: { path: t.station } }))
    : ok(
        api.DELETE("/profiles/{profileId}/playlists/{playlistId}/image", {
          params: { path: t.playlist },
        }),
      );

function ImageDialog({
  target,
  playlist,
  onDone,
  onClose,
}: {
  target: Target;
  playlist: Owner;
  onDone: () => void;
  onClose: () => void;
}) {
  const { api } = useSession();
  const [error, setError] = useState<string>();
  const [link, setLink] = useState("");
  const entries = useQuery({
    queryKey: ["playlist-entries", playlist.playlistId],
    queryFn: () =>
      paged((offset) =>
        ok(
          api.GET("/profiles/{profileId}/playlists/{playlistId}/entries", {
            params: { path: playlist, query: { limit: 200, offset } },
          }),
        ),
      ),
  });
  const set = (body: Body | Blob) =>
    put(api, target, body).then(
      () => (onClose(), onDone()),
      (x) => setError(messageOf(x)),
    );
  const choices = entries.data ? artChoices(entries.data) : [];
  return (
    <Dialog title="Set image" className="imagepick" onClose={onClose}>
      <Field label="Upload a file">
        <Input
          type="file"
          accept="image/jpeg,image/png,image/gif,image/webp"
          onChange={(e) => e.target.files?.[0] && void set(e.target.files[0])}
        />
      </Field>
      <h2 className="sec">Pick a title&apos;s artwork</h2>
      {entries.data && !choices.length ? (
        <p className="sub">Nothing in it has artwork to pick.</p>
      ) : (
        <div className="picks" role="list" aria-label="Artwork">
          {choices.map((c) => (
            <button
              key={`${c.itemId}-${c.kind}`}
              type="button"
              className="pick"
              role="listitem"
              aria-label={c.label}
              title={c.label}
              onClick={() => void set({ itemId: c.itemId, kind: c.kind })}
            >
              <Art id={c.itemId} src={c.url} cls={c.kind === "backdrop" ? "st" : "p"} />
            </button>
          ))}
        </div>
      )}
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (link.trim()) void set({ url: link.trim() });
        }}
      >
        <Field label="Paste an image link">
          <Input
            type="url"
            placeholder="https://"
            maxLength={2048}
            value={link}
            onChange={(e) => setLink(e.target.value)}
          />
        </Field>
        <div className="end">
          <button className="btn s" type="submit">
            Use link
          </button>
        </div>
      </form>
      <ErrorLine message={error ?? (entries.error ? messageOf(entries.error) : undefined)} />
      <div className="end">
        <button className="btn s" type="button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}

/** The owner's Set image and, with one set, Remove image buttons; done runs once either has. */
export function ImageButtons({
  target,
  playlist,
  imageUrl,
  done,
}: {
  target: Target;
  playlist: Owner;
  imageUrl?: string;
  done: () => void;
}) {
  const { api } = useSession();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn s" type="button" onClick={() => setOpen(true)}>
        Set image
      </button>
      {imageUrl ? (
        <button className="btn s" type="button" onClick={() => void remove(api, target).then(done)}>
          Remove image
        </button>
      ) : null}
      {open ? (
        <ImageDialog
          target={target}
          playlist={playlist}
          onDone={done}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
