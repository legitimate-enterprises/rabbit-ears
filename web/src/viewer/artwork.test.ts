import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { artKey, artOf, watchArt } from "./artwork";
import { uid } from "../api/uid";

const mount = () => {
  const root = document.body.appendChild(document.createElement("div"));
  watchArt(root, undefined);
  return root;
};
const tile = (root: HTMLElement, art: string | undefined, html = "") => {
  const el = document.createElement("div");
  el.style.background = "rgb(1, 2, 3)";
  el.innerHTML = html;
  if (art) el.dataset.art = art;
  return root.appendChild(el);
};
const tick = () => new Promise((r) => setTimeout(r, 0));

it("shows a tile's artwork as a native lazy image at the address its data carries", async () => {
  const root = mount();
  const el = tile(root, artOf("/api/v2/artwork/w500/p.jpg"), "<span>Title</span>");
  await tick();
  const img = el.querySelector("img")!;
  expect(img.getAttribute("src")).toBe("/api/v2/artwork/w500/p.jpg");
  expect([img.loading, img.decoding, img.alt]).toEqual(["lazy", "async", ""]);
  expect(el.style.background).toBe("rgb(1, 2, 3)");
  expect(el.textContent).toBe("Title");
});

it("shows tiles added inside others, each once, and none for a tile with no image", async () => {
  const root = mount();
  const outer = tile(root, undefined, `<i data-art="/api/v2/artwork/w500/a.jpg"></i>`);
  await tick();
  root.append(outer);
  await tick();
  expect(outer.querySelectorAll("img")).toHaveLength(1);
  expect(tile(root, undefined).querySelector("img")).toBeNull();
});

it("drops an image that fails, leaving the tile's color", async () => {
  const root = mount();
  const el = tile(root, artOf(`/api/v2/stations/${uid(5)}/image?v=2`));
  await tick();
  el.querySelector("img")!.dispatchEvent(new Event("error"));
  expect(el.querySelector("img")).toBeNull();
  expect(el.style.background).toBe("rgb(1, 2, 3)");
});

it("keys an item's tile by the URL it carries: a wide one by its backdrop, an episode's by its still", () => {
  const poster = "/api/v2/artwork/w500/p.jpg";
  const backdrop = "/api/v2/artwork/w1280/b.jpg";
  const movie = { id: uid(1), kind: "movie", posterUrl: poster, backdropUrl: backdrop };
  expect(artKey(movie)).toBe(poster);
  expect(artKey(movie, true)).toBe(backdrop);
  expect(artKey({ ...movie, kind: "episode" }, true)).toBe(poster);
  expect(artKey({ kind: "movie" })).toBeUndefined();
  expect(artOf(undefined)).toBeUndefined();
});

it("fades a Gravatar in over the initial, in the stylesheet the viewer and admin share", () => {
  const css = readFileSync(resolve(import.meta.dirname, "artwork.css"), "utf8");
  expect(css).toMatch(/\.avatar\.painted\s*\{\s*color: transparent;/);
  expect(css).toMatch(/\.avatar > \.artimg\s*\{[^}]*opacity: 0;/);
  expect(css).toMatch(/\.avatar\.painted > \.artimg\s*\{\s*opacity: 1;/);
});
