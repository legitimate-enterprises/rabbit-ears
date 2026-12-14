// Every library: its folders, schedule and contents, with Scan now, and the dialog that adds,
// edits and deletes one.
import { useRef, useState, type FormEvent } from "react";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { ok, type Schemas } from "@rabbit-ears/core";
import { agoShort, hour12, libraryStats } from "@rabbit-ears/core/admin-format";
import { runNow } from "@rabbit-ears/core/scan";
import { Dialog, ErrorLine, Field, Input, messageOf } from "@rabbit-ears/web-ui";
import { Card, Confirming, FormEnd, Header, Sub, Tag } from "../components/common";
import { scansOf } from "../components/dashboard-lookups";
import { useAdmin } from "../session";

type Library = Schemas["Library"];

const KIND: Record<Schemas["LibraryKind"], string> = {
  movies: "Movies",
  tv: "Shows",
  music: "Music",
  youtube: "Channels",
};
const RATINGS: Partial<Record<Schemas["LibraryKind"], string>> = {
  movies: "MPAA ratings",
  tv: "TV Parental Guidelines ratings",
};

function LibraryDialog({ existing, close }: { existing?: Library; close: () => void }) {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const [kind, setKind] = useState<Schemas["LibraryKind"]>("movies");
  const [name, setName] = useState(existing?.name ?? "");
  const [path, setPath] = useState("");
  const [hour, setHour] = useState(existing?.scanHour ?? 3);
  const [watch, setWatch] = useState(existing?.watchFiles ?? true);
  const [folders, setFolders] = useState(
    (existing?.folders ?? []).map((f) => ({ f, path: f.path })),
  );
  const [err, setErr] = useState<string>();
  // Made before its folder was refused; the next try adds only the folder.
  const made = useRef<string>(undefined);
  const reload = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["libraries"] }),
      qc.invalidateQueries({ queryKey: ["tasks"] }),
    ]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(undefined);
    try {
      const body = {
        name: name.trim(),
        kind: existing?.kind ?? kind,
        scanHour: hour,
        watchFiles: watch,
      };
      if (existing) {
        made.current = existing.id;
        await ok(
          api.PUT("/libraries/{libraryId}", {
            params: { path: { libraryId: existing.id } },
            body,
          }),
        );
        for (const row of folders)
          if (row.path.trim() !== row.f.path)
            await ok(
              api.PUT("/libraries/{libraryId}/folders/{folderId}", {
                params: { path: { libraryId: existing.id, folderId: row.f.id } },
                body: { path: row.path.trim() },
              }),
            );
      } else made.current ??= (await ok(api.POST("/libraries", { body }))).id;
      // Last, so a try after a refusal never adds the folder twice.
      if (path.trim())
        await ok(
          api.POST("/libraries/{libraryId}/folders", {
            params: { path: { libraryId: made.current } },
            body: { path: path.trim() },
          }),
        );
      close();
      void reload();
    } catch (x) {
      if (made.current !== undefined) void reload();
      setErr(messageOf(x));
    }
  };
  return (
    <Dialog title={existing ? "Edit library" : "Add library"} onClose={close}>
      <form onSubmit={submit}>
        {existing ? null : (
          <Field label="Kind">
            <select
              className="in"
              value={kind}
              onChange={(e) => setKind(e.currentTarget.value as Schemas["LibraryKind"])}
            >
              <option value="movies">Movies</option>
              <option value="tv">TV</option>
              <option value="music">Music</option>
              <option value="youtube">YouTube</option>
            </select>
          </Field>
        )}
        <Field label="Name">
          <Input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </Field>
        {folders.map((row) => (
          <div key={row.f.id} className="row folder">
            <Field label="Folder path">
              <Input
                type="text"
                required
                value={row.path}
                onChange={(e) => {
                  const v = e.currentTarget.value;
                  setFolders((all) => all.map((r) => (r === row ? { ...r, path: v } : r)));
                }}
              />
            </Field>
            <Confirming
              label="Remove"
              question={`Remove ${row.f.path} from ${existing!.name}? Its titles stay; the scan that follows marks its files missing.`}
              run={async () => {
                await ok(
                  api.DELETE("/libraries/{libraryId}/folders/{folderId}", {
                    params: { path: { libraryId: existing!.id, folderId: row.f.id } },
                  }),
                );
                setFolders((all) => all.filter((r) => r.f.id !== row.f.id));
                void reload();
              }}
            />
          </div>
        ))}
        <Field label={existing ? "Add folder" : "First folder"}>
          <Input
            type="text"
            placeholder="/Volumes/Media/Movies"
            value={path}
            onChange={(e) => setPath(e.currentTarget.value)}
          />
        </Field>
        <Field label="Nightly scan at">
          <select
            className="in"
            value={hour}
            onChange={(e) => setHour(Number(e.currentTarget.value))}
          >
            {Array.from({ length: 24 }, (_, i) => (
              <option key={i} value={i}>
                {hour12(i)}
              </option>
            ))}
          </select>
        </Field>
        <label className="row">
          <Input
            type="checkbox"
            checked={watch}
            onChange={(e) => setWatch(e.currentTarget.checked)}
          />
          Scan again when files change
        </label>
        <ErrorLine message={err} />
        <FormEnd close={close} label={existing ? "Save" : "Add library"} />
      </form>
      {existing ? (
        <div className="row">
          <Confirming
            label="Delete library"
            question={`Delete ${existing.name}? Its titles go, with their watch state and their playlist, collection and station entries. The files in its folders stay on disk.`}
            run={async () => {
              await ok(
                api.DELETE("/libraries/{libraryId}", {
                  params: { path: { libraryId: existing.id } },
                }),
              );
              close();
              void reload();
            }}
          />
        </div>
      ) : null}
    </Dialog>
  );
}

