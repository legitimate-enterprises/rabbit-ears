// Settings: every change saves as it is made. Ends with the server's own facts, none editable.
import { useSuspenseQueries } from "@tanstack/react-query";
import { ok, paged } from "@rabbit-ears/core";
import { API_KEYS, ApiKeysCard } from "../components/api-keys-card";
import { Header } from "../components/common";
import { EmailCard } from "../components/email-card";
import {
  AboutCard,
  AdminCard,
  DangerCard,
  MetadataCard,
  ProfilesCard,
  RequestsCard,
  ServerCard,
  TranscodingCard,
} from "../components/settings-cards";
import { SETTINGS } from "../components/settings-support";
import { WEBHOOKS, WebhooksCard } from "../components/webhooks-card";
import { useAdmin } from "../session";

export default function SettingsPage() {
  const { api } = useAdmin();
  // Read again on each visit; the cards then keep what they save in the cache.
  const [
    { data: s },
    { data: attribution },
    { data: keys },
    { data: webhooks },
    { data: extensions },
  ] = useSuspenseQueries({
    queries: [
      { queryKey: SETTINGS, queryFn: () => ok(api.GET("/settings")), staleTime: 0 },
      { queryKey: ["attribution"], queryFn: () => ok(api.GET("/attribution")), staleTime: 0 },
      {
        queryKey: API_KEYS,
        queryFn: () =>
          paged((offset) =>
            ok(api.GET("/api-keys", { params: { query: { limit: 200, offset } } })),
          ),
        staleTime: 0,
      },
      {
        queryKey: WEBHOOKS,
        queryFn: () =>
          paged((offset) =>
            ok(api.GET("/webhooks", { params: { query: { limit: 200, offset } } })),
          ),
        staleTime: 0,
      },
      {
        queryKey: ["extensions"],
        queryFn: () =>
          paged((offset) =>
            ok(api.GET("/extensions", { params: { query: { limit: 200, offset } } })),
          ),
        staleTime: 0,
      },
    ],
  });
  return (
    <div className="stack">
      <Header title="Settings" caption="Changes save as you make them" />
      <ServerCard s={s} />
      <ProfilesCard s={s} />
      <TranscodingCard s={s} />
      <EmailCard s={s} />
      <MetadataCard s={s} attribution={attribution} />
      <RequestsCard s={s} />
      <AdminCard />
      <ApiKeysCard keys={keys} extensions={extensions} />
      <WebhooksCard webhooks={webhooks} extensions={extensions} />
      <DangerCard />
      <AboutCard s={s} />
    </div>
  );
}
