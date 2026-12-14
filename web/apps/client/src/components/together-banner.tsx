// The banner over every page with the top bar that offers the newest open Watch together this
// device is not in. It asks again on watch_together live events and on an empty batch; a locked
// device hears none.
import "@rabbit-ears/web-ui/together.css";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { WATCH_TOGETHER } from "@rabbit-ears/core/copy";
import { ok } from "@rabbit-ears/core";
import { join, listed, people, type Together } from "@rabbit-ears/core/together";
import { toast } from "@rabbit-ears/web-ui";
import { useLiveEvents } from "../live";
import { useSession } from "../session";
import { MemberAvatar } from "./together-row";

/** Hidden on this device until the page loads again. */
const dismissed = new Set<string>();

export function TogetherBanner() {
  const { api, profile, me } = useSession();
  const navigate = useNavigate();
  const [wt, setWt] = useState<Together>();
  const asked = useRef(0);
  const refresh = async () => {
    const mine = ++asked.current;
    const p = await ok(api.GET("/watch-together")).catch(() => undefined);
    if (mine !== asked.current) return;
    setWt(
      p?.items.find(
        (w) => w.status !== "ended" && !w.members.some((m) => m.thisDevice) && !dismissed.has(w.id),
      ),
    );
  };
  useEffect(() => {
    const ask = asked;
    if (!me.locked) void refresh();
    return () => void ask.current++;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- asks again as the profile changes
  }, [api, profile.id, me.locked]);
  useLiveEvents((events) => {
    if (!events.length || events.some((e) => e.kind === "watch_together")) void refresh();
  });
  const accept = async (w: Together) => {
    setWt(undefined);
    try {
      await join(api, w.id);
      // Its details take the new member into the player when it already plays.
      void navigate(`/${w.kind}/${w.itemId}`);
    } catch (e) {
      toast((e as Error).message);
    }
    void refresh();
  };
  const who = wt ? people(wt, profile.id) : [];
  return (
    <div className="wtban" role="status" hidden={!wt}>
      {wt ? (
        <>
          <span className="avs">
            {who.slice(0, 3).map((m) => (
              <MemberAvatar key={m.accountId + m.deviceName} m={m} size={28} />
            ))}
          </span>
          <p>
            {listed(who.map((m) => m.name))}
            {who.length > 1 ? " are" : " is"}
            {` in a ${WATCH_TOGETHER} for `}
            <b>{wt.title}</b>.
          </p>
          <button type="button" className="btn p" onClick={() => void accept(wt)}>
            Join
          </button>
          <button
            type="button"
            className="btn s"
            onClick={() => (dismissed.add(wt.id), void refresh())}
          >
            Dismiss
          </button>
        </>
      ) : null}
    </div>
  );
}
