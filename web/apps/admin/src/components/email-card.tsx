// Email: the switch alone while off. Switched on, its rows show at once; it is saved on only once
// a host and From are filled in, which the server needs to send.
import { useState, type ReactNode } from "react";
import { ok, type Schemas } from "@rabbit-ears/core";
import { ErrorLine, messageOf } from "@rabbit-ears/web-ui";
import { useAdmin } from "../session";
import { Card, SaveSwitch, Setting, Sub } from "./common";
import { CommitInput, useSaveSettings } from "./settings-support";

type EmailInput = Schemas["EmailSettingsInput"];

type Run = () => Promise<unknown> | null;

const PENDING = "Fill in the mail server and From to start sending.";

const SENT = [
  [["Invite"], ": the join link, to a new adult’s address"],
  [["Password reset"], ': adds "Forgot password?" to sign-in; the link sets a new password'],
  [["Friend request", "profile offer"], ": only to an address that already has an account here"],
] as const;

/** A row that saves what its controls hold, each time one commits, and says how that went. */
function Row({
  label,
  caption,
  run,
  children,
}: {
  label: string;
  caption?: string;
  /** Saves the row; null when it has nothing to save. */
  run: Run;
  /** Given a commit, which saves the row, or what own saves instead. */
  children: (commit: (own?: Run) => void) => ReactNode;
}) {
  const [status, setStatus] = useState("");
  const commit = async (own = run) => {
    const saving = own();
    if (!saving) return;
    try {
      await saving;
      setStatus("Saved");
    } catch (x) {
      setStatus(messageOf(x));
    }
  };
  return (
    <Setting label={label} caption={caption}>
      <Sub>{status}</Sub>
      {children((own) => void commit(own))}
    </Setting>
  );
}

export function EmailCard({ s }: { s: Schemas["Settings"] }) {
  const { api, me } = useAdmin();
  const put = useSaveSettings();
  const e = s.email;
  const [on, setOn] = useState(e.enabled);
  const [host, setHost] = useState(e.host ?? "");
  const [port, setPort] = useState(String(e.port));
  const [username, setUsername] = useState(e.username ?? "");
  const [password, setPassword] = useState("");
  const [from, setFrom] = useState(e.from ?? "");
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string>();
  const [sent, setSent] = useState("");
  const ready = !!host.trim() && !!from.trim();

  /** Saves email, and turns sending on once switched on and ready. */
  const save = async (email: EmailInput, switchedOn = on) => {
    const saved = await put({
      email: switchedOn && !e.enabled && ready ? { ...email, enabled: true } : email,
    });
    setNote(switchedOn && !saved.email.enabled ? PENDING : "");
  };
  const sendTest = async () => {
    setSent("");
    try {
      await ok(api.POST("/settings/email/test"));
      setSent("Sent. Check your inbox.");
    } catch (x) {
      setSent(messageOf(x));
    }
  };

  return (
    <Card title="Email">
      <div>
        <Setting
          label="Send email"
          caption="Invites, password resets, friend requests and profile offers. Off: nothing is ever sent."
        >
          <Sub>{note}</Sub>
          <SaveSwitch
            label="Send email"
            checked={on}
            // A refusal flips the switch back, and the rows with it.
            failed={(m) => {
              setErr(m);
              if (m !== undefined) setOn((was) => !was);
            }}
            save={async (next) => {
              setOn(next);
              if (next && !ready) return void setNote(PENDING);
              if (next || e.enabled) await save({ enabled: next }, next);
              setNote("Saved");
            }}
          />
        </Setting>
        <ErrorLine message={err} />
        {on ? (
          <>
            <Row
              label="Mail server"
              caption="Your provider’s SMTP host and port"
              run={() => save({ host: host.trim(), port: Number(port) })}
            >
              {(commit) => (
                <div className="row">
                  <CommitInput
                    type="text"
                    aria-label="Mail server host"
                    autoComplete="off"
                    placeholder="smtp.example.com"
                    value={host}
                    set={setHost}
                    commit={() => commit()}
                  />
                  <CommitInput
                    type="text"
                    className="port"
                    aria-label="Port"
                    autoComplete="off"
                    inputMode="numeric"
                    maxLength={5}
                    value={port}
                    set={setPort}
                    commit={() => commit()}
                  />
                </div>
              )}
            </Row>
            <Row label="Encryption" caption="TLS for port 465, STARTTLS for 587" run={() => null}>
              {(commit) => (
                <select
                  className="in"
                  aria-label="Encryption"
                  value={e.encryption}
                  onChange={(ev) => {
                    const encryption = ev.currentTarget.value as Schemas["EmailEncryption"];
                    commit(() => save({ encryption }));
                  }}
                >
                  <option value="tls">TLS</option>
                  <option value="starttls">STARTTLS</option>
                </select>
              )}
            </Row>
            <Row label="Username" run={() => save({ username: username.trim() })}>
              {(commit) => (
                <CommitInput
                  type="text"
                  aria-label="Username"
                  autoComplete="off"
                  value={username}
                  set={setUsername}
                  commit={() => commit()}
                />
              )}
            </Row>
            <Row
              label="Password"
              caption="An app password from your provider. Stored on the server and never shown again."
              run={() => {
                const typed = password;
                setPassword("");
                return typed ? save({ password: typed }) : null;
              }}
            >
              {(commit) => (
                <CommitInput
                  type="password"
                  aria-label="Password"
                  autoComplete="new-password"
                  // The password is never served: the field only says whether one is saved.
                  placeholder={e.passwordSet ? "Saved. Type to replace." : ""}
                  value={password}
                  set={setPassword}
                  commit={() => commit()}
                />
              )}
            </Row>
            <Row
              label="From"
              caption="The address people see"
              run={() => save({ from: from.trim() })}
            >
              {(commit) => (
                <CommitInput
                  type="email"
                  aria-label="From"
                  autoComplete="off"
                  placeholder="tv@example.com"
                  value={from}
                  set={setFrom}
                  commit={() => commit()}
                />
              )}
            </Row>
            <Setting
              label="Test"
              caption={`Sends one message to your own address, ${me.account.email ?? me.account.name}`}
            >
              <Sub>{sent}</Sub>
              <button type="button" className="ib" onClick={sendTest}>
                Send Test Email
              </button>
            </Setting>
            <Setting label="What gets sent">
              <ul className="sub">
                {SENT.map(([kinds, what]) => (
                  <li key={kinds[0]}>
                    {kinds.map((k, i) => (
                      <span key={k}>
                        {i ? " and " : ""}
                        <b>{k}</b>
                      </span>
                    ))}
                    {what}
                  </li>
                ))}
              </ul>
            </Setting>
            {s.publicUrl ? null : (
              <p className="warn">Links in email need a public address. Set RABBIT_EARS_URL.</p>
            )}
          </>
        ) : null}
      </div>
    </Card>
  );
}
