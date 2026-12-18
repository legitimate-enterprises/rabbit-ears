// Webhooks: made, listed, tested, rotated and removed. A secret shows once, as it is made or
// rotated. A webhook an extension owns is listed but only that extension changes it.
import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ok, type Schemas } from "@rabbit-ears/core";
import { Dialog, ErrorLine, Field, Input, messageOf } from "@rabbit-ears/web-ui";
import { useAdmin } from "../session";
import { SecretDialog } from "./api-keys-card";
import {
  Card,
  Confirming,
  Dangers,
  FormEnd,
  Grid,
  ManagedTag,
  Sheet,
  Sub,
  Tag,
  When,
  type Col,
} from "./common";

type Webhook = Schemas["Webhook"];
type WebhookInput = Schemas["WebhookInput"];
type Kind = Schemas["EventKind"];
type Extension = Schemas["Extension"];

export const WEBHOOKS = ["webhooks"];

// A kind added to EventKind fails to compile until it is listed here.
const KIND_SET: Record<Kind, true> = {
  watch_state: true,
  playback: true,
  station: true,
  watch_together: true,
  playlist: true,
  library: true,
  household: true,
  progress: true,
  request: true,
};
const KINDS = Object.keys(KIND_SET) as Kind[];

// A failure that was no attempt, such as a dropped event, shows before the first attempt too.
const status = (w: Webhook) =>
  w.lastError
    ? `Failed: ${w.lastError}`
    : !w.lastAttemptAt
      ? "Not sent yet"
      : `Delivered (${w.lastStatus})`;

/** The form's fields, for making a webhook and for changing one. */
function WebhookForm({
  start,
  label,
  close,
  save,
}: {
  start?: Webhook;
  label: string;
  close: () => void;
  save: (input: WebhookInput) => Promise<unknown>;
}) {
  const [name, setName] = useState(start?.name ?? "");
  const [url, setUrl] = useState(start?.url ?? "");
  const [enabled, setEnabled] = useState(start?.enabled ?? true);
  const [kinds, setKinds] = useState<Kind[]>(start?.kinds ?? KINDS);
  const send = useMutation({
    mutationFn: () => save({ name: name.trim(), url: url.trim(), enabled, kinds }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send.mutate();
  };
  const flip = (k: Kind) =>
    setKinds((now) => KINDS.filter((x) => (x === k ? !now.includes(x) : now.includes(x))));
  return (
    <form className="stack" onSubmit={submit}>
      <Field label="Name">
        <Input
          type="text"
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
      </Field>
      <Field label="URL">
        <Input type="url" required value={url} onChange={(e) => setUrl(e.currentTarget.value)} />
      </Field>
      <label className="check">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.currentTarget.checked)}
        />
        <span>Enabled</span>
      </label>
      <div className="field" role="group" aria-labelledby="w-kinds">
        <span className="lb" id="w-kinds">
          Events
        </span>
        {KINDS.map((k) => (
          <label key={k} className="check">
            <input type="checkbox" checked={kinds.includes(k)} onChange={() => flip(k)} />
            <span>{k}</span>
          </label>
        ))}
      </div>
      <ErrorLine message={send.error ? messageOf(send.error) : undefined} />
      <FormEnd close={close} label={label} />
    </form>
  );
}

function NewWebhookDialog({ close, made }: { close: () => void; made: (secret: string) => void }) {
  const { api } = useAdmin();
  const qc = useQueryClient();
  return (
    <Dialog title="New Webhook" onClose={close}>
      <WebhookForm
        label="Create Webhook"
        close={close}
        save={async (body) => {
          const created = await ok(api.POST("/webhooks", { body }));
          close();
          made(created.secret);
          await qc.invalidateQueries({ queryKey: WEBHOOKS });
        }}
      />
    </Dialog>
  );
}

