import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router";
import { Boot } from "./boot";

/** A fresh cache: data stays until a live event or a mutation invalidates it. */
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
      <BrowserRouter>
        <Boot fetch={fetch} />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
