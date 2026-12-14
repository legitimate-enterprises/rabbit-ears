// API keys: made, listed, rotated and revoked. A key's secret shows once, as it is made or rotated.
import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ok, type Schemas } from "@rabbit-ears/core";
import { Dialog, ErrorLine, Field, Input, messageOf } from "@rabbit-ears/web-ui";
import { useAdmin } from "../session";
import {
  Card,
  Confirming,
  Dangers,
  FormEnd,
  Grid,
  Setting,
  Sheet,
  Sub,
  Tag,
  When,
  type Col,
} from "./common";
import { CopyTextButton } from "./copy-text-button";

type ApiKey = Schemas["ApiKey"];
type Access = Schemas["ApiKeyAccess"];

export const API_KEYS = ["api-keys"];

const ACCESS: [Access, string, string][] = [
  ["read", "Read only", "Can see what you can see. Cannot change or play anything."],
  ["write", "Read and write", "Can do what an adult can do in the apps."],
  ["admin", "Admin", "Can also manage users, libraries, tasks and settings."],
];
const EXPIRES: [string, string][] = [
  ["", "Never"],
  ["30", "In 30 days"],
  ["90", "In 90 days"],
  ["365", "In 1 year"],
];
const medium = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
const expired = (k: ApiKey) => !!k.expiresAt && Date.parse(k.expiresAt) <= Date.now();
const accessName = (a: Access) => ACCESS.find(([v]) => v === a)?.[1] ?? a;
const expiry = (k: ApiKey) =>
  k.expiresAt ? (expired(k) ? `Expired ${medium(k.expiresAt)}` : medium(k.expiresAt)) : "Never";

/** The secret of a key just made or rotated, which the server never shows again. */
function SecretDialog({ secret, close }: { secret: string; close: () => void }) {
  return (
    <Dialog title="Copy your key now" onClose={close}>
      <p className="sub">
        This is the only time it is shown. Send it as{" "}
        <span className="path">Authorization: Bearer …</span>
      </p>
      <p className="path secret">{secret}</p>
      <div className="end">
        <CopyTextButton text={secret} />
        <button type="button" className="ib p" onClick={close}>
          Done
        </button>
      </div>
    </Dialog>
  );
}

