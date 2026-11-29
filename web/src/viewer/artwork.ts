// Shows artwork in tiles marked data-art="<an image URL the data carries>" as an <img> under the
// tile's other content, loaded as it nears the viewport; a tile without artwork keeps its color.
// The image goes by the device cookie and the browser's HTTP cache keeps it. A tile marked
// data-ph="<kind>" shows that kind's placeholder until its image has loaded, and for good when it
// has none. A tile whose image has loaded is marked painted.
import "./artwork.css";

export type PlaceholderKind =
  | "movie"
  | "show"
  | "album"
  | "artist"
  | "song"
  | "channel"
  | "video"
  | "playlist"
  | "station"
  | "collection"
  | "person";

const OF_ITEM: Record<string, PlaceholderKind> = {
  movie: "movie",
  show: "show",
  season: "show",
  episode: "show",
  album: "album",
  artist: "artist",
  song: "song",
  channel: "channel",
  video: "video",
};

/** The placeholder an item of this kind shows: a season and an episode show their show's. */
export const placeholderKind = (itemKind: string): PlaceholderKind => OF_ITEM[itemKind] ?? "movie";

const FADE_MS = 200;
const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

let live: MutationObserver | undefined;

/** Starts showing art in root; a later call (a new sign in or profile) replaces it. */
export function watchArt(
  root: HTMLElement,
  _api: unknown,
  placeholder?: (kind: PlaceholderKind) => Element,
) {
  live?.disconnect();
  // Addresses loaded since, which the browser holds, so a tile showing one again needs no placeholder.
  const shown = new Set<string>();
  // The placeholder gives way to the image underneath it by fading out.
  const reveal = (el: HTMLElement) => {
    el.classList.add("painted");
    const ph = el.querySelector(":scope > .artph");
    if (!ph) return;
    if (reducedMotion()) return ph.remove();
    ph.classList.add("out");
    ph.addEventListener("transitionend", () => ph.remove(), { once: true });
    setTimeout(() => ph.remove(), FADE_MS * 2);
  };
  const show = (el: HTMLElement) => {
    const src = el.dataset.art;
    const known = src !== undefined && shown.has(src);
    const kind = el.dataset.ph as PlaceholderKind | undefined;
    if (kind && placeholder && !known && !el.querySelector(":scope > .artph")) {
      const ph = placeholder(kind);
      ph.classList.add("artph");
      el.prepend(ph);
    }
    if (!src || el.querySelector(":scope > .artimg")) return;
    const img = Object.assign(document.createElement("img"), {
      className: "artimg",
      alt: "",
      loading: "lazy",
      decoding: "async",
    });
    img.addEventListener("load", () => (shown.add(src), reveal(el)), { once: true });
    img.addEventListener("error", () => img.remove(), { once: true });
    img.src = src;
    if (known) el.classList.add("painted");
    el.prepend(img);
  };
  const scan = (n: Node) => {
    if (!(n instanceof HTMLElement)) return;
    if (n.dataset.art || n.dataset.ph) show(n);
    n.querySelectorAll<HTMLElement>("[data-art], [data-ph]").forEach(show);
  };
  live = new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach(scan)));
  live.observe(root, { childList: true, subtree: true });
  scan(root);
}

/** The data-art value of an image URL the data carries; none for no image. */
export const artOf = (url: string | undefined) => url || undefined;

/** The data-art value for item i: wide tiles show a movie's or show's backdrop, an episode's still. */
export const artKey = (
  i: { kind: string; posterUrl?: string; backdropUrl?: string },
  wide = false,
): string | undefined => artOf(wide && i.kind !== "episode" ? i.backdropUrl : i.posterUrl);
