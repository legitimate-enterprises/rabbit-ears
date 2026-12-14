import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router";
import { Boot } from "./boot";

/** A fresh cache: data stays until a poll, a mutation or a page's own refetch reads it again. */
export const newQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { staleTime: Infinity, retry: false, refetchOnWindowFocus: false },
    },
  });

export function App({
  client = newQueryClient(),
  fetch,
}: {
  client?: QueryClient;
  /** Stands in for the network in tests. */
  fetch?: (req: Request) => Promise<Response>;
}) {
  return (
    <QueryClientProvider client={client}>
      <BrowserRouter basename="/admin">
        <Boot fetch={fetch} />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
