import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { newQueryClient } from "@rabbit-ears/web-ui";
import { BrowserRouter } from "react-router";
import { Boot } from "./boot";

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
