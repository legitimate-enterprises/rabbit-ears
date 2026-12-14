// A new server's setup, in three steps: the admin account, the server's name, the first library.
// The API takes the admin and the server's name in one call, so step 2 is where it is sent.
import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError, MIN_PASSWORD, ok, type Api, type Schemas } from "@rabbit-ears/core";
import { Brand, ErrorLine, Field, Input, messageOf, tokens } from "@rabbit-ears/web-ui";

type Admin = { name: string; email: string; password: string };

const STEPS = ["Create admin", "Name server", "Add a library"];

function Solo({ step, children }: { step?: number; children: React.ReactNode }) {
  return (
    <div className="solo">
      <Brand name="Rabbit Ears">
        <span className="tag admin">Admin</span>
      </Brand>
      {step ? (
        <ol className="steps" aria-label="Setup steps">
          {STEPS.map((t, i) => (
            <li key={t} aria-current={i + 1 === step ? "step" : undefined}>
              <i>{i + 1}</i>
              {t}
            </li>
          ))}
        </ol>
      ) : null}
      {children}
    </div>
  );
}

export default function FirstRunPage({ api, health }: { api: Api; health: Schemas["Health"] }) {
  const qc = useQueryClient();
  // Step 1 holds no admin yet, step 2 holds it unsent, step 3 has sent it.
  const [admin, setAdmin] = useState<Admin>();
  const [sent, setSent] = useState(false);
  const step = !admin ? 1 : sent ? 3 : 2;
  // The device is signed in by step 2, so the server no longer asks for setup: reading its health
  // again opens the admin pages.
  const done = () => void qc.invalidateQueries({ queryKey: ["health"] });

  if (health.setupFromHere === false)
    return (
      <main className="solo">
        <Brand name="Rabbit Ears" to={false} />
        <p>
          This server is not set up yet. First run must be opened from a device on the server&apos;s
          own network.
        </p>
      </main>
    );
  return (
    <Solo step={step}>
      {step === 1 ? (
        <CreateAdmin next={setAdmin} />
      ) : step === 2 ? (
        <NameServer api={api} admin={admin!} next={() => setSent(true)} />
      ) : (
        <AddLibrary api={api} done={done} />
      )}
    </Solo>
  );
}

function CreateAdmin({ next }: { next: (a: Admin) => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [emailOk, setEmailOk] = useState(false);
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const hint =
    pw && pw.length < MIN_PASSWORD
      ? `Use at least ${MIN_PASSWORD} characters.`
      : pw2 && pw !== pw2
        ? "Passwords do not match."
        : "";
  const ready = !!name.trim() && emailOk && !!email && pw.length >= MIN_PASSWORD && pw === pw2;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    next({ name: name.trim(), email, password: pw });
  };
  return (
    <form className="card" onSubmit={submit}>
      <h1>Create the admin account</h1>
      <Field label="Name">
        <Input
          type="text"
          required
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
        />
      </Field>
      <Field label="Email">
        <Input
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => {
            setEmail(e.currentTarget.value);
            setEmailOk(e.currentTarget.validity.valid);
          }}
        />
      </Field>
      <Field label="Password">
        <Input
          type="password"
          required
          autoComplete="new-password"
          value={pw}
          onChange={(e) => setPw(e.currentTarget.value)}
        />
      </Field>
      <Field label="Confirm password">
        <Input
          type="password"
          required
          autoComplete="new-password"
          value={pw2}
          onChange={(e) => setPw2(e.currentTarget.value)}
        />
      </Field>
      <span className="sub hint">{hint}</span>
      <button type="submit" className="ib p" disabled={!ready}>
        Create admin account
      </button>
    </form>
  );
}

function NameServer({ api, admin, next }: { api: Api; admin: Admin; next: () => void }) {
  const [server, setServer] = useState("Rabbit Ears");
  const setup = useMutation({
    mutationFn: () =>
      ok(
        api.POST("/setup", {
          body: { ...admin, serverName: server.trim(), deviceName: "Admin web", platform: "web" },
        }),
      ),
    onSuccess: (r) => {
      tokens.set(r.token);
      next();
    },
  });
  const e = setup.error;
  return (
    <form
      className="card"
      onSubmit={(ev) => {
        ev.preventDefault();
        setup.mutate();
      }}
    >
      <h1>Name your server</h1>
      <Field label="Server name">
        <Input
          type="text"
          required
          value={server}
          onChange={(ev) => setServer(ev.currentTarget.value)}
        />
      </Field>
      <ErrorLine
        message={
          e
            ? e instanceof ApiError && e.status === 409
              ? "An admin already exists. Reload to sign in."
              : messageOf(e)
            : undefined
        }
      />
      <button type="submit" className="ib p">
        Continue
      </button>
    </form>
  );
}

function AddLibrary({ api, done }: { api: Api; done: () => void }) {
  const [kind, setKind] = useState<"movies" | "tv">("movies");
  const [name, setName] = useState("Movies");
  const [path, setPath] = useState("");
  // Made before its folder was refused; the next try adds only the folder.
  const libraryId = useRef<string>(undefined);
  const add = useMutation({
    mutationFn: async () => {
      libraryId.current ??= (
        await ok(
          api.POST("/libraries", {
            body: { name: name.trim(), kind, scanHour: 3, watchFiles: true },
          }),
        )
      ).id;
      await ok(
        api.POST("/libraries/{libraryId}/folders", {
          params: { path: { libraryId: libraryId.current } },
          body: { path: path.trim() },
        }),
      );
    },
    onSuccess: done,
  });
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate();
      }}
    >
      <h1>Add a library</h1>
      <p className="sub">A folder of movies or TV shows. Scanning starts right away.</p>
      <Field label="Kind">
        <select
          className="in"
          value={kind}
          onChange={(e) => {
            const k = e.currentTarget.value as "movies" | "tv";
            setKind(k);
            setName(k === "tv" ? "TV" : "Movies");
          }}
        >
          <option value="movies">Movies</option>
          <option value="tv">TV</option>
        </select>
      </Field>
      <Field label="Name">
        <Input type="text" required value={name} onChange={(e) => setName(e.currentTarget.value)} />
      </Field>
      <Field label="Folder path">
        <Input
          type="text"
          required
          placeholder="/Volumes/Media/Movies"
          value={path}
          onChange={(e) => setPath(e.currentTarget.value)}
        />
      </Field>
      <ErrorLine message={add.error ? messageOf(add.error) : undefined} />
      <div className="row">
        <button type="submit" className="ib p">
          Add library
        </button>
        <button type="button" className="ib" onClick={done}>
          Skip for now
        </button>
      </div>
    </form>
  );
}
