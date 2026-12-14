// Watch together on a page that plays one title: Watch together opens a lobby, Join joins the
// open one, and a member sees the lobby with Play together and Leave. A member's page follows
// the shared state and opens the player once it plays; going to any other page leaves on this
// device, as Leave does. For a kid, the server lists only those on titles the kid may see.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { ApiError, ok } from "@rabbit-ears/core";
import {
  join,
  mine,
  named,
  people,
  quit,
  type Member,
  type Together,
} from "@rabbit-ears/core/together";
import { Avatar, Icon, MenuItem, messageOf } from "@rabbit-ears/web-ui";
import { useSession } from "../session";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface WatchTogether {
  /** This device is in the open one: the page's Play plays together. */
  member: boolean;
  /** Plays for every member at the shared position; the answer opens the player. */
  playTogether(): void;
  /** The More menu's rows: Watch together, Join, or Leave. */
  rows: ReactNode;
  /** The lobby, or the last failure; empty otherwise. */
  note: ReactNode;
}

/** A member as the lobby draws them: this household's own profiles fill in what an older server omits. */
function MemberAvatar({ m, size }: { m: Member; size: number }) {
  const { me } = useSession();
  const p = me.profiles.find((p) => p.id === m.accountId);
  return (
    <Avatar
      p={{
        id: m.accountId,
        name: m.name,
        color: m.color ?? p?.color,
        avatarUrl: m.avatarUrl ?? p?.avatarUrl,
      }}
      size={size}
    />
  );
}

/** itemId is the title the page plays; undefined offers nothing. */
export function useWatchTogether(itemId: string | undefined): WatchTogether {
  const { api, profile } = useSession();
  const navigate = useNavigate();
  const me = profile.id;
  const [wt, setWt] = useState<Together>();
  const [error, setError] = useState<string>();
  // Bumped by every action; an answer that began before it is dropped.
  const s = useRef({
    wt: undefined as Together | undefined,
    gen: 0,
    gone: false,
    toPlayer: false,
    following: false,
  });
  const member = (w?: Together) => !!w && w.members.some((m) => mine(m, me));

  /** The open one on the title, which this device may be out of. */
  const onTitle = async () =>
    (await ok(api.GET("/watch-together", { params: { query: { itemId: itemId! } } }))).items.find(
      (w) => w.status !== "ended",
    );
  const read = (id: string, after?: number) =>
    ok(
      api.GET("/watch-together/{watchTogetherId}", {
        params: {
          path: { watchTogetherId: id },
          query: { ...(after === undefined ? {} : { after }), waits: true },
        },
      }),
    );

  const apply = (next: Together | undefined) => {
    if (next?.status === "ended") next = undefined;
    s.current.wt = next;
    setWt(next);
    // Another member's play, or joining one that plays, takes this member into the player, as
    // does waiting for everyone, which needs this device's player open.
    if (member(next) && (next!.playing || next!.hold) && !s.current.gone) {
      s.current.toPlayer = true;
      void navigate(`/play/${itemId}`);
      return;
    }
    if (member(next)) void follow();
  };

  /** Lists the title's, or reads the one this device is in; a held read waits for its next change. */
  const poll = async (held = false) => {
    const mineGen = ++s.current.gen;
    try {
      const cur = s.current.wt;
      const next = member(cur)
        ? await read(cur!.id, held ? cur!.version : undefined).catch((e: unknown) => {
            if (e instanceof ApiError && e.status === 404) return undefined;
            throw e;
          })
        : await onTitle();
      if (mineGen === s.current.gen && !s.current.gone) apply(next);
    } catch {
      // Keep what is shown; the next action asks again.
    }
  };

  async function follow() {
    if (s.current.following) return;
    s.current.following = true;
    while (!s.current.gone && member(s.current.wt)) {
      const v = s.current.wt!.version;
      await poll(true);
      if (s.current.wt?.version === v) await sleep(1000);
    }
    s.current.following = false;
  }

  const act = async (f: () => Promise<Together | undefined>) => {
    s.current.gen++;
    try {
      setError(undefined);
      apply(await f());
    } catch (e) {
      setError(messageOf(e));
    }
  };

  useEffect(() => {
    if (!itemId) return;
    const st = s.current;
    st.gone = false;
    void poll();
    return () => {
      st.gone = true;
      // Going anywhere but the player leaves on this device, as Leave does.
      if (!st.toPlayer && member(st.wt)) void quit(api, st.wt!.id, "self", true).catch(() => {});
    };
  }, [itemId]); // eslint-disable-line react-hooks/exhaustive-deps

  const here = member(wt);
  const w = wt;
  let rows: ReactNode = null;
  let note: ReactNode = error ? <p role="alert">{error}</p> : null;
  if (itemId && !w)
    rows = (
      <MenuItem onSelect={() => act(() => ok(api.POST("/watch-together", { body: { itemId } })))}>
        <Icon name="users" size={16} /> Watch together
      </MenuItem>
    );
  else if (itemId && w && !here)
    rows = (
      <MenuItem onSelect={() => act(() => join(api, w.id))}>
        <Icon name="users" size={16} /> Join {w.members[0]?.name ?? ""}
      </MenuItem>
    );
  else if (itemId && w) {
    rows = (
      <MenuItem onSelect={() => act(async () => (await quit(api, w.id, "self"), onTitle()))}>
        Leave
      </MenuItem>
    );
    const who = people(w, me);
    note = (
      <>
        {note}
        <div className="lobby">
          <h3>
            <Icon name="users" size={16} />
            {`Watch Together · ${who.length} here`}
          </h3>
          <div className="ppl">
            {who.map((m) => (
              <span key={`${m.accountId}${m.deviceName}`}>
                <MemberAvatar m={m} size={22} />
                {named(m, me)}
              </span>
            ))}
          </div>
          {!w.started && (
            <p className="hint">The lobby will stay open until someone presses play.</p>
          )}
        </div>
      </>
    );
  }
  return {
    member: here,
    playTogether: () =>
      void act(() =>
        ok(
          api.PUT("/watch-together/{watchTogetherId}/state", {
            params: { path: { watchTogetherId: w!.id }, query: { waits: true } },
            body: { playing: true, positionMs: w!.positionMs },
          }),
        ),
      ),
    rows,
    note,
  };
}
