// Single sign-on providers: the callback URL to register with each, and the providers, added,
// edited, switched on and off, and deleted.
import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { API_BASE, ApiError, ok, type Schemas } from "@rabbit-ears/core";
import { Dialog, ErrorLine, Field, Input, messageOf } from "@rabbit-ears/web-ui";
import {
  Card,
  Confirming,
  copy,
  Dangers,
  FormEnd,
  Grid,
  Header,
  SaveSwitch,
  Setting,
  Sheet,
  Sub,
  Tag,
  type Col,
} from "../components/common";
import { useAdmin } from "../session";

type Provider = Schemas["SsoProvider"];

const KEY = ["sso-providers"];

/** The form both Add and Edit send; PUT replaces, so an unchanged provider goes back whole, without the secret. */
const inputOf = (p: Provider): Schemas["SsoProviderInput"] => ({
  name: p.name,
  issuer: p.issuer,
  clientId: p.clientId,
  requiredGroup: p.requiredGroup,
  linksByEmail: p.linksByEmail,
  enabled: p.enabled,
});

export default function SsoPage() {
  const { api, health } = useAdmin();
  const qc = useQueryClient();
  const { data: list } = useSuspenseQuery({
    queryKey: KEY,
    queryFn: async () =>
      (await ok(api.GET("/admin/sso-providers", { params: { query: { limit: 200 } } }))).items,
  });
  const [err, setErr] = useState<string>();
  const [editing, setEditing] = useState<Provider | "new">();
  const callback = `${health.publicUrl ?? location.origin}${API_BASE}/auth/sso/callback`;
  const setEnabled = async (p: Provider, enabled: boolean) => {
    const saved = await ok(
      api.PUT("/admin/sso-providers/{providerId}", {
        params: { path: { providerId: p.id } },
        body: { ...inputOf(p), enabled },
      }),
    );
    qc.setQueryData<Provider[]>(KEY, (old) => old?.map((x) => (x.id === p.id ? saved : x)));
  };
  const cols: Col<Provider>[] = [
    { name: "Provider", cell: (p) => <b>{p.name}</b>, sort: (p) => p.name },
    { name: "Issuer", cell: (p) => <Sub>{p.issuer}</Sub>, sort: (p) => p.issuer },
    {
      name: "Required group",
      cell: (p) => p.requiredGroup ?? <Sub>None</Sub>,
      sort: (p) => p.requiredGroup ?? "",
    },
    {
      name: "Linking",
      cell: (p) =>
        p.linksByEmail ? <Tag kind="warn">By email</Tag> : <Sub>Linked accounts only</Sub>,
      sort: (p) => Number(p.linksByEmail),
    },
    {
      name: "Enabled",
      cell: (p) => (
        <SaveSwitch
          label={`Enabled: ${p.name}`}
          checked={p.enabled}
          failed={setErr}
          save={(on) => setEnabled(p, on)}
        />
      ),
      sort: (p) => Number(p.enabled),
    },
    {
      name: "",
      cell: (p) => (
        <button type="button" className="ib" onClick={() => setEditing(p)}>
          Edit
        </button>
      ),
    },
  ];
  return (
    <div className="stack">
      <Header
        title="Single sign-on"
        caption={`${list.length} provider${list.length === 1 ? "" : "s"}`}
      >
        <button type="button" className="ib p" onClick={() => setEditing("new")}>
          Add provider
        </button>
      </Header>
      <ErrorLine message={err} />
      <Card title="Callback URL">
        <Sub>Register this redirect URI with each provider.</Sub>
        <div className="row">
          <Input type="text" readOnly value={callback} aria-label="Callback URL" />
          <CopyButton text={callback} />
        </div>
      </Card>
      <Card title="Providers">
        <Grid cols={cols} items={list} empty="No providers yet." rowKey={(p) => p.id} />
      </Card>
      {editing ? (
        <ProviderForm
          provider={editing === "new" ? undefined : editing}
          close={() => setEditing(undefined)}
        />
      ) : null}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button type="button" className="ib" onClick={() => (void copy(text), setCopied(true))}>
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/** Add or edit a provider. The secret is only ever sent: left blank, the saved one stays. */
function ProviderForm({ provider: p, close }: { provider?: Provider; close: () => void }) {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const [name, setName] = useState(p?.name ?? "");
  const [issuer, setIssuer] = useState(p?.issuer ?? "");
  const [clientId, setClientId] = useState(p?.clientId ?? "");
  const [secret, setSecret] = useState("");
  const [group, setGroup] = useState(p?.requiredGroup ?? "");
  const [links, setLinks] = useState(p?.linksByEmail ?? false);
  const [enabled, setEnabled] = useState(p?.enabled ?? true);
  const done = () => (close(), qc.invalidateQueries({ queryKey: KEY }));
  const save = useMutation({
    mutationFn: (body: Schemas["SsoProviderInput"]) =>
      ok(
        p
          ? api.PUT("/admin/sso-providers/{providerId}", {
              params: { path: { providerId: p.id } },
              body,
            })
          : api.POST("/admin/sso-providers", { body }),
      ),
    onSuccess: done,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate({
      name: name.trim(),
      issuer: issuer.trim(),
      clientId: clientId.trim(),
      ...(secret ? { clientSecret: secret } : {}),
      ...(group.trim() ? { requiredGroup: group.trim() } : {}),
      linksByEmail: links,
      enabled,
    });
  };
  const issuerError =
    save.error instanceof ApiError
      ? save.error.fields.find((f) => f.field === "issuer")?.message
      : undefined;
  const Frame = p ? Sheet : Dialog;
  return (
    <Frame title={p ? `Edit ${p.name}` : "Add provider"} onClose={close}>
      <form onSubmit={submit}>
        <Field label="Name" hint="The button reads Sign in with this name.">
          <Input
            type="text"
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </Field>
        <Field label="Issuer URL" hint="Checked with the provider when you save.">
          <Input
            type="url"
            required
            maxLength={2048}
            value={issuer}
            aria-invalid={issuerError ? true : undefined}
            onChange={(e) => setIssuer(e.currentTarget.value)}
          />
        </Field>
        <Field label="Client ID">
          <Input
            type="text"
            required
            maxLength={512}
            value={clientId}
            onChange={(e) => setClientId(e.currentTarget.value)}
          />
        </Field>
        <Field
          label="Client secret"
          hint={
            p?.hasClientSecret
              ? "A secret is saved. Leave blank to keep it."
              : "Blank for a public client."
          }
        >
          <Input
            type="password"
            autoComplete="off"
            maxLength={1024}
            value={secret}
            onChange={(e) => setSecret(e.currentTarget.value)}
          />
        </Field>
        <Field label="Required group" hint="Optional. Only members of this group may sign in.">
          <Input
            type="text"
            maxLength={256}
            value={group}
            onChange={(e) => setGroup(e.currentTarget.value)}
          />
        </Field>
        <label className="row">
          <Input
            type="checkbox"
            checked={links}
            onChange={(e) => setLinks(e.currentTarget.checked)}
          />
          Accounts from this provider are mine to control
        </label>
        <Sub>
          A first sign-in then links to the account with the same email, so turn this on only for a
          provider whose accounts you manage.
        </Sub>
        <label className="row">
          <Input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.currentTarget.checked)}
          />
          Enabled
        </label>
        <ErrorLine message={save.error ? (issuerError ?? messageOf(save.error)) : undefined} />
        <FormEnd close={close} label={p ? "Save" : "Add provider"} />
      </form>
      {p ? (
        <Dangers>
          <Setting label="Delete provider" caption="Its accounts keep their passwords.">
            <Confirming
              label="Delete"
              question={`Delete ${p.name}? Its accounts keep their passwords.`}
              run={async () => {
                await ok(
                  api.DELETE("/admin/sso-providers/{providerId}", {
                    params: { path: { providerId: p.id } },
                  }),
                );
                await done();
              }}
            />
          </Setting>
        </Dangers>
      ) : null}
    </Frame>
  );
}
