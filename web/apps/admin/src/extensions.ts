// The extensions the sidebar and the Extensions page both read, under one cache key.
import { ok, type Api } from "@rabbit-ears/core";

export const EXTENSIONS_KEY = ["extensions"];

export const extensionsQuery = (api: Api) => ({
  queryKey: EXTENSIONS_KEY,
  queryFn: async () =>
    (await ok(api.GET("/extensions", { params: { query: { limit: 200 } } }))).items,
});
