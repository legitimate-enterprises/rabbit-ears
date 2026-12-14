import { describe, expect, it } from "vitest";
import { layout } from "./more-menu";

const adult = { adult: true, started: false };

describe("a More menu's layout", () => {
  it("puts a started movie's Start over and Dismiss either side of its Edition", () => {
    expect(layout("movie", { ...adult, started: true })).toEqual([
      ["startOver", "edition", "dismiss", "together"],
      ["addPlaylist", "addStation"],
      ["for"],
    ]);
  });

  it("leaves out Start over and Dismiss for a title not started", () => {
    expect(layout("movie", adult)[0]).toEqual(["edition", "together"]);
    expect(layout("video", adult)[0]).toEqual(["together"]);
  });

  it("opens a collection's menu with its progress rows only while it has progress", () => {
    expect(layout("collection", { ...adult, started: true })[0]).toEqual([
      "startOver",
      "skip",
      "clear",
    ]);
    expect(layout("collection", adult)).toEqual([["together"], ["addPlaylist", "addStation"]]);
  });

  it("goes to the pages above a title", () => {
    expect(layout("episode", adult)[1]).toEqual([
      "goShow",
      "goSeason",
      "addPlaylist",
      "addStation",
    ]);
    expect(layout("season", adult)[1]).toEqual(["goShow", "addPlaylist", "addStation"]);
    expect(layout("video", adult)[1]).toEqual(["goChannel", "addPlaylist", "addStation"]);
  });

  it("offers For to an adult only, and only for a kind that has an audience", () => {
    expect(layout("show", { adult: false, started: false }).flat()).not.toContain("for");
    expect(layout("show", adult).flat()).toContain("for");
    expect(layout("collection", adult).flat()).not.toContain("for");
  });
});
