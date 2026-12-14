// Signing in, joining by invite, and resetting a password: the pages a device sees before it has
// a token. Each ends with this browser's token stored and done called.
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, MIN_PASSWORD, ok, tooMany, type Api, type Schemas } from "@rabbit-ears/core";
import { ErrorLine, Field, Input, messageOf } from "./form";
import { Icon } from "./icon";
import { deviceName, tokens } from "./platform";
import { rememberSsoStart, ssoProviders, ssoReturn, ssoStart, type ReturnTo } from "./sso";

interface Common {
  api: Api;
  serverName: string;
  /** The brand at the top of the card's page. */
  brand: ReactNode;
  done: () => void;
}

const Frame = ({ brand, children }: { brand: ReactNode; children: ReactNode }) => (
  <div className="solo">
    <header className="top">{brand}</header>
    {children}
  </div>
);

const Submit = ({ children }: { children: ReactNode }) => (
  <button className="btn p wide" type="submit">
    {children}
  </button>
);

/** A link that runs on instead of going anywhere. */
const Act = ({ on, children }: { on: () => void; children: ReactNode }) => (
  <a
    href="#"
    onClick={(e) => {
      e.preventDefault();
      on();
    }}
  >
    {children}
  </a>
);

/** Typed text as XXXX-XXXX: uppercase, dash inserted after the fourth character. */
export const dashed = (typed: string) => {
  const v = typed
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase()
    .slice(0, 8);
  return v.length > 4 ? `${v.slice(0, 4)}-${v.slice(4)}` : v;
};

type Step = "sign-in" | "forgot" | "sent" | "code" | { household: Schemas["SignInResult"] };

export function SignIn(
  d: Common & {
    canReset: boolean;
    /** Which app the single sign-on callback returns to. */
    returnTo: ReturnTo;
    invite: (code: string) => void;
  },
) {
  const [step, setStep] = useState<Step>("sign-in");
  const signedIn = (r: Schemas["SignInResult"]) =>
    (r.households?.length ?? 0) > 1 ? setStep({ household: r }) : d.done();
  if (typeof step === "object") return <WhichHousehold {...d} result={step.household} />;
  if (step === "forgot")
    return <Forgot {...d} sent={() => setStep("sent")} back={() => setStep("sign-in")} />;
  if (step === "sent")
    return (
      <Frame brand={d.brand}>
        <div className="card">
          <h1>Check your email</h1>
          <p className="sub">If that address has an account, a reset link is on its way.</p>
          <Act on={() => setStep("sign-in")}>Back to sign in</Act>
        </div>
      </Frame>
    );
  if (step === "code") return <InviteCode {...d} />;
  return (
    <PasswordForm
      {...d}
      signedIn={signedIn}
      forgot={() => setStep("forgot")}
      code={() => setStep("code")}
    />
  );
}

function PasswordForm(
  d: Common & {
    canReset: boolean;
    returnTo: ReturnTo;
    signedIn: (r: Schemas["SignInResult"]) => void;
    forgot: () => void;
    code: () => void;
  },
) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<string>();
  const [providers, setProviders] = useState<Schemas["SsoOption"][]>([]);
  const { api, signedIn } = d;
  useEffect(() => {
    let live = true;
    void ssoReturn(api, deviceName(), signedIn).then((m) => live && m && setErr(m));
    void ssoProviders(api).then((p) => live && setProviders(p));
    return () => void (live = false);
    // Once per visit to the form: the fragment is read and dropped on the first.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const r = await ok(
        api.POST("/auth/sign-in", {
          body: { email, password, deviceName: deviceName(), platform: "web" },
        }),
      );
      tokens.set(r.token);
      signedIn(r);
    } catch (x) {
      setErr(
        x instanceof ApiError && x.status === 401
          ? "Email or password is wrong."
          : x instanceof ApiError && x.status === 429
            ? tooMany(x)
            : messageOf(x),
      );
    }
  };
  return (
    <Frame brand={d.brand}>
      <form className="card" onSubmit={submit}>
        <h1>Sign in to {d.serverName}</h1>
        <Field label="Email">
          <Input
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field label="Password">
          <Input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <ErrorLine message={err} />
        <Submit>Sign in</Submit>
        {providers.map((p) => (
          <a
            key={p.id}
            className="btn s wide"
            href={ssoStart(p.id, d.returnTo)}
            onClick={rememberSsoStart}
          >
            Sign in with {p.name}
          </a>
        ))}
        {d.canReset ? <Act on={d.forgot}>Forgot password?</Act> : null}
        <Act on={d.code}>Have an invite code?</Act>
      </form>
    </Frame>
  );
}

