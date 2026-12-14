// Preferences' Friends: the active adult's friends and friend requests, read again on opening,
// on a return to the window and after every action. A sent request shows only what the sender
// wrote and when, the same whoever holds the email.
import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { WATCH_TOGETHER } from "@rabbit-ears/core/copy";
import { ApiError, ok, paged, type Schemas } from "@rabbit-ears/core";
import { Avatar, Field, Input, Menu, MenuItem, messageOf, toast } from "@rabbit-ears/web-ui";
import { useSession } from "../session";
import { AskDialog, dayOf, Heading } from "./ui";

type Account = Schemas["Account"];

/** How long a friendship has lasted, from whole days since its start at `since`. */
export const friendsFor = (since: string, now = Date.now()) => {
  const days = Math.floor((now - Date.parse(since)) / 86_400_000);
  if (days <= 0) return "Friends today";
  return days < 365 ? `Friends ${days}d` : `Friends ${Math.floor(days / 365)}y`;
};

/** p, with a 404 taken as done: the request or friendship is already gone. */
export const gone = (p: Promise<unknown>) =>
  p.catch((e) => {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  });

const REQUESTS = ["friend-requests"];

/** The requests the active adult has received and sent; read again each time it is asked for. */
export function useFriendRequests(enabled = true) {
  const { api, profile } = useSession();
  return useQuery({
    queryKey: [...REQUESTS, profile.id],
    queryFn: () => ok(api.GET("/friend-requests")),
    staleTime: 0,
    enabled,
  });
}

function Person({
  p,
  sub,
  children,
}: {
  p: Pick<Account, "id" | "name" | "color" | "avatarUrl">;
  sub: string;
  children: ReactNode;
}) {
  return (
    <li>
      <Avatar p={p} size={40} />
      <span>
        <b>{p.name}</b>
        {sub ? <span className="sub">{sub}</span> : null}
      </span>
      <span className="grow" />
      {children}
    </li>
  );
}

function AddFriend({ close, again }: { close: () => void; again: () => void }) {
  const { api } = useSession();
  const [email, setEmail] = useState("");
  const valid = !!email.trim() && /^[^\s@]+@[^\s@]+$/.test(email.trim());
  return (
    <AskDialog
      title="Add Friend"
      go="Send Request"
      onClose={close}
      disabled={!valid}
      act={async () => {
        try {
          await ok(api.POST("/friend-requests", { body: { email: email.trim() } }));
        } catch (x) {
          if (x instanceof ApiError && x.status === 400)
            throw new Error("Enter a valid email address.", { cause: x });
          if (x instanceof ApiError && x.status === 429)
            throw new Error("You've sent a lot of requests today. Try again later.", { cause: x });
          throw x;
        }
        toast("If they're on this server, they'll get your friend request.");
        again();
      }}
    >
      <Field label="Email">
        <Input
          type="email"
          required
          autoComplete="off"
          placeholder="name@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </Field>
      <p className="sub">
        Friends can share playlists and use {WATCH_TOGETHER} with you. They don't join your
        household.
      </p>
    </AskDialog>
  );
}

