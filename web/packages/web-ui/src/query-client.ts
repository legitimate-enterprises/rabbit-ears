import { QueryClient } from "@tanstack/react-query";

/** A fresh cache: data stays until a poll, a live event, a mutation or a page's own refetch reads it again. */
export const newQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { staleTime: Infinity, retry: false, refetchOnWindowFocus: false },
    },
  });
