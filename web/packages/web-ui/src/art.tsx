// Artwork: an image the data carries, drawn under a tile's other content and over its color,
// with its kind's placeholder icon until the image has loaded, and for good when it has none.
// Images go by the device cookie, and the browser's HTTP cache keeps them.
import { useState, type CSSProperties, type ReactNode } from "react";
import { serverUrl, type Schemas } from "@rabbit-ears/core";
import { color } from "@rabbit-ears/core/data";
import type { PlaceholderKind } from "@rabbit-ears/core/artwork";
import { Icon } from "./icon";

/** Addresses loaded since the page loaded, which the browser holds: a tile showing one again needs no placeholder. */
const shown = new Set<string>();

const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The image and placeholder state of one piece of artwork at path, a server path. */
function useArt(path: string | undefined) {
  // The device cookie goes with every image request, so only the server's own paths load.
  const src = serverUrl(location.origin, path);
  const [loaded, setLoaded] = useState(() => !!src && shown.has(src));
  const [failed, setFailed] = useState(false);
  // Fading out, then gone; reduced motion skips the fade.
  const [ph, setPh] = useState<"in" | "out" | "gone">(() =>
    src && shown.has(src) ? "gone" : "in",
  );
  const img =
    src && !failed ? (
      <img
        className="artimg"
        alt=""
        loading="lazy"
        decoding="async"
        src={src}
        onLoad={() => {
          shown.add(src);
          setLoaded(true);
          if (reducedMotion()) return setPh("gone");
          setPh("out");
          setTimeout(() => setPh("gone"), 400);
        }}
        onError={() => setFailed(true)}
      />
    ) : null;
  return { img, painted: loaded && !failed, ph: failed || !src ? "in" : ph };
}

/**
 * A tile's art: `div.art.<cls>` in its id's color, its image or kind's placeholder, and over
 * them whatever children mark it.
 */
export function Art({
  id,
  src,
  kind,
  cls,
  style,
  exposed,
  children,
}: {
  /** Whose color shows under the image. */
  id: string;
  src?: string;
  kind?: PlaceholderKind;
  /** The art's size class: p, w, thumb, sq36, poster220. */
  cls: string;
  style?: CSSProperties;
  /** Leaves the art in the accessibility tree, as when its children are marks that name something. */
  exposed?: boolean;
  children?: ReactNode;
}) {
  const { img, painted, ph } = useArt(src);
  return (
    <div
      className={`art ${cls}${painted ? " painted" : ""}`}
      aria-hidden={exposed ? undefined : "true"}
      style={{ background: color(id), ...style }}
      data-art={src}
      data-ph={kind}
    >
      {img}
      {kind && ph !== "gone" ? (
        <span className={`artph${ph === "out" ? " out" : ""}`}>
          <Icon name={kind} size={40} />
        </span>
      ) : null}
      {children}
    </div>
  );
}

/**
 * A profile's picture, the one drawn wherever a person appears: its initial on its color (its
 * id's when none is sent, as the server picks it), painted over with its Gravatar when the server
 * has one.
 */
export function Avatar({
  p,
  size,
}: {
  p: Pick<Schemas["Account"], "id" | "name" | "color" | "avatarUrl">;
  size: number;
}) {
  const { img, painted } = useArt(p.avatarUrl);
  return (
    <span
      className={`avatar${painted ? " painted" : ""}`}
      style={{
        width: size,
        height: size,
        background: p.color ?? color(p.id),
        fontSize: size * 0.42,
      }}
      aria-hidden="true"
      data-art={p.avatarUrl}
    >
      {img}
      {p.name.slice(0, 1).toUpperCase()}
    </span>
  );
}
