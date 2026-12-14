import { describe, expect, it } from "vitest";
import { newQueryClient } from "./query-client";

describe("newQueryClient", () => {
  it("keeps data until told, never retries, and does not refetch on focus", () => {
    const q = newQueryClient().getDefaultOptions().queries;
    expect(q).toEqual({ staleTime: Infinity, retry: false, refetchOnWindowFocus: false });
  });

  it("gives each caller a cache of its own", () => {
    expect(newQueryClient()).not.toBe(newQueryClient());
  });
});
