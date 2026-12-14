// Preferences' Account: Password, PIN, Admin, Leave this household and Delete account, and the
// pages for the password and the PIN.
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError, MIN_PASSWORD, ok } from "@rabbit-ears/core";
import { ErrorLine, Field, Icon, Input, messageOf } from "@rabbit-ears/web-ui";
import { BackLink } from "../components/tile";
import { useSession } from "../session";
import { DeleteAccountButton } from "./delete-account";
import { AskDialog, Heading, Row } from "./ui";

/** A row that opens another page, its chevron decor. */
const Lnk = ({
  title,
  to,
  text,
  reload,
}: {
  title: string;
  to: string;
  text?: string;
  reload?: boolean;
}) => {
  const inner = (
    <>
      <span>
        <b>{title}</b>
        {text ? <span className="sub">{text}</span> : null}
      </span>
      <Icon name="ahead" size={16} />
    </>
  );
  return reload ? (
    <a className="lnk" href={to}>
      {inner}
    </a>
  ) : (
    <Link className="lnk" to={to}>
      {inner}
    </Link>
  );
};

/**
 * An adult only visiting this household leaves it; their own household and things stay. The
 * server signs out a device of the leaving adult's own; any other goes back to Who's watching.
 */
function Leave({ close }: { close: () => void }) {
  const { api, profile, reload } = useSession();
  const navigate = useNavigate();
  return (
    <AskDialog
      title="Leave this household?"
      text="You stay in your own household. Nothing of yours is deleted."
      go="Leave"
      onClose={close}
      act={async () => {
        await ok(
          api.DELETE("/profiles/{profileId}", { params: { path: { profileId: profile.id } } }),
        );
        void navigate("/who");
        await reload();
      }}
    />
  );
}

/** A visiting adult leaves in place of setting a PIN; Admin is the admin's only. */
export function Account() {
  const { me, profile } = useSession();
  const [leaving, setLeaving] = useState(false);
  return (
    <>
      <Heading>Account</Heading>
      <Lnk title="Password" to="/preferences/account/password" />
      {profile.present ? (
        <Row
          title="Leave this household"
          text="You stay in your own household. Nothing of yours is deleted."
        >
          <button className="btn s" type="button" onClick={() => setLeaving(true)}>
            Leave this household…
          </button>
        </Row>
      ) : (
        <Lnk
          title="PIN"
          to="/preferences/account/pin"
          text="Four digits, asked for when anyone switches to you."
        />
      )}
      {me.account.isAdmin ? <Lnk title="Admin" to="/admin/" reload /> : null}
      <Row title="Delete account" text="Removes your account and what is yours from this server.">
        <DeleteAccountButton />
      </Row>
      {leaving ? <Leave close={() => setLeaving(false)} /> : null}
    </>
  );
}

export function Password() {
  const { api, profile } = useSession();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [err, setErr] = useState<string>();
  const [done, setDone] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setDone("");
    // Same rules as choosing one on a join link.
    if (next.length < MIN_PASSWORD) return setErr(`Use at least ${MIN_PASSWORD} characters.`);
    if (next !== again) return setErr("The new passwords do not match.");
    try {
      await ok(api.PUT("/me/password", { body: { currentPassword: current, newPassword: next } }));
      setErr(undefined);
      setCurrent("");
      setNext("");
      setAgain("");
      setDone("Password changed.");
    } catch (x) {
      setErr(
        x instanceof ApiError && x.status === 403 ? "The current password is wrong." : messageOf(x),
      );
    }
  };
  return (
    <>
      <BackLink to="/preferences/account">Account</BackLink>
      <Heading>Change password</Heading>
      <p className="sub">For {profile.name}. Your other devices are signed out.</p>
      <form onSubmit={(e) => void submit(e)}>
        <Field label="Current password">
          <Input
            type="password"
            required
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        </Field>
        <Field label="New password">
          <Input
            type="password"
            required
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
        </Field>
        <Field label="Confirm new password">
          <Input
            type="password"
            required
            autoComplete="new-password"
            value={again}
            onChange={(e) => setAgain(e.target.value)}
          />
        </Field>
        <ErrorLine message={err} />
        <p className="sub" role="status">
          {done}
        </p>
        <div className="end">
          <button className="btn p" type="submit">
            Save
          </button>
        </div>
      </form>
    </>
  );
}

export function Pin() {
  const { api, profile, reload } = useSession();
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string>();
  const path = { params: { path: { profileId: profile.id } } };
  // The page Account that follows is drawn from /me again, which says whether a PIN is set.
  const run = async (p: Promise<unknown>) => {
    try {
      await p;
      void navigate("/preferences/account", { replace: true });
      await reload();
    } catch (x) {
      setErr(messageOf(x));
    }
  };
  return (
    <>
      <BackLink to="/preferences/account">Account</BackLink>
      <Heading>{profile.hasPin ? "Change your PIN" : "Set a PIN"}</Heading>
      <p className="sub">Four digits, asked for when anyone switches to you.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(ok(api.PUT("/profiles/{profileId}/pin", { ...path, body: { pin: code } })));
        }}
      >
        <Field label="PIN">
          <Input
            type="password"
            required
            inputMode="numeric"
            maxLength={4}
            pattern="[0-9]{4}"
            autoComplete="off"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </Field>
        <ErrorLine message={err} />
        <div className="end">
          {profile.hasPin ? (
            <button
              className="btn s"
              type="button"
              onClick={() => void run(ok(api.DELETE("/profiles/{profileId}/pin", path)))}
            >
              Remove PIN
            </button>
          ) : null}
          <button className="btn p" type="submit">
            Save
          </button>
        </div>
      </form>
    </>
  );
}
