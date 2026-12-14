// The player's route: reads what plays, asks first when the title plays on another device of the
// profile, starts the session, then hands it to the player. Every visit, Next included, is a new
// session.
import { useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { WATCH_TOGETHER } from "@rabbit-ears/core/copy";
import { ApiError, ok, type Schemas } from "@rabbit-ears/core";
import { showOf, upNext, type Item } from "@rabbit-ears/core/data";
import { clock } from "@rabbit-ears/core/format";
import { containerLine, startHref, type Container } from "@rabbit-ears/core/progress";
import { findTogether } from "@rabbit-ears/core/together";
import { Dialog } from "@rabbit-ears/web-ui";
import { elsewhere, moveHere, type Handoff, type Session } from "../player/handoff";
import { useLifetime } from "../player/lifetime";
import { Playback } from "../player/playback";
import {
  CannotPlay,
  cannotPlayMessage,
  Player,
  playerSnapshot,
  type Prepared,
} from "../player/player";
import { runNext } from "@rabbit-ears/core/shuffle-run";
import { useSession } from "../session";

export default function PlayPage() {
  const id = useParams().id!;
  const location = useLocation();
  return <PlayScreen key={location.key} itemId={id} query={new URLSearchParams(location.search)} />;
}

type State =
  | { ask: Session; done: (h?: Handoff) => void }
  | { ready: Prepared }
  | { failed: string }
  | { error: unknown };

function PlayScreen({ itemId, query }: { itemId: string; query: URLSearchParams }) {
  const session = useSession();
  const { api, profile } = session;
  const navigate = useNavigate();
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<State>();

  useLifetime(() => {
    let left = false;
    let prepared: Prepared | undefined;
    const run = async () => {
      // A YouTube video is not a catalog item, so its own endpoint names it.
      let item: Item | undefined;
      let clip: Schemas["YouTubeVideo"] | undefined;
      try {
        item = await ok(api.GET("/items/{itemId}", { params: { path: { itemId } } }));
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 404) throw e;
        clip = await ok(
          api.GET("/youtube/videos/{videoId}", { params: { path: { videoId: itemId } } }),
        );
      }
      const together = () => findTogether(api, itemId, profile.id).catch(() => undefined);
      let tg = await together();
      // A title still playing on another device of the profile is asked about first.
      let movedAt: number | undefined;
      const there = tg || query.has("pos") ? undefined : await elsewhere(api, itemId);
      if (there) {
        const pick = await new Promise<Handoff | undefined>((done) =>
          setState({ ask: there, done }),
        );
        if (left) return;
        setState(undefined);
        if (!pick) {
          if (history.length > 1) history.back();
          else void navigate("/");
          return;
        }
        if (pick === "move") movedAt = (await moveHere(api, there)).positionMs;
        else {
          await ok(api.POST("/watch-together", { body: { itemId, fromSessionId: there.id } }));
          tg = await together();
        }
      }
      const files = (await ok(api.GET("/media-files", { params: { query: { itemId } } }))).items;
      const show = item?.kind === "episode" ? await showOf(session, item) : undefined;
      const playlistId = query.get("playlist") || undefined;
      const collectionId = query.get("collection") || undefined;
      const n = Number(query.get("n"));
      const [cur] = playlistId
        ? await ok(
            api.GET("/profiles/{profileId}/playlists/{playlistId}/play-order", {
              params: {
                path: { profileId: profile.id, playlistId },
                query: { limit: 1, offset: n },
              },
            }),
          ).then(
            (p) => p.items,
            () => [],
          )
        : [];
      const row = cur?.itemId === itemId ? cur : undefined;
      // A shuffle's run decides what follows, else the server; a Watch together has nothing next.
      const fromRun = runNext(itemId, query);
      const up =
        tg || fromRun !== null
          ? undefined
          : await upNext(session, itemId, { playlistId, index: n, collectionId }).catch(
              () => undefined,
            );
      const container: Container | undefined = playlistId
        ? { kind: "playlist", id: playlistId }
        : collectionId
          ? { kind: "collection", id: collectionId }
          : undefined;
      const next = tg
        ? undefined
        : fromRun !== null
          ? fromRun
          : up && {
              href:
                up.index !== undefined && playlistId
                  ? startHref({ kind: "playlist", id: playlistId }, up.itemId, up.index)
                  : up.collectionId
                    ? startHref({ kind: "collection", id: up.collectionId }, up.itemId)
                    : `/play/${up.itemId}`,
              title: up.title,
              line:
                container && (await containerLine(session, container, up).catch(() => undefined)),
            };
      const audioTrackId = query.get("audio") ?? undefined;
      // A Watch together always plays the default edition.
      const editionId = tg ? undefined : (row?.editionId ?? (query.get("edition") || undefined));
      const pb: Playback = new Playback(api, {
        profileId: profile.id,
        itemId,
        editionId,
        positionMs: query.has("pos") ? Number(query.get("pos")) : tg ? tg.positionMs : movedAt,
        audioTrackId,
        playlistId,
        index: playlistId ? n : undefined,
        collectionId,
        snapshot: () => playerSnapshot(pb, video),
      });
      try {
        await pb.start();
      } catch (e) {
        if (!left) setState({ failed: cannotPlayMessage(e) });
        return;
      }
      // Leaving while the session started ends it, which would otherwise hold a transcode slot.
      if (left) return void pb.end().catch(() => {});
      prepared = {
        pb,
        itemId,
        item,
        clip,
        show,
        row,
        files,
        tg,
        next,
        audioTrackId,
        editionId,
        playlistId,
        index: playlistId ? n : undefined,
        collectionId,
      };
      setState({ ready: prepared });
    };
    run().catch((error: unknown) => !left && setState({ error }));
    return () => {
      left = true;
      // A player that never opened leaves its session to this.
      if (prepared && !prepared.claimed) void prepared.pb.end().catch(() => {});
    };
  });

  if (!state) return null;
  if ("error" in state) throw state.error;
  if ("failed" in state) return <CannotPlay message={state.failed} />;
  if ("ready" in state) return <Player p={state.ready} video={video} />;
  const s = state.ask;
  const choice = (label: string, v?: Handoff) => (
    <button type="button" className="btn s wide" onClick={() => state.done(v)}>
      {label}
    </button>
  );
  return (
    <Dialog
      title={`Playing on ${s.deviceName} at ${clock(s.positionMs / 1000)}`}
      onClose={() => state.done(undefined)}
    >
      <div className="choices">
        {choice("Move here", "move")}
        {choice(WATCH_TOGETHER, "together")}
        {choice("Cancel")}
      </div>
    </Dialog>
  );
}
