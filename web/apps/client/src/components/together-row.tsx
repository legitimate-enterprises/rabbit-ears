// Watch together on a details page: the More menu's row opens a lobby (Watch together), joins
// the open one (Join), or leaves it (Leave); a member sees the lobby under the format line and
// Play becomes Play together. A member's page follows the shared state and opens the player once
// it plays or everyone is waited for; going to any other page leaves on this device, as Leave
// does. For a kid, the server lists only those on titles the kid may see.
import "@rabbit-ears/web-ui/together.css";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { PLAY_TOGETHER, WATCH_TOGETHER } from "@rabbit-ears/core/copy";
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
import { Avatar, Icon } from "@rabbit-ears/web-ui";
import { useLiveEvents } from "../live";
import { useSession } from "../session";

const isMember = (wt: Together, me: string) => wt.members.some((m) => mine(m, me));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A member's picture. make screenshots runs this client against a released server, which before
 * 0.50.0 sends no member color or avatarUrl; the household's own profiles fill them in there.
 */
export function MemberAvatar({ m, size }: { m: Member; size: number }) {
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

export interface WatchTogether {
  /** Whether this device is in the title's open one. */
  inside: boolean;
  /** While inside, what Play becomes: its label and its click, which plays for every member. */
  play?: { label: string; onClick(e: MouseEvent): void };
  /** The More menu's row. */
  row: ReactNode;
  /** The lobby, or why an action failed; drawn under the format line. */
  note: ReactNode;
}

/** Watch together on the details page of itemId: the title Play plays; undefined offers nothing. */
export function useWatchTogether(itemId: string | undefined): WatchTogether {
  const { api, profile } = useSession();
  const me = profile.id;
  const navigate = useNavigate();
  const [wt, setWt] = useState<Together>();
  const [error, setError] = useState<string>();
  const s = useRef({
    wt: undefined as Together | undefined,
    key: "",
    gen: 0,
    gone: false,
    following: false,
  });

  /** The open one on the title, which this device may be out of. */
  const onTitle = async () =>
    (await ok(api.GET("/watch-together", { params: { query: { itemId } } }))).items.find(
      (w) => w.status !== "ended",
    );
  const held = (w: Together, after?: number) =>
    ok(
      api.GET("/watch-together/{watchTogetherId}", {
        params: {
          path: { watchTogetherId: w.id },
          query: { ...(after === undefined ? {} : { afterVersion: after }), waits: true },
        },
      }),
    ).catch((e: unknown) => {
      if (e instanceof ApiError && e.status === 404) return undefined;
      throw e;
    });

  const set = (next: Together | undefined) => {
    if (next?.status === "ended") next = undefined;
    const st = s.current;
    if (st.gone) return;
    // A redraw of who is in it clears what a failed action said.
    const key = next
      ? `${next.id}:${next.started}:${next.members.map((m) => `${m.accountId}${m.deviceName}${m.thisDevice}`).join()}`
      : "";
    if (key !== st.key) setError(undefined);
    st.key = key;
    st.wt = next;
    setWt(next);
    const member = !!next && isMember(next, me);
    // Another member's play, or joining one that plays, takes this member into the player, as
    // does waiting for everyone, which needs this device's player open.
    if (member && (next!.playing || next!.hold)) {
      st.gone = true;
      void navigate(`/play/${itemId}`);
      return;
    }
    if (member) void follow();
  };
  /** Lists the title's, or reads the one this device is in; a held read waits for its next change. */
  const poll = async (wait = false) => {
    const st = s.current;
    const mine = ++st.gen;
    try {
      const w = st.wt;
      const next =
        w && isMember(w, me) ? await held(w, wait ? w.version : undefined) : await onTitle();
      if (mine === st.gen) set(next);
    } catch {
      // Keep what is shown; the next live event asks again.
    }
  };
  const follow = async () => {
    const st = s.current;
    if (st.following) return;
    st.following = true;
    while (!st.gone && st.wt && isMember(st.wt, me)) {
      const v = st.wt.version;
      await poll(true);
      if (st.wt?.version === v) await sleep(1000);
    }
    st.following = false;
  };
  const act = async (f: () => Promise<Together | undefined>) => {
    s.current.gen++;
    try {
      set(await f());
    } catch (e) {
      setError((e as Error).message);
    }
  };

  useEffect(() => {
    if (!itemId) return;
    const st = s.current;
    st.gone = false;
    void poll();
    return () => {
      st.gone = true;
      st.gen++;
      // Going anywhere but the player leaves on this device, as Leave does.
      const w = st.wt;
      if (w && isMember(w, me) && !(w.playing || w.hold))
        void quit(api, w.id, "self", true).catch(() => {});
      st.wt = undefined;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one lifetime per title
  }, [api, itemId, me]);
  // A change on the server, or a resync, is read again; a member's held read already follows it.
  useLiveEvents((events) => {
    const w = s.current.wt;
    if (!itemId || (w && isMember(w, me))) return;
    if (!events.length || events.some((e) => e.kind === "watch_together")) void poll();
  });

  const member = !!wt && isMember(wt, me);
  const button = (cls: string, text: string, onClick: () => void, withIcon = true) => (
    <div role="presentation">
      <span className="tg">
        <button type="button" className={`btn ${cls}`} role="menuitem" onClick={onClick}>
          {withIcon ? <Icon name="users" size={16} /> : null}
          {text}
        </button>
      </span>
    </div>
  );
  const row = !wt
    ? button("s", WATCH_TOGETHER, () => {
        void act(() => ok(api.POST("/watch-together", { body: { itemId: itemId! } })));
      })
    : !member
      ? button("join", `Join ${wt.members[0]?.name ?? ""}`, () => {
          void act(() => join(api, wt.id));
        })
      : button(
          "s",
          "Leave",
          () => void act(async () => (await quit(api, wt.id, "self"), onTitle())),
          false,
        );
  const who = wt ? people(wt, me) : [];
  if (!itemId) return { inside: false, row: null, note: null };
  return {
    inside: member,
    play: member
      ? {
          label: PLAY_TOGETHER,
          onClick: (e) => {
            e.preventDefault();
            // A play for every member at the shared position; its answer opens the player.
            void act(() =>
              ok(
                api.PUT("/watch-together/{watchTogetherId}/state", {
                  params: { path: { watchTogetherId: wt.id }, query: { waits: true } },
                  body: { playing: true, positionMs: wt.positionMs },
                }),
              ),
            );
          },
        }
      : undefined,
    row,
    note: (
      <div className="tgnote">
        {error ? (
          <p role="alert">{error}</p>
        ) : member ? (
          <div className="lobby">
            <h3>
              <Icon name="users" size={16} />
              {`${WATCH_TOGETHER} · ${who.length} here`}
            </h3>
            <div className="ppl">
              {who.map((m) => (
                <span key={`${m.accountId}${m.deviceName}`}>
                  <MemberAvatar m={m} size={22} />
                  {named(m, me)}
                </span>
              ))}
            </div>
            {!wt.started ? (
              <p className="hint">The lobby will stay open until someone presses play.</p>
            ) : null}
          </div>
        ) : null}
      </div>
    ),
  };
}
