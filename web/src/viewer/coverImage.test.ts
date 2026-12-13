// The custom image's choices and requests, against a mocked API.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApi } from "../shared/api";
import type { Schemas } from "../api/client";
import { artChoices, imageButtons, imageDialog } from "./coverImage";
import { uid } from "../api/uid";

type Entry = Schemas["PlaylistEntry"];

const entry = (e: Partial<Entry>): Entry =>
  ({
    id: uid(1),
    playlistId: uid(9),
    position: 0,
    addedAt: "",
    itemCount: 1,
    durationMs: 0,
    ...e,
  }) as Entry;

describe("artChoices", () => {
  it("offers each title once, a backdrop only for movies and TV, nothing for a collection", () => {
    const movie = {
      id: uid(4),
      kind: "movie",
      parsedTitle: "Heat",
      posterUrl: "/api/v2/artwork/w500/heat.jpg",
    } as Schemas["Item"];
    const got = artChoices([
      entry({ itemId: uid(4), kind: "movie", item: movie }),
      entry({ id: uid(2), itemId: uid(4), kind: "movie", item: movie }),
      entry({ id: uid(3), collectionId: uid(8), kind: "collection" }),
      entry({
        id: uid(5),
        itemId: uid(6),
        kind: "album",
        album: { title: "Blue", posterUrl: "/api/v2/artwork/music/b.jpg" } as Schemas["MusicAlbum"],
      }),
      entry({
        id: uid(7),
        itemId: uid(9),
        kind: "video",
        video: { title: "Intro", posterUrl: "/api/v2/artwork/v.jpg" } as Schemas["YouTubeVideo"],
      }),
    ]);
    expect(got).toEqual([
      { itemId: uid(4), kind: "poster", label: "Heat, poster", url: movie.posterUrl },
      { itemId: uid(4), kind: "backdrop", label: "Heat, backdrop", url: undefined },
      { itemId: uid(6), kind: "poster", label: "Blue, poster", url: "/api/v2/artwork/music/b.jpg" },
      { itemId: uid(9), kind: "poster", label: "Intro, poster", url: "/api/v2/artwork/v.jpg" },
    ]);
  });
});

describe("Set image", () => {
  const sent: { method: string; path: string; type: string | null; body: string }[] = [];
  const api = createApi({
    token: "t",
    fetch: async (req) => {
      const path = new URL(req.url, "http://x").pathname.replace("/api/v2", "");
      sent.push({
        method: req.method,
        path,
        type: req.headers.get("Content-Type"),
        body: await req.text(),
      });
      if (req.method === "GET")
        return Response.json({
          items: [
            entry({
              itemId: uid(4),
              kind: "movie",
              item: { id: uid(4), kind: "movie", parsedTitle: "Heat" } as Schemas["Item"],
            }),
          ],
        });
      return req.method === "DELETE"
        ? new Response(null, { status: 204 })
        : Response.json({ id: uid(7) });
    },
  });
  const playlist = { profileId: uid(3), playlistId: uid(7) };
  afterEach(() => {
    sent.length = 0;
    document.body.replaceChildren();
  });

  it("uploads the file as is, as application/octet-stream", async () => {
    const done = vi.fn();
    imageDialog(api, { playlist }, playlist, done);
    const file = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(file, "files", {
      value: [new File(["bytes"], "a.png", { type: "image/png" })],
    });
    file.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(done).toHaveBeenCalled());
    expect(sent.find((s) => s.method === "PUT")).toEqual({
      method: "PUT",
      path: `/profiles/${uid(3)}/playlists/${uid(7)}/image`,
      type: "application/octet-stream",
      body: "bytes",
    });
    expect(document.querySelector(".dialog")).toBeNull();
  });

  it("picks a title's artwork from the station's playlist", async () => {
    const done = vi.fn();
    imageDialog(api, { station: { stationId: uid(5) } }, playlist, done);
    await vi.waitFor(() => expect(document.querySelectorAll(".pick").length).toBe(2));
    expect(sent[0].path).toBe(`/profiles/${uid(3)}/playlists/${uid(7)}/entries`);
    document.querySelector<HTMLButtonElement>('.pick[aria-label="Heat, backdrop"]')!.click();
    await vi.waitFor(() => expect(done).toHaveBeenCalled());
    const put = sent.find((s) => s.method === "PUT")!;
    expect([put.path, JSON.parse(put.body)]).toEqual([
      `/stations/${uid(5)}/image`,
      { itemId: uid(4), kind: "backdrop" },
    ]);
  });

  it("sends a pasted link for the server to fetch", async () => {
    imageDialog(api, { playlist }, playlist, () => {});
    const link = document.querySelector<HTMLInputElement>('input[type="url"]')!;
    link.value = " https://example.com/a.jpg ";
    link.form!.requestSubmit();
    await vi.waitFor(() => expect(sent.some((s) => s.method === "PUT")).toBe(true));
    expect(JSON.parse(sent.find((s) => s.method === "PUT")!.body)).toEqual({
      url: "https://example.com/a.jpg",
    });
  });

  it("offers Remove image only while one is set", async () => {
    expect(
      imageButtons(api, { playlist }, playlist, undefined, () => {}).filter(Boolean),
    ).toHaveLength(1);
    const done = vi.fn();
    const [, remove] = imageButtons(
      api,
      { playlist },
      playlist,
      `/api/v2/profiles/${uid(3)}/playlists/${uid(7)}/image?v=1`,
      done,
    );
    remove!.click();
    await vi.waitFor(() => expect(done).toHaveBeenCalled());
    expect(sent).toEqual([
      {
        method: "DELETE",
        path: `/profiles/${uid(3)}/playlists/${uid(7)}/image`,
        type: null,
        body: "",
      },
    ]);
  });
});
