import { afterEach, expect, it, vi } from "vitest";
import { placeholderKind, watchArt } from "./artwork";

afterEach(() => vi.unstubAllGlobals());

const place = (kind: string) => {
  const el = document.createElement("i");
  el.textContent = kind;
  return el;
};
const tile = (root: HTMLElement, art: string | undefined, ph: string) => {
  const el = document.createElement("div");
  if (art) el.dataset.art = art;
  el.dataset.ph = ph;
  return root.appendChild(el);
};
const mount = () => {
  const root = document.body.appendChild(document.createElement("div"));
  watchArt(root, undefined, place);
  return root;
};
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = (el: HTMLElement, event: "load" | "error") =>
  el.querySelector("img")!.dispatchEvent(new Event(event));

it("names a placeholder for every kind an item or a tile can be", () => {
  expect(
    ["movie", "show", "season", "episode", "album", "artist", "song", "channel", "video"].map(
      placeholderKind,
    ),
  ).toEqual(["movie", "show", "show", "show", "album", "artist", "song", "channel", "video"]);
  expect(placeholderKind("anything else")).toBe("movie");
});

it("shows a tile's placeholder at once and fades it out over the image once loaded", async () => {
  const root = mount();
  const el = tile(root, "/api/v2/artwork/w500/p.jpg", "movie");
  await tick();
  const ph = el.querySelector(".artph");
  expect(ph?.textContent).toBe("movie");
  expect(ph?.classList.contains("out")).toBe(false);
  settle(el, "load");
  expect(ph?.classList.contains("out")).toBe(true);
  expect(el.classList.contains("painted")).toBe(true);
  await vi.waitFor(() => expect(el.querySelector(".artph")).toBeNull());
});

it("shows an image already shown with no placeholder", async () => {
  const root = mount();
  const first = tile(root, "/api/v2/artwork/w500/m.jpg", "movie");
  await tick();
  settle(first, "load");
  const again = tile(root, "/api/v2/artwork/w500/m.jpg", "movie");
  await tick();
  expect(again.querySelector(".artph")).toBeNull();
  expect(again.querySelector("img")).not.toBeNull();
});

it("keeps the placeholder of a tile whose image fails and of a tile with no image at all", async () => {
  const root = mount();
  const failed = tile(root, "/api/v2/artwork/w500/gone.jpg", "show");
  const bare = tile(root, undefined, "playlist");
  await tick();
  settle(failed, "error");
  await new Promise((r) => setTimeout(r, 50));
  expect(failed.querySelector(".artph")?.textContent).toBe("show");
  expect(failed.classList.contains("painted")).toBe(false);
  expect(bare.querySelector(".artph")?.textContent).toBe("playlist");
});

it("skips the fade when the viewer prefers reduced motion", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const root = mount();
  const el = tile(root, "/api/v2/artwork/w500/r.jpg", "movie");
  await tick();
  settle(el, "load");
  expect(el.querySelector(".artph")).toBeNull();
});
