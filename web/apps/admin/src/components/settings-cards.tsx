// The Settings page's cards, but for Email and API keys: each saves as it changes, and says so.
import { useId, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, MIN_PASSWORD, ok, type Schemas } from "@rabbit-ears/core";
import { bytes } from "@rabbit-ears/core/admin-format";
import { ErrorLine, Field, Input, messageOf } from "@rabbit-ears/web-ui";
import { useAdmin } from "../session";
import { Card, Confirming, SaveSwitch, Setting, Sub, Tag } from "./common";
import { CommitInput, useSaveSettings } from "./settings-support";

type Settings = Schemas["Settings"];

export function ServerCard({ s }: { s: Settings }) {
  const qc = useQueryClient();
  const save = useSaveSettings();
  const [name, setName] = useState(s.serverName);
  const [status, setStatus] = useState("");
  const commit = async (value: string) => {
    const serverName = value.trim();
    if (!serverName) return setStatus("A name is required.");
    try {
      const saved = await save({ serverName });
      // The sidebar and the window's title read the name from the health check.
      qc.setQueryData<Schemas["Health"]>(
        ["health"],
        (h) => h && { ...h, serverName: saved.serverName },
      );
      setStatus("Saved");
    } catch (x) {
      setStatus(messageOf(x));
    }
  };
  return (
    <Card title="Server">
      <Setting
        label="Server name"
        caption="Shown beside the logo in every app, and where people sign in"
      >
        <Sub>{status}</Sub>
        <CommitInput
          type="text"
          required
          maxLength={100}
          aria-label="Server name"
          value={name}
          set={setName}
          commit={commit}
        />
      </Setting>
    </Card>
  );
}

export function ProfilesCard({ s }: { s: Settings }) {
  const save = useSaveSettings();
  const [status, setStatus] = useState("");
  return (
    <Card title="Profiles">
      <Setting label="Gravatar">
        <Sub>{status}</Sub>
        <SaveSwitch
          label="Gravatar"
          checked={!!s.gravatar}
          failed={(m) => setStatus(m ?? "")}
          save={async (gravatar) => {
            await save({ gravatar });
            setStatus("Saved");
          }}
        />
      </Setting>
    </Card>
  );
}

const READ_AHEADS: Record<number, string> = {
  30: "30 seconds",
  60: "1 minute",
  120: "2 minutes",
  300: "5 minutes",
  600: "10 minutes",
};

type Numeric = "readAheadSeconds" | "maxTranscodes" | "transcodeCacheCapBytes";

/** A menu row for one numeric setting, saved as it changes. */
function MenuRow({
  s,
  name,
  label,
  caption,
  values,
  text,
}: {
  s: Settings;
  name: Numeric;
  label: string;
  caption?: string;
  values: number[];
  text: (n: number) => string;
}) {
  const save = useSaveSettings();
  const now = s[name];
  const [shown, setShown] = useState(String(now));
  const [status, setStatus] = useState("");
  // A value saved through the API that the menu lacks shows as it is.
  const options = values.includes(now) ? values : [now, ...values];
  return (
    <Setting label={label} caption={caption}>
      <Sub>{status}</Sub>
      <select
        className="in"
        aria-label={label}
        value={shown}
        onChange={async (e) => {
          const next = e.currentTarget.value;
          setShown(next);
          try {
            await save({ [name]: Number(next) });
            setStatus("Saved");
          } catch (x) {
            setShown(String(now));
            setStatus(messageOf(x));
          }
        }}
      >
        {options.map((n) => (
          <option key={n} value={n}>
            {text(n)}
          </option>
        ))}
      </select>
    </Setting>
  );
}

export function TranscodingCard({ s }: { s: Settings }) {
  return (
    <Card title="Transcoding">
      <MenuRow
        s={s}
        name="maxTranscodes"
        label="Simultaneous transcodes"
        caption="Video streams converted at once. Streams beyond this wait."
        values={[1, 2, 3, 4, 5, 6, 7, 8]}
        text={String}
      />
      <MenuRow
        s={s}
        name="transcodeCacheCapBytes"
        label="Cache limit"
        caption={`Converted video kept on disk. Past this, the oldest idle streams are deleted. ${bytes(s.storage.transcodeCacheBytes)} used now.`}
        values={[5e9, 10e9, 20e9, 50e9, 100e9]}
        text={bytes}
      />
      <MenuRow
        s={s}
        name="readAheadSeconds"
        label="Read-ahead"
        values={Object.keys(READ_AHEADS).map(Number)}
        text={(n) => READ_AHEADS[n] ?? `${n} seconds`}
      />
    </Card>
  );
}

type Notes = { sources: string; key: string };