/**
 * After a sign-in of an adult in several households, asks which one this browser is in, their
 * own first and picked; only another one is a move. Then sign-in carries on as for one household.
 */
function WhichHousehold(d: Common & { result: Schemas["SignInResult"] }) {
  const [own, ...others] = d.result.households ?? [];
  const [picked, setPicked] = useState(own.id);
  const [err, setErr] = useState<string>();
  const row = (hh: Schemas["HouseholdChoice"], tag: string) => (
    <label className="share" key={hh.id}>
      <span className="avatar house">
        <Icon name="house" size={18} />
      </span>
      <b>
        {hh.name}
        <span className="sub">{tag}</span>
      </b>
      <input
        type="radio"
        name="household"
        checked={picked === hh.id}
        onChange={() => setPicked(hh.id)}
      />
    </label>
  );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      if (picked !== own.id)
        await ok(d.api.PUT("/me/household", { body: { householdId: picked } }));
      d.done();
    } catch (x) {
      setErr(messageOf(x));
    }
  };
  return (
    <Frame brand={d.brand}>
      <form className="card" onSubmit={submit}>
        <h1>Which household is this browser in?</h1>
        <div className="shares">
          {row(own, "Yours")}
          {others.map((hh) => row(hh, "Visiting"))}
        </div>
        <ErrorLine message={err} />
        <Submit>Continue</Submit>
        <p className="sub">Your choice will be remembered on this browser.</p>
      </form>
    </Frame>
  );
}

/** Asks for an email to mail a reset link to; the answer is the same whether or not it has an account. */
function Forgot(d: Common & { sent: () => void; back: () => void }) {
  const [email, setEmail] = useState("");
  const [err, setErr] = useState<string>();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await ok(d.api.POST("/auth/password-resets", { body: { email } }));
      d.sent();
    } catch (x) {
      setErr(x instanceof ApiError && x.status === 429 ? tooMany(x) : messageOf(x));
    }
  };
  return (
    <Frame brand={d.brand}>
      <form className="card" onSubmit={submit}>
        <h1>Reset your password</h1>
        <p className="sub">We’ll email you a link to choose a new one.</p>
        <Field label="Email">
          <Input
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <ErrorLine message={err} />
        <Submit>Send Reset Link</Submit>
        <Act on={d.back}>Back to sign in</Act>
      </form>
    </Frame>
  );
}

/** Manual entry of an XXXX-XXXX code. */
function InviteCode(d: Common & { invite: (code: string) => void }) {
  const [code, setCode] = useState("");
  return (
    <Frame brand={d.brand}>
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          if (code.length === 9) d.invite(code);
        }}
      >
        <h1>Enter your invite code</h1>
        <Field label="Invite code">
          <Input
            type="text"
            autoComplete="off"
            maxLength={9}
            required
            value={code}
            onChange={(e) => setCode(dashed(e.target.value))}
          />
        </Field>
        <Submit>Continue</Submit>
      </form>
    </Frame>
  );
}

/** A new password typed twice; check() says what is wrong with it before it is sent. */
function useNewPassword() {
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [problem, setProblem] = useState("");
  const check = () => {
    const p =
      pw.length < MIN_PASSWORD
        ? `Use at least ${MIN_PASSWORD} characters.`
        : pw !== again
          ? "The passwords do not match."
          : "";
    setProblem(p);
    return !p;
  };
  const fields = (
    <>
      <Field label="Password">
        <Input
          type="password"
          autoComplete="new-password"
          required
          value={pw}
          onChange={(e) => setPw(e.target.value)}
        />
      </Field>
      <Field label="Confirm password">
        <Input
          type="password"
          autoComplete="new-password"
          required
          value={again}
          onChange={(e) => setAgain(e.target.value)}
        />
      </Field>
      <span className="err" hidden={!problem}>
        {problem}
      </span>
    </>
  );
  return { value: pw, check, fields };
}

