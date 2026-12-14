// The custom image the owner of a playlist or a station sets: a file from the device, one of
// its titles' artwork, or a link the server fetches once. The server checks and keeps it.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ok, paged, type Api, type Schemas } from "@rabbit-ears/core";
import { artChoices, type Target } from "@rabbit-ears/core/cover-image";
import { Dialog, ErrorLine, Field, Input, MenuItem, messageOf, Art } from "@rabbit-ears/web-ui";
import { useSession } from "../session";

type Image = Schemas["CustomImageInput"];
type Owner = { profileId: string; playlistId: string };

function put(api: Api, t: Target, body: Image | Blob) {
  const opts = {
    body: body as Image,
    ...(body instanceof Blob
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

const removeImage = (api: Api, t: Target) =>
  "station" in t
    ? ok(api.DELETE("/stations/{stationId}/image", { params: { path: t.station } }))
    : ok(
        api.DELETE("/profiles/{profileId}/playlists/{playlistId}/image", {
          params: { path: t.playlist },
        }),
      );

/**
 * The Set image dialog. The titles whose artwork it offers are those of `playlist` (a station's
 * own playlist); onDone runs once the server keeps an image, and its errors stay in the dialog.
 */
export function ImageDialog({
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
    queryKey: ["image-choices", playlist.playlistId],
    queryFn: () =>
      paged((offset) =>
        ok(
          api.GET("/profiles/{profileId}/playlists/{playlistId}/entries", {
            params: { path: playlist, query: { limit: 200, offset } },
          }),
        ),
      ),
    staleTime: 0,
    gcTime: 0,
  });
  const choices = entries.data && artChoices(entries.data);
  const set = (body: Image | Blob) =>
    put(api, target, body).then(
      () => {
        onClose();
        onDone();
      },
      (x: unknown) => setError(messageOf(x)),
    );
  return (
    <Dialog title="Set image" className="imagepick" onClose={onClose}>
      <Field label="Upload a file">
        <Input
          type="file"
          accept="image/jpeg,image/png,image/gif,image/webp"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void set(file);
          }}
        />
      </Field>
      <h2 className="sec">Pick a title&apos;s artwork</h2>
      {choices && !choices.length ? (
        <p className="sub">Nothing in it has artwork to pick.</p>
      ) : (
        <div className="picks" role="list" aria-label="Artwork">
          {(choices ?? []).map((c) => (
            <button
              className="pick"
              type="button"
              role="listitem"
              key={`${c.itemId}-${c.kind}`}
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
        onSubmit={(ev) => {
          ev.preventDefault();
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
      <ErrorLine message={error || (entries.error ? messageOf(entries.error) : undefined)} />
      <div className="end">
        <button className="btn s" type="button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}

/**
 * The owner's Set image and, with one set, Remove image rows of a More menu. onDone runs after
 * an image is kept or removed.
 */
export function ImageMenuItems({
  target,
  playlist,
  imageUrl,
  onDone,
}: {
  target: Target;
  playlist: Owner;
  imageUrl?: string;
  onDone: () => void;
}) {
  const { api } = useSession();
  const [open, setOpen] = useState(false);
  return (
    <>
      <MenuItem onSelect={() => setOpen(true)}>Set image</MenuItem>
      {imageUrl ? (
        <MenuItem onSelect={() => removeImage(api, target).then(onDone)}>Remove image</MenuItem>
      ) : null}
      {open ? (
        <ImageDialog
          target={target}
          playlist={playlist}
          onDone={onDone}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
