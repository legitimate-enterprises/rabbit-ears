// Delete account: what it takes with it, asked before the password.
import { useState, type FormEvent } from "react";
import { ApiError, ok, type Schemas } from "@rabbit-ears/core";
import { Dialog, ErrorLine, Field, Input, messageOf, toast } from "@rabbit-ears/web-ui";
import { useSession } from "../session";

/** "Mia", "Mia and Leo", "Mia, Leo and Ada". */
const joined = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** What the confirmation says deleting the account takes with it. */
export function deletionText(d: Schemas["AccountDeletion"]): string {
  if (d.outcome === "refused" && d.extensionNames?.length)
    return `${joined(d.extensionNames)} ${d.extensionNames.length > 1 ? "act" : "acts"} as your account, so it stays until you remove ${d.extensionNames.length > 1 ? "them" : "it"} in the admin console.`;
  if (d.outcome === "refused")
    return "You are the server’s only admin, so your account stays until you make another account an admin in the admin console.";
  const what =
    "This deletes your account for good, with your watch history, your playlists and the stations that play them, and your stations, and signs out every device signed in as you. It cannot be undone.";
  if (d.outcome === "transfer")
    return `${what} The household stays, with its kids, and ${d.newOwnerName} becomes its owner.`;
  if (d.outcome === "household")
    return `${what} You are the household’s only adult, so the household goes too${
      d.kidNames.length ? `, with ${joined(d.kidNames)} and everything of theirs` : ""
    }.`;
  return `${what} The household stays as it is.`;
}

function deletionError(x: unknown) {
  if (!(x instanceof ApiError)) return messageOf(x);
  if (x.status === 403) return "The password is wrong.";
  if (x.status === 429) return "Too many tries. Wait a few minutes and try again.";
  return x.message;
}

function Confirm({ plan, close }: { plan: Schemas["AccountDeletion"]; close: () => void }) {
  const { api, signOut } = useSession();
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<string>();
  const text = <p className="sub">{deletionText(plan)}</p>;
  if (plan.outcome === "refused")
    return (
      <Dialog title="Delete your account?" onClose={close}>
        {text}
        <div className="end">
          <button className="btn p" type="button" onClick={close}>
            OK
          </button>
        </div>
      </Dialog>
    );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await ok(api.POST("/me/deletion", { body: { password } }));
      close();
      signOut();
    } catch (x) {
      setErr(deletionError(x));
    }
  };
  return (
    <Dialog title="Delete your account?" onClose={close}>
      <form onSubmit={(e) => void submit(e)}>
        {text}
        <Field label="Password">
          <Input
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <ErrorLine message={err} />
        <div className="end">
          <button className="btn s" type="button" onClick={close}>
            Cancel
          </button>
          <button className="btn p danger" type="submit">
            Delete account
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** The trigger for Delete account, with the adult's own account settings. */
export function DeleteAccountButton() {
  const { api } = useSession();
  const [plan, setPlan] = useState<Schemas["AccountDeletion"]>();
  const open = async () => {
    try {
      setPlan(await ok(api.GET("/me/deletion")));
    } catch (x) {
      toast(messageOf(x));
    }
  };
  return (
    <>
      <button className="btn s danger" type="button" onClick={() => void open()}>
        Delete account…
      </button>
      {plan ? <Confirm plan={plan} close={() => setPlan(undefined)} /> : null}
    </>
  );
}