/** The page an invite link opens: create an account, then signed in as after a sign-in. */
export function Accept(d: Common & { code: string }) {
  const [preview, setPreview] = useState<Schemas["JoinPreview"] | ApiError | Error>();
  const [name, setName] = useState("");
  const [err, setErr] = useState<string>();
  const [result, setResult] = useState<Schemas["SignInResult"]>();
  const pw = useNewPassword();
  useEffect(() => {
    ok(d.api.GET("/join/{code}", { params: { path: { code: d.code } } })).then(
      (p) => (setPreview(p), setName(p.name)),
      (x: Error) => setPreview(x),
    );
  }, [d.api, d.code]);
  if (result) return <WhichHousehold {...d} result={result} />;
  if (!preview) return null;
  if (preview instanceof Error) {
    const limited = preview instanceof ApiError && preview.status === 429;
    return (
      <Frame brand={d.brand}>
        <div className="card">
          <h1>{limited ? tooMany(preview) : "This invite is no longer valid."}</h1>
          {limited ? null : <p className="sub">Ask whoever invited you for a new one.</p>}
          <a href="/">Sign in</a>
        </div>
      </Frame>
    );
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!pw.check()) return;
    try {
      const r = await ok(
        d.api.POST("/join/{code}", {
          params: { path: { code: d.code } },
          body: { name, password: pw.value, deviceName: deviceName(), platform: "web" },
        }),
      );
      tokens.set(r.token);
      if ((r.households?.length ?? 0) > 1) setResult(r);
      else d.done();
    } catch (x) {
      setErr(messageOf(x));
    }
  };
  return (
    <Frame brand={d.brand}>
      <form className="card" onSubmit={submit}>
        <h1>
          {preview.invitedBy ?? "Someone"} invited you to {d.serverName}
        </h1>
        <p className="sub">Create your account to join.</p>
        <Field label="Name">
          <Input
            type="text"
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        {pw.fields}
        <ErrorLine message={err} />
        <Submit>Create account</Submit>
        <p className="sub">
          This device will show your household. You can add kids after you sign in.
        </p>
      </form>
    </Frame>
  );
}

/** The page a mailed reset link opens: a new password, then signed in as after a join. */
export function Reset(d: Common & { token: string }) {
  const [gone, setGone] = useState(!/^[A-Za-z0-9_-]{43}$/.test(d.token));
  const [err, setErr] = useState<string>();
  const [result, setResult] = useState<Schemas["SignInResult"]>();
  const pw = useNewPassword();
  if (result) return <WhichHousehold {...d} result={result} />;
  // A link cut short in copying can never work.
  if (gone)
    return (
      <Frame brand={d.brand}>
        <div className="card">
          <h1>This reset link is no longer valid.</h1>
          <p className="sub">Ask for a new one from the sign-in page.</p>
          <a href="/">Sign in</a>
        </div>
      </Frame>
    );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!pw.check()) return;
    try {
      const r = await ok(
        d.api.POST("/auth/password-resets/{token}", {
          params: { path: { token: d.token } },
          body: { password: pw.value, deviceName: deviceName(), platform: "web" },
        }),
      );
      tokens.set(r.token);
      if ((r.households?.length ?? 0) > 1) setResult(r);
      else d.done();
    } catch (x) {
      if (x instanceof ApiError && x.status === 404) return setGone(true);
      setErr(x instanceof ApiError && x.status === 429 ? tooMany(x) : messageOf(x));
    }
  };
  return (
    <Frame brand={d.brand}>
      <form className="card" onSubmit={submit}>
        <h1>Choose a new password</h1>
        <p className="sub">
          For your account on {d.serverName}. Your other devices will be signed out.
        </p>
        {pw.fields}
        <ErrorLine message={err} />
        <Submit>Set Password</Submit>
      </form>
    </Frame>
  );
}
