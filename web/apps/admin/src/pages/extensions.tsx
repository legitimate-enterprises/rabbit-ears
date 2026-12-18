// Extensions: registered by previewing the manifest an extension serves and approving what it
// asks for, kept current the same way, and removed.
import { useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { ApiError, ok, type Schemas } from "@rabbit-ears/core";
import { Dialog, ErrorLine, Field, Input, messageOf } from "@rabbit-ears/web-ui";
import {
  Card,
  Confirming,
  Dangers,
  Grid,
  Header,
  Setting,
  Sheet,
  Sub,
  Table,
  Tag,
  type Col,
} from "../components/common";
import { EXTENSIONS_KEY, extensionsQuery } from "../extensions";
import { useAdmin } from "../session";

type Extension = Schemas["Extension"];
type Preview = Schemas["ExtensionPreview"];

const Tags = ({ of }: { of: string[] }) =>
  of.length ? (
    <span className="row">
      {of.map((k) => (
        <Tag key={k}>{k}</Tag>
      ))}
    </span>
  ) : (
    <Sub>None</Sub>
  );

const Unknown = ({ preview: p }: { preview: Preview }) => (
  <ErrorLine
    message={
      p.unknownOperations.length
        ? `The server cannot grant: ${p.unknownOperations.join(", ")}`
        : undefined
    }
  />
);

/** What approving a preview grants: the manifest's name, operations, event kinds and sidebar entries. */
function PreviewDetails({ preview: p }: { preview: Preview }) {
  const m = p.manifest;
  return (
    <>
      <div className="row">
        <b>{m.name}</b>
        <Sub>{m.version}</Sub>
      </div>
      {m.description ? <p className="sub">{m.description}</p> : null}
      <Table
        cols={["Method", "Path", "Summary"]}
        rows={p.operations.map((o) => [o.method, o.path, o.summary])}
        empty="Calls no operations."
      />
      <Setting label="Event kinds">
        <Tags of={m.events} />
      </Setting>
      {m.admin ? (
        <Setting label="Sidebar">
          <span className="stack">
            {m.admin.nav.map((n) => (
              <span key={n.path}>
                {n.title} <Sub>{`/admin/x/${m.id}/${n.path}`}</Sub>
              </span>
            ))}
          </span>
        </Setting>
      ) : null}
      <Unknown preview={p} />
    </>
  );
}

const Actions = ({
  close,
  approve,
  label,
  disabled,
}: {
  close: () => void;
  approve?: boolean;
  label: string;
  disabled?: boolean;
}) => (
  <div className="end">
    <button type="button" className="ib" onClick={close}>
      Cancel
    </button>
    <button type="submit" className="ib p" disabled={disabled}>
      {approve ? "Approve" : label}
    </button>
  </div>
);

export default function ExtensionsPage() {
  const { api } = useAdmin();
  const { data: list } = useSuspenseQuery(extensionsQuery(api));
  const [editing, setEditing] = useState<Extension | "new">();
  const cols: Col<Extension>[] = [
    {
      name: "Extension",
      cell: (e) => (
        <>
          <b>{e.name}</b> <Sub>{e.slug}</Sub>
        </>
      ),
      sort: (e) => e.name,
    },
    { name: "Version", cell: (e) => <Sub>{e.version}</Sub>, sort: (e) => e.version },
    { name: "Operations", cell: (e) => e.operations.length, sort: (e) => e.operations.length },
    { name: "Event kinds", cell: (e) => <Tags of={e.events} /> },
    {
      name: "",
      cell: (e) => (
        <button type="button" className="ib" onClick={() => setEditing(e)}>
          Manage
        </button>
      ),
    },
  ];
  return (
    <div className="stack">
      <Header
        title="Extensions"
        caption={`${list.length} extension${list.length === 1 ? "" : "s"}`}
      >
        <button type="button" className="ib p" onClick={() => setEditing("new")}>
          Add extension
        </button>
      </Header>
      <Card title="Extensions">
        <Grid cols={cols} items={list} empty="No extensions yet." rowKey={(e) => e.id} />
      </Card>
      {editing === "new" ? <AddExtension close={() => setEditing(undefined)} /> : null}
      {editing && editing !== "new" ? (
        <ManageExtension
          // The sheet reads the extension it opened on, so a reread starts it afresh.
          key={`${editing.id}${editing.modifiedAt}`}
          extension={editing}
          close={() => setEditing(undefined)}
        />
      ) : null}
    </div>
  );
}

/** Previews a manifest at url. */
function usePreview() {
  const { api } = useAdmin();
  return useMutation({
    mutationFn: (url: string) => ok(api.POST("/extensions/preview", { body: { url } })),
  });
}

/** An approval the manifest has since changed under forgets its preview, so the admin reads it again. */
const changedUnder = (e: unknown, read: { reset: () => void }) =>
  e instanceof ApiError && e.code === "manifest_changed" && read.reset();

/** Preview, then approve with the pairing code the extension printed. */
function AddExtension({ close }: { close: () => void }) {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const [url, setUrl] = useState("");
  const [code, setCode] = useState("");
  const [serverUrl, setServerUrl] = useState(location.origin);
  const read = usePreview();
  const p = read.data;
  const create = useMutation({
    mutationFn: (body: Schemas["ExtensionInput"]) => ok(api.POST("/extensions", { body })),
    onSuccess: () => (close(), qc.invalidateQueries({ queryKey: EXTENSIONS_KEY })),
    onError: (e) => changedUnder(e, read),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!p) {
      create.reset();
      return read.mutate(url.trim());
    }
    create.mutate({
      url: url.trim(),
      serverUrl: serverUrl.trim(),
      pairingCode: code.trim(),
      digest: p.digest,
    });
  };
  const err = create.error ?? read.error;
  return (
    <Dialog title="Add extension" onClose={close}>
      <form onSubmit={submit}>
        <Field label="Extension URL" hint="Where the extension serves its manifest.">
          <Input
            type="url"
            required
            maxLength={2048}
            value={url}
            onChange={(e) => {
              setUrl(e.currentTarget.value);
              read.reset();
              create.reset();
            }}
          />
        </Field>
        {p ? (
          <>
            <PreviewDetails preview={p} />
            <Field label="Pairing code" hint="The code the extension printed.">
              <Input
                type="text"
                required
                maxLength={200}
                autoComplete="off"
                value={code}
                onChange={(e) => setCode(e.currentTarget.value)}
              />
            </Field>
            <Field label="Server URL" hint="Where the extension reaches this server.">
              <Input
                type="url"
                required
                maxLength={2048}
                value={serverUrl}
                onChange={(e) => setServerUrl(e.currentTarget.value)}
              />
            </Field>
          </>
        ) : null}
        <ErrorLine message={err ? messageOf(err) : undefined} />
        <Actions
          close={close}
          approve={!!p}
          label="Preview"
          disabled={!!p && (p.unknownOperations.length > 0 || create.isPending)}
        />
      </form>
    </Dialog>
  );
}

const without = (a: string[], b: string[]) => a.filter((x) => !b.includes(x));

function Change({ label, names }: { label: string; names: string[] }): ReactNode {
  return names.length ? (
    <div className="row">
      <b>{label}</b>
      <span>{names.join(", ")}</span>
    </div>
  ) : null;
}

/** The extension, what a fresh read of its manifest would change, and its removal. */
function ManageExtension({ extension: e, close }: { extension: Extension; close: () => void }) {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const read = usePreview();
  const p = read.data;
  const done = () => (close(), qc.invalidateQueries({ queryKey: EXTENSIONS_KEY }));
  const update = useMutation({
    mutationFn: (digest: string) =>
      ok(
        api.PUT("/extensions/{extensionId}", {
          params: { path: { extensionId: e.id } },
          body: { digest },
        }),
      ),
    onSuccess: done,
    onError: (x) => changedUnder(x, read),
  });
  const m = p?.manifest;
  const added = m ? without(m.operations, e.operations) : [];
  const removed = m ? without(e.operations, m.operations) : [];
  const kindsAdded = m ? without(m.events, e.events) : [];
  const kindsRemoved = m ? without(e.events, m.events) : [];
  const nav = (entries: Schemas["ExtensionNav"][]) => entries.map((n) => `${n.title} (${n.path})`);
  const navAdded = m ? without(nav(m.admin?.nav ?? []), nav(e.nav)) : [];
  const navRemoved = m ? without(nav(e.nav), nav(m.admin?.nav ?? [])) : [];
  const entry = m?.admin?.entry;
  const was = (a: string | undefined, b: string | undefined) =>
    a === b ? [] : [`${a ?? "none"} to ${b ?? "none"}`];
  const changes = (
    m
      ? ([
          ["Name", was(e.name, m.name)],
          ["Version", was(e.version, m.version)],
          ["Page entry", was(e.entry, entry)],
          ["Operations added", added],
          ["Operations removed", removed],
          ["Event kinds added", kindsAdded],
          ["Event kinds removed", kindsRemoved],
          ["Sidebar entries added", navAdded],
          ["Sidebar entries removed", navRemoved],
        ] as [string, string[]][])
      : []
  ).filter(([, names]) => names.length);
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (p) update.mutate(p.digest);
    else {
      update.reset();
      read.mutate(e.baseUrl);
    }
  };
  const err = update.error ?? read.error;
  return (
    <Sheet title={e.name} onClose={close}>
      <form onSubmit={submit}>
        <Setting label="Version" caption={e.baseUrl}>
          <Sub>{e.version}</Sub>
        </Setting>
        <Setting label="Operations">
          <Tags of={e.operations} />
        </Setting>
        <Setting label="Event kinds">
          <Tags of={e.events} />
        </Setting>
        {p && m ? (
          <>
            {changes.length ? (
              changes.map(([label, names]) => <Change key={label} label={label} names={names} />)
            ) : (
              <Sub>No changes.</Sub>
            )}
            <Unknown preview={p} />
          </>
        ) : null}
        <ErrorLine message={err ? messageOf(err) : undefined} />
        <Actions
          close={close}
          approve={!!p}
          label="Check for update"
          disabled={!!p && (p.unknownOperations.length > 0 || update.isPending)}
        />
      </form>
      <Dangers>
        <Setting label="Remove extension" caption="Its API key and webhook go with it.">
          <Confirming
            label="Remove"
            question={`Remove ${e.name}? Its API key and webhook are deleted, and it loses access.`}
            run={async () => {
              await ok(
                api.DELETE("/extensions/{extensionId}", {
                  params: { path: { extensionId: e.id } },
                }),
              );
              done();
            }}
          />
        </Setting>
      </Dangers>
    </Sheet>
  );
}