function SourcesRow({
  s,
  note,
  saved,
  failed,
}: {
  s: Settings;
  note: string;
  saved: () => void;
  failed: (message: string) => void;
}) {
  const save = useSaveSettings();
  const m = s.metadata;
  const source = m.source ?? "local";
  const mode = m.mode ?? "only";
  const put = async (next: { metadataSource?: string; metadataMode?: string }) => {
    try {
      await save({
        metadataSource: (next.metadataSource ?? source) as Schemas["MetadataSource"],
        metadataMode: (next.metadataMode ?? mode) as Schemas["MetadataMode"],
      });
      saved();
    } catch (x) {
      failed(messageOf(x));
    }
  };
  const remote = m.source === "remote" || m.mode === "preferred";
  return (
    <div>
      <Setting label="Source">
        <Sub>{note}</Sub>
        <div className="row">
          <select
            className="in"
            aria-label="Metadata source"
            value={source}
            onChange={(e) => put({ metadataSource: e.currentTarget.value })}
          >
            <option value="local">Local</option>
            <option value="remote">Remote</option>
          </select>
          <select
            className="in"
            aria-label="Metadata mode"
            value={mode}
            onChange={(e) => put({ metadataMode: e.currentTarget.value })}
          >
            <option value="only">Only</option>
            <option value="preferred">Preferred</option>
          </select>
        </div>
      </Setting>
      {remote && !m.hasTmdbKey ? (
        <p className="sub">
          No TMDB key is set, so movies and TV have only local data. Music and YouTube need no key.
        </p>
      ) : null}
    </div>
  );
}

/** The TMDB row: the key is only ever sent, never shown; the server says whether one is set. */
function TmdbRow({
  s,
  note,
  saved,
}: {
  s: Settings;
  note: string;
  saved: (keyNote: string) => void;
}) {
  const save = useSaveSettings();
  const errId = useId();
  const on = s.metadata.hasTmdbKey;
  const localOnly =
    (s.metadata.source ?? "local") === "local" && (s.metadata.mode ?? "only") === "only";
  const [key, setKey] = useState("");
  const [err, setErr] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  const put = async (tmdbKey: string) => {
    try {
      await save({ tmdbKey });
      setKey("");
      saved(tmdbKey ? "Saved" : "Removed");
    } catch (x) {
      const fe = x instanceof ApiError ? x.fields.find((f) => f.field === "tmdbKey") : undefined;
      setInvalid(!!fe);
      setErr(fe?.message ?? messageOf(x));
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setInvalid(false);
    const v = key.trim();
    if (!v) return setErr("Enter a key.");
    setErr(undefined);
    void put(v);
  };
  return (
    <Setting
      label="TMDB"
      caption={
        on
          ? "Movies and TV: titles, ratings, cast and artwork"
          : "Paste an API key from your TMDB account settings."
      }
    >
      {note ? <Sub>{note}</Sub> : null}
      {on ? <Tag kind="ok">Key set</Tag> : <Tag kind="err">Not configured</Tag>}
      <form onSubmit={submit}>
        <div className="row">
          <Input
            type="password"
            aria-label="TMDB API key"
            aria-describedby={errId}
            aria-invalid={invalid ? true : undefined}
            autoComplete="off"
            maxLength={256}
            placeholder={on ? "New key" : "API key"}
            value={key}
            onChange={(e) => setKey(e.currentTarget.value)}
          />
          <button type="submit" className="ib p">
            Save
          </button>
          {on ? (
            <button type="button" className="ib" onClick={() => put("")}>
              Remove key
            </button>
          ) : null}
        </div>
        <div id={errId}>
          <ErrorLine message={err} />
        </div>
        {localOnly ? <p className="sub">Not used while metadata is Local only.</p> : null}
      </form>
    </Setting>
  );
}

export function MetadataCard({
  s,
  attribution,
}: {
  s: Settings;
  attribution: Schemas["Attribution"];
}) {
  // Each row's note reads the other's setting, so a save in either clears the other's.
  const [notes, setNotes] = useState<Notes>({ sources: "", key: "" });
  return (
    <Card title="Metadata sources">
      <div>
        <SourcesRow
          s={s}
          note={notes.sources}
          saved={() => setNotes({ sources: "Saved", key: "" })}
          failed={(sources) => setNotes((n) => ({ ...n, sources }))}
        />
        <TmdbRow s={s} note={notes.key} saved={(key) => setNotes({ sources: "", key })} />
      </div>
      <p className="sub">
        {attribution.text}{" "}
        {/^https?:\/\//i.test(attribution.url) ? (
          <a href={attribution.url} target="_blank" rel="noreferrer">
            {attribution.provider}
          </a>
        ) : (
          attribution.provider
        )}
      </p>
    </Card>
  );
}

/** A switch row for one request setting; why, when it is disabled, shows where the status does. */
function RequestSwitch({
  s,
  name,
  label,
  caption,
  disabled,
  why,
}: {
  s: Settings;
  name: "requestsEnabled" | "requestsAutoApprove";
  label: string;
  caption: string;
  disabled: boolean;
  why: string;
}) {
  const save = useSaveSettings();
  const [status, setStatus] = useState("");
  return (
    <Setting label={label} caption={caption}>
      <Sub>{disabled ? why : status}</Sub>
      <SaveSwitch
        label={label}
        checked={s[name]}
        disabled={disabled}
        failed={(m) => setStatus(m ?? "")}
        save={async (on) => {
          await save({ [name]: on });
          setStatus("Saved");
        }}
      />
    </Setting>
  );
}