function NewKeyDialog({ close, made }: { close: () => void; made: (secret: string) => void }) {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [access, setAccess] = useState<Access>("read");
  const [expires, setExpires] = useState("");
  const create = useMutation({
    mutationFn: () => {
      const days = Number(expires);
      return ok(
        api.POST("/api-keys", {
          body: {
            name: name.trim(),
            access,
            expiresAt: days ? new Date(Date.now() + days * 86_400_000).toISOString() : undefined,
          },
        }),
      );
    },
    onSuccess: async (key) => {
      close();
      made(key.secret);
      await qc.invalidateQueries({ queryKey: API_KEYS });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <Dialog title="New API Key" onClose={close}>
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
        <div className="field" role="radiogroup" aria-labelledby="k-access">
          <span className="lb" id="k-access">
            Access
          </span>
          {ACCESS.map(([value, label, what]) => (
            <label key={value} className="check">
              <input
                type="radio"
                name="access"
                value={value}
                checked={access === value}
                onChange={() => setAccess(value)}
              />
              <span>
                {label}
                <br />
                <Sub>{what}</Sub>
              </span>
            </label>
          ))}
        </div>
        <Field label="Expires">
          <select
            className="in"
            value={expires}
            onChange={(e) => setExpires(e.currentTarget.value)}
          >
            {EXPIRES.map(([v, t]) => (
              <option key={v} value={v}>
                {t}
              </option>
            ))}
          </select>
        </Field>
        <p className="sub">
          No key can change passwords or PINs, approve a TV sign-in, delete accounts, or make other
          keys.
        </p>
        <ErrorLine message={create.error ? messageOf(create.error) : undefined} />
        <FormEnd close={close} label="Create Key" />
      </form>
    </Dialog>
  );
}

function KeySheet({
  k,
  close,
  made,
}: {
  k: ApiKey;
  close: () => void;
  made: (secret: string) => void;
}) {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const gone = expired(k);
  const path = { params: { path: { apiKeyId: k.id } } };
  const reload = () => qc.invalidateQueries({ queryKey: API_KEYS });
  return (
    <Sheet title={`Edit ${k.name}`} onClose={close}>
      <Setting label="Access">
        <Tag kind={k.access === "admin" ? "warn" : ""}>{accessName(k.access)}</Tag>
      </Setting>
      <Setting label="Created by">
        <Sub>{k.accountName}</Sub>
      </Setting>
      <Setting label="Expires">
        <Sub>{expiry(k)}</Sub>
      </Setting>
      <Setting label="Last used">
        <When iso={k.lastUsedAt} />
      </Setting>
      <div className="end">
        <button type="button" className="ib p" onClick={close}>
          Close
        </button>
      </div>
      <Dangers>
        {gone ? null : (
          <Setting
            label="Rotate this key"
            caption="It gets a new secret and the current one stops working at once. Its name, access and expiry stay the same."
          >
            <Confirming
              label="Rotate"
              danger={false}
              question={`${k.name} gets a new key and the current one stops working at once. Its name, access and expiry stay the same.`}
              run={async () => {
                const key = await ok(api.POST("/api-keys/{apiKeyId}/rotate", path));
                close();
                made(key.secret);
                await reload();
              }}
            />
          </Setting>
        )}
        <Setting
          label={gone ? "Delete this key" : "Revoke this key"}
          caption={gone ? "Remove the expired key." : "Anything using it stops working at once."}
        >
          <Confirming
            label={gone ? "Delete" : "Revoke"}
            question={
              gone
                ? `Delete ${k.name}?`
                : `Revoke ${k.name}? Anything using it stops working at once.`
            }
            run={async () => {
              await ok(api.DELETE("/api-keys/{apiKeyId}", path));
              close();
              await reload();
            }}
          />
        </Setting>
      </Dangers>
    </Sheet>
  );
}

export function ApiKeysCard({ keys }: { keys: ApiKey[] }) {
  const [making, setMaking] = useState(false);
  const [editing, setEditing] = useState<ApiKey>();
  const [secret, setSecret] = useState<string>();
  const cols: Col<ApiKey>[] = [
    { name: "Name", cell: (k) => <b>{k.name}</b> },
    {
      name: "Access",
      cell: (k) => <Tag kind={k.access === "admin" ? "warn" : ""}>{accessName(k.access)}</Tag>,
      sort: (k) => ACCESS.findIndex(([v]) => v === k.access),
    },
    { name: "Created by", cell: (k) => k.accountName },
    {
      name: "Expires",
      cell: expiry,
      sort: (k) => (k.expiresAt ? Date.parse(k.expiresAt) : Number.MAX_SAFE_INTEGER),
    },
    {
      name: "Last used",
      cell: (k) => <When iso={k.lastUsedAt} />,
      sort: (k) => (k.lastUsedAt ? Date.parse(k.lastUsedAt) : 0),
    },
    {
      name: "",
      cell: (k) => (
        <span>
          <button type="button" className="ib" onClick={() => setEditing(k)}>
            Edit
          </button>
        </span>
      ),
    },
  ];
  return (
    <>
      <Card
        title="API keys"
        action={
          <button type="button" className="ib" onClick={() => setMaking(true)}>
            New API Key
          </button>
        }
      >
        <Sub>A key lets a script or another app use this server as you, without your password.</Sub>
        <div>
          <Grid
            cols={cols}
            items={keys}
            empty="No API keys yet."
            rowKey={(k) => k.id}
            rowClass={(k) => (expired(k) ? "expired" : undefined)}
          />
        </div>
      </Card>
      {making ? <NewKeyDialog close={() => setMaking(false)} made={setSecret} /> : null}
      {editing ? (
        <KeySheet k={editing} close={() => setEditing(undefined)} made={setSecret} />
      ) : null}
      {secret ? <SecretDialog secret={secret} close={() => setSecret(undefined)} /> : null}
    </>
  );
}