function WebhookSheet({
  w,
  close,
  made,
}: {
  w: Webhook;
  close: () => void;
  made: (secret: string) => void;
}) {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const path = { params: { path: { webhookId: w.id } } };
  const reload = () => qc.invalidateQueries({ queryKey: WEBHOOKS });
  if (w.managedBy) return null;
  return (
    <Sheet title={`Edit ${w.name}`} onClose={close}>
      <WebhookForm
        start={w}
        label="Save"
        close={close}
        save={async (body) => {
          await ok(api.PUT("/webhooks/{webhookId}", { ...path, body }));
          close();
          await reload();
        }}
      />
      <Dangers>
        <Confirming
          label="Rotate"
          danger={false}
          question={`${w.name} gets a new secret and the current one stops signing at once.`}
          run={async () => {
            const r = await ok(api.POST("/webhooks/{webhookId}/rotate", path));
            close();
            made(r.secret);
            await reload();
          }}
        />
        <Confirming
          label="Delete"
          question={`Delete ${w.name}? Nothing more is sent to it.`}
          run={async () => {
            await ok(api.DELETE("/webhooks/{webhookId}", path));
            close();
            await reload();
          }}
        />
      </Dangers>
    </Sheet>
  );
}

/** Sends one test delivery and says how it went. */
function TestButton({ w }: { w: Webhook }) {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const [result, setResult] = useState<string>();
  const test = useMutation({
    mutationFn: () =>
      ok(api.POST("/webhooks/{webhookId}/test", { params: { path: { webhookId: w.id } } })),
    onSuccess: async (r) => {
      setResult(r.error ? `Failed: ${r.error}` : `Delivered (${r.status})`);
      await qc.invalidateQueries({ queryKey: WEBHOOKS });
    },
    onError: (x) => setResult(`Failed: ${messageOf(x)}`),
  });
  return (
    <>
      <button type="button" className="ib" disabled={test.isPending} onClick={() => test.mutate()}>
        Test
      </button>
      {result ? <Sub>{result}</Sub> : null}
    </>
  );
}

export function WebhooksCard({
  webhooks,
  extensions,
}: {
  webhooks: Webhook[];
  extensions: Extension[];
}) {
  const [making, setMaking] = useState(false);
  const [editing, setEditing] = useState<Webhook>();
  const [secret, setSecret] = useState<string>();
  const cols: Col<Webhook>[] = [
    {
      name: "Name",
      cell: (w) => (
        <>
          <b>{w.name}</b>
          {w.managedBy ? <ManagedTag by={w.managedBy} extensions={extensions} /> : null}
        </>
      ),
      sort: (w) => w.name,
    },
    { name: "URL", cell: (w) => <span className="path">{w.url}</span>, sort: (w) => w.url },
    {
      name: "Enabled",
      cell: (w) => <Tag kind={w.enabled ? "" : "warn"}>{w.enabled ? "On" : "Off"}</Tag>,
      sort: (w) => (w.enabled ? 1 : 0),
    },
    {
      name: "Last status",
      cell: (w) => <span className={w.lastError ? "warn" : undefined}>{status(w)}</span>,
      sort: status,
    },
    {
      name: "Last attempt",
      cell: (w) => <When iso={w.lastAttemptAt} />,
      sort: (w) => (w.lastAttemptAt ? Date.parse(w.lastAttemptAt) : 0),
    },
    {
      name: "",
      cell: (w) => (
        <span>
          <TestButton w={w} />
          {w.managedBy ? null : (
            <button type="button" className="ib" onClick={() => setEditing(w)}>
              Edit
            </button>
          )}
        </span>
      ),
    },
  ];
  return (
    <>
      <Card
        title="Webhooks"
        action={
          <button type="button" className="ib" onClick={() => setMaking(true)}>
            New Webhook
          </button>
        }
      >
        <Sub>
          A webhook is sent each event of the kinds you pick, signed with its secret, as it happens.
        </Sub>
        <div>
          <Grid cols={cols} items={webhooks} empty="No webhooks yet." rowKey={(w) => w.id} />
        </div>
      </Card>
      {making ? <NewWebhookDialog close={() => setMaking(false)} made={setSecret} /> : null}
      {editing ? (
        <WebhookSheet w={editing} close={() => setEditing(undefined)} made={setSecret} />
      ) : null}
      {secret ? (
        <SecretDialog
          secret={secret}
          close={() => setSecret(undefined)}
          title="Copy your signing secret now"
          use="Use it to verify the X-Rabbit-Ears-Signature header."
        />
      ) : null}
    </>
  );
}