export function RequestsCard({ s }: { s: Settings }) {
  return (
    <Card title="Requests">
      <RequestSwitch
        s={s}
        name="requestsEnabled"
        label="Requests"
        caption="Adults can browse TMDB in Discover and ask for movies and shows. Kids cannot."
        disabled={!s.metadata.ownTmdbKey}
        why="Save your own TMDB key first"
      />
      <RequestSwitch
        s={s}
        name="requestsAutoApprove"
        label="Approve requests automatically"
        caption="New requests start approved instead of waiting for an admin."
        disabled={!s.requestsEnabled}
        why="Turn on requests first"
      />
    </Card>
  );
}

export function AdminCard() {
  const { api, me } = useAdmin();
  const signedInAs = `Signed in as ${me.account.email ?? me.account.name}`;
  const [note, setNote] = useState(signedInAs);
  const [changing, setChanging] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [err, setErr] = useState<string>();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next.length < MIN_PASSWORD) return setErr(`Use at least ${MIN_PASSWORD} characters.`);
    if (next !== again) return setErr("The passwords do not match.");
    try {
      await ok(api.PUT("/me/password", { body: { currentPassword: current, newPassword: next } }));
      setNote("Password changed. Your other devices are signed out.");
      setChanging(false);
    } catch (x) {
      setErr(messageOf(x));
    }
  };
  const stop = () => {
    setNote(signedInAs);
    setChanging(false);
  };
  const start = () => {
    setCurrent("");
    setNext("");
    setAgain("");
    setErr(undefined);
    setChanging(true);
  };
  return (
    <Card title="Admin account">
      {changing ? (
        <form className="stack narrow" onSubmit={submit}>
          <Field label="Current password">
            <Input
              type="password"
              required
              autoComplete="current-password"
              value={current}
              onChange={(e) => setCurrent(e.currentTarget.value)}
            />
          </Field>
          <Field label="New password" hint={`At least ${MIN_PASSWORD} characters`}>
            <Input
              type="password"
              required
              autoComplete="new-password"
              value={next}
              onChange={(e) => setNext(e.currentTarget.value)}
            />
          </Field>
          <Field label="Confirm new password">
            <Input
              type="password"
              required
              autoComplete="new-password"
              value={again}
              onChange={(e) => setAgain(e.currentTarget.value)}
            />
          </Field>
          <ErrorLine message={err} />
          <div className="row">
            <button type="submit" className="ib p">
              Change password
            </button>
            <button type="button" className="ib" onClick={stop}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <Setting label="Password" caption={note}>
          <button type="button" className="ib" onClick={start}>
            Change password
          </button>
        </Setting>
      )}
    </Card>
  );
}

export function DangerCard() {
  const { api } = useAdmin();
  return (
    <Card title="Danger zone" className="danger">
      <Setting
        label="Clear transcode cache"
        caption="Deletes converted segments and extracted subtitles. Streams playing now keep theirs; everything else is converted again when played."
      >
        <Confirming
          label="Clear cache"
          question="Clear the transcode cache?"
          run={async () => {
            await ok(api.DELETE("/transcode-cache"));
            return "Cleared";
          }}
        />
      </Setting>
      <Setting label="Refresh all metadata">
        <Confirming
          label="Refresh all"
          question="Refresh metadata for every item?"
          run={async () => {
            await ok(api.POST("/metadata/refresh"));
            return "Queued";
          }}
        />
      </Setting>
    </Card>
  );
}

/** Facts the server reads at start-up or detects; none can change here. */
export function AboutCard({ s }: { s: Settings }) {
  const { health } = useAdmin();
  const { storage: st, hardware: hw } = s;
  const env = (name: string, value: string) => (
    <>
      <span className="path">{name}</span>
      <Sub>{value}</Sub>
    </>
  );
  return (
    <Card title="About this server">
      <Setting label="Version">
        <Sub>{`Rabbit Ears ${health.version}`}</Sub>
      </Setting>
      <Setting label="Port">{env("RABBIT_EARS_PORT", String(s.port))}</Setting>
      <Setting label="Public address">{env("RABBIT_EARS_URL", s.publicUrl ?? "Not set")}</Setting>
      <Setting label="Database">{env("RABBIT_EARS_DB", s.databasePath)}</Setting>
      <Setting label="Data folder" caption="Caches, artwork and thumbnails">
        {env("RABBIT_EARS_DATA", s.dataDir)}
      </Setting>
      <Setting label="Disk" caption="The volume holding the data folder">
        <Sub>{`${bytes(st.diskFreeBytes)} free of ${bytes(st.diskTotalBytes)}`}</Sub>
      </Setting>
      <Setting label="Processor">
        <Sub>{`${hw.cpuModel} · ${hw.cores} cores`}</Sub>
      </Setting>
      <Setting label="Memory">
        <Sub>{bytes(hw.memoryBytes)}</Sub>
      </Setting>
      <Setting label="Video encoder" caption="Detected when the server starts">
        {hw.videoToolbox ? (
          <Tag kind="ok">Apple VideoToolbox</Tag>
        ) : (
          <Tag kind="warn">Software only</Tag>
        )}
      </Setting>
    </Card>
  );
}
