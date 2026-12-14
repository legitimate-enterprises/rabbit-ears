import { describe, expect, it } from "vitest";
import * as copy from "./copy";

describe("copy", () => {
  it("words the feature and its actions as every client does", () => {
    expect({ ...copy }).toEqual({
      WATCH_TOGETHER: "Watch Together",
      PLAY_TOGETHER: "Play together",
      MARK_WATCHED: "Mark as watched",
      MARK_UNWATCHED: "Mark as unwatched",
      TRY_AGAIN: "Try again",
      NEXT_UP: "Next up",
      CONTINUE_WATCHING: "Continue watching",
      SEARCH_DEBOUNCE_MS: 300,
    });
  });
});