export default function Friends() {
  const { api } = useSession();
  const qc = useQueryClient();
  const requests = useFriendRequests();
  const friends = useSuspenseQuery({
    queryKey: ["friends"],
    queryFn: () =>
      paged((offset) => ok(api.GET("/friends", { params: { query: { limit: 200, offset } } }))),
    staleTime: 0,
  });
  const reqs = requests.data ?? { incoming: [], outgoing: [] };
  const list = friends.data;
  const [sentOpen, setSentOpen] = useState(false);
  const [removing, setRemoving] = useState<Account>();
  const [adding, setAdding] = useState(false);
  const again = () =>
    void qc.invalidateQueries({
      predicate: (q) => [REQUESTS[0], "friends"].includes(String(q.queryKey[0])),
    });

  // A request answered or sent elsewhere shows on return; an open dialog is left alone.
  useEffect(() => {
    const back = () => !document.querySelector(".scrim") && again();
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  });

  const act = (label: string, cls: string, on: () => Promise<unknown>) => (
    <button
      className={`btn ${cls}`}
      type="button"
      onClick={() =>
        void on().catch((e: unknown) => {
          toast(messageOf(e));
          again();
        })
      }
    >
      {label}
    </button>
  );
  const withdraw = (requestId: string) =>
    gone(ok(api.DELETE("/friend-requests/{requestId}", { params: { path: { requestId } } }))).then(
      again,
    );

  return (
    <>
      <div className="row">
        <Heading>Friends</Heading>
        <button className="btn p" type="button" onClick={() => setAdding(true)}>
          Add Friend
        </button>
      </div>
      <div>
        {reqs.incoming.length ? (
          <section aria-label="Requests">
            <h3>Requests</h3>
            <ul className="members">
              {reqs.incoming.map((q) => (
                <Person
                  key={q.id}
                  p={{
                    id: q.fromProfileId,
                    name: q.fromName,
                    color: q.fromColor,
                    avatarUrl: q.fromAvatarUrl,
                  }}
                  sub="Wants to be friends"
                >
                  {act("Decline", "s", () => withdraw(q.id))}
                  {act("Accept", "p", async () => {
                    try {
                      await ok(
                        api.POST("/friend-requests/{requestId}/accept", {
                          params: { path: { requestId: q.id } },
                        }),
                      );
                    } catch (e) {
                      if (!(e instanceof ApiError) || ![404, 409].includes(e.status)) throw e;
                      if (e.status === 409) toast("This person can no longer be added.");
                    }
                    again();
                  })}
                </Person>
              ))}
            </ul>
          </section>
        ) : null}
        <section aria-label="Friends">
          <h3>Friends</h3>
          {list.length ? (
            <ul className="members">
              {list.map((f) => (
                <li key={f.id}>
                  <Avatar p={f} size={40} />
                  <span className="friend">
                    <span className="line">
                      <b>{f.name}</b>
                      {f.friendsSince ? (
                        <span className="sub">{friendsFor(f.friendsSince)}</span>
                      ) : null}
                    </span>
                    {f.email ? <span className="sub">{f.email}</span> : null}
                  </span>
                  <Menu
                    label="More"
                    trigger={(p) => (
                      <button
                        className="btn s"
                        type="button"
                        aria-label={`More for ${f.name}`}
                        {...p}
                      >
                        …
                      </button>
                    )}
                  >
                    <MenuItem onSelect={() => setRemoving(f)}>Remove Friend</MenuItem>
                  </Menu>
                </li>
              ))}
            </ul>
          ) : (
            <p className="sub">
              No friends yet. Add someone by their email to share playlists and use {WATCH_TOGETHER}
              .
            </p>
          )}
        </section>
        {reqs.outgoing.length ? (
          <details open={sentOpen} onToggle={(e) => setSentOpen(e.currentTarget.open)}>
            <summary>Sent ({reqs.outgoing.length})</summary>
            <ul className="members">
              {reqs.outgoing.map((s) => (
                <li key={s.id}>
                  <span>
                    <b>{s.email}</b>
                    <span className="sub">
                      Sent {dayOf(s.createdAt)} · Expires {dayOf(s.expiresAt)}
                    </span>
                  </span>
                  <span className="grow" />
                  {act("Withdraw", "s", () => withdraw(s.id))}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
      {removing ? (
        <AskDialog
          title={`Remove ${removing.name}?`}
          text="They won't be told. Playlists you've shared stay shared until you stop sharing them."
          go="Remove"
          onClose={() => setRemoving(undefined)}
          act={async () => {
            await gone(
              ok(
                api.DELETE("/friends/{profileId}", {
                  params: { path: { profileId: removing.id } },
                }),
              ),
            );
            again();
          }}
        />
      ) : null}
      {adding ? <AddFriend close={() => setAdding(false)} again={again} /> : null}
    </>
  );
}