function LibraryCard({ l, scan, edit }: { l: Library; scan?: Schemas["Task"]; edit: () => void }) {
  const { api } = useAdmin();
  const [queued, setQueued] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  return (
    <section className="card libcard" aria-label={`${l.name} library`}>
      <h2>
        {l.name}
        <Tag>{KIND[l.kind] ?? l.kind}</Tag>
        <Sub>{`scanned ${agoShort(l.lastScannedAt)}`}</Sub>
        <span style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
          <ErrorLine message={err} />
          <button
            type="button"
            className="ib"
            disabled={!scan || busy}
            onClick={async () => {
              setBusy(true);
              setErr(undefined);
              try {
                await runNow(api, scan!);
                setQueued(true);
              } catch (x) {
                setBusy(false);
                setErr(messageOf(x));
              }
            }}
          >
            {queued ? "Queued" : "Scan now"}
          </button>
          <button type="button" className="ib" onClick={edit}>
            Edit
          </button>
        </span>
      </h2>
      <div className="libgrid">
        <div>
          <h3>Folders</h3>
          <ul>
            {l.folders.map((f) => (
              <li key={f.id}>
                <span className="path">{f.path}</span>
              </li>
            ))}
            {l.folders.length ? null : (
              <li>
                <Sub>None</Sub>
              </li>
            )}
          </ul>
        </div>
        <dl className="kv">
          <dt>Scan</dt>
          <dd>{`Nightly at ${hour12(l.scanHour)}${l.watchFiles ? ", and when files change" : ""}`}</dd>
          <dt>Contents</dt>
          <dd>{libraryStats(l.kind, l.stats)}</dd>
          {l.kind === "youtube" ? null : (
            <>
              <dt>Metadata</dt>
              <dd>{l.kind === "music" ? "MusicBrainz, Cover Art Archive" : "TMDB"}</dd>
            </>
          )}
          {RATINGS[l.kind] ? (
            <>
              <dt>Kids filter</dt>
              <dd>{RATINGS[l.kind]}</dd>
            </>
          ) : null}
        </dl>
      </div>
    </section>
  );
}

export default function LibrariesPage() {
  const { api } = useAdmin();
  const { data: libs } = useSuspenseQuery({
    queryKey: ["libraries"],
    staleTime: 0,
    queryFn: () => ok(api.GET("/libraries")),
  });
  const { data: tasks } = useSuspenseQuery({
    queryKey: ["tasks"],
    staleTime: 0,
    queryFn: () => ok(api.GET("/tasks", { params: { query: { limit: 200 } } })),
  });
  const [editing, setEditing] = useState<Library | "new">();
  const scans = scansOf(tasks.items);
  const n = libs.items.length;
  return (
    <div className="stack">
      <Header title="Libraries" caption={`${n} ${n === 1 ? "library" : "libraries"}`}>
        <button
          type="button"
          className="ib"
          onClick={() =>
            libs.items.forEach((l) => void (scans.get(l.id) && runNow(api, scans.get(l.id)!)))
          }
        >
          Scan all
        </button>
        <button type="button" className="ib p" onClick={() => setEditing("new")}>
          Add library
        </button>
      </Header>
      {n ? (
        libs.items.map((l) => (
          <LibraryCard key={l.id} l={l} scan={scans.get(l.id)} edit={() => setEditing(l)} />
        ))
      ) : (
        <Card title="No libraries yet.">
          <p className="sub">Add a folder of movies or TV shows to get started.</p>
        </Card>
      )}
      {editing ? (
        <LibraryDialog
          key={editing === "new" ? "new" : editing.id}
          existing={editing === "new" ? undefined : editing}
          close={() => setEditing(undefined)}
        />
      ) : null}
    </div>
  );
}
