// A playlist: its entries as rows that open and reorder, what Play resumes or starts, and for its
// owner the actions that share, rename, set an image for and delete it. Each playlist holds one
// library kind: movies, tv, music or youtube; the server expands containers into the play order.
// Kids own none and only read.
import { Fragment, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { MARK_UNWATCHED, MARK_WATCHED } from "@rabbit-ears/core/copy";
import { ApiError, ok } from "@rabbit-ears/core";
import { watchStates, type WatchState } from "@rabbit-ears/core/data";
import { join, minutes } from "@rabbit-ears/core/format";
import {
  anyStarted,
  count,
  currentRow,
  editable,
  entryStatus,
  listPath,
  rowTitle,
  sharedBy,
} from "@rabbit-ears/core/playlists";
import {
  clearProgress,
  continues,
  getProgress,
  moveProgress,
  startHref,
  type PlaylistProgress,
} from "@rabbit-ears/core/progress";
import type { Rules } from "@rabbit-ears/core/rules";
import { startRun } from "@rabbit-ears/core/shuffle-run";
import { markWatched, watchStatus, type WatchStatus } from "@rabbit-ears/core/watched";
import { ErrorLine, Icon, Menu, MenuItem, MenuRule, toast, messageOf } from "@rabbit-ears/web-ui";
import { AddToPlaylist, AddToStation } from "../components/add-to-playlist";
import { ConfirmDelete, NameDialog } from "../components/dialogs";
import { EntryList, usePlaylistEntries, useEntryEdits } from "../components/entry-list";
import { FavoriteStar } from "../components/favorite-star";
import { ImageMenuItems } from "../components/cover-image";
import { PlaylistCover } from "../components/playlist-tiles";
import { RuleEditor } from "../components/rule-editor";
import { ShareDialog } from "../components/share-dialog";
import { SmartBadge } from "../components/status-marks";
import { BackLink, WatchDot } from "../components/tile";
import { useWatchTogether } from "../components/together-row";
import { playlistWatch } from "../components/entry-list";
import { usePlay } from "../music/play";
import { useSession } from "../session";

const RING = "M12 4a8 8 0 1 0 0 16 8 8 0 1 0 0-16z";
const HALF = "M12 4a8 8 0 0 0 0 16z";

/** A full dot for unwatched, a half one for partial and a ring for watched. */
function WatchIcon({ status }: { status: WatchStatus }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={16}
      height={16}
      aria-hidden="true"
      fill={status === "unwatched" ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={RING} />
      {status === "partial" ? <path d={HALF} fill="currentColor" /> : null}
    </svg>
  );
}

type Dialogs = { open: "share" | "rename" | "delete" } | { open: "rules"; rules: Rules };

export default function PlaylistPage() {
  const playlistId = useParams().id!;
  const session = useSession();
  const { api, profile } = session;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const playSongs = usePlay();
  const path = { profileId: profile.id, playlistId };
  const p = { params: { path } };
  const container = { kind: "playlist", id: playlistId } as const;

  const { data } = useSuspenseQuery({
    queryKey: ["playlist", playlistId],
    queryFn: async () => {
      const pl = await ok(api.GET("/profiles/{profileId}/playlists/{playlistId}", p));
      const [progress, ws] =
        pl.kind === "music"
          ? [undefined, new Map<string, WatchState>()]
          : await Promise.all([
              getProgress(session, container).catch(() => undefined),
              watchStates(session).catch(() => new Map<string, WatchState>()),
            ]);
      return { pl, progress, ws };
    },
    meta: {
      live: ["playlist"],
      watch: (d: { pl: { kind: string; smart?: boolean } }) =>
        d.pl.kind === "music"
          ? undefined
          : d.pl.smart
            ? "aggregate"
            : playlistWatch(qc, playlistId),
    },
  });
  const { pl, ws } = data;
  const { order } = usePlaylistEntries(playlistId);
  const edits = useEntryEdits(playlistId);
  const [dialog, setDialog] = useState<Dialogs>();

  const music = pl.kind === "music";
  const href = `/playlist/${pl.id}`;
  const progress: PlaylistProgress | undefined = continues(data.progress)
    ? data.progress
    : undefined;
  const owner = pl.access === "owner";
  const adult = profile.kind === "adult";
  // The row Play starts: where progress is, else the first.
  const target = Math.max(progress ? currentRow(order, progress) : -1, 0);
  const to = order[target];
  const tg = useWatchTogether(!music && to ? to.itemId : undefined);

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["playlist", playlistId] }),
      qc.invalidateQueries({ queryKey: ["playlists"] }),
    ]);
  const songs = () => order.flatMap((r) => (r.song ? [r.song] : []));
  const start = (i: number, shuffle = false) =>
    playSongs(songs(), i, pl.name, href, { shuffle, playlistId: pl.id });
  const guarded = (run: () => unknown) => async () => {
    try {
      await run();
    } catch (x) {
      toast(messageOf(x));
    }
  };

  const playLabel = progress ? "Resume" : "Play";
  const play = music ? (
    <button className="btn p" type="button" onClick={() => order.length && start(0)}>
      <Icon name="play" size={16} />
      Play
    </button>
  ) : to ? (
    <Link className="btn p" to={startHref(container, to.itemId, target)} onClick={tg.play?.onClick}>
      <Icon name="play" size={16} />
      {tg.play?.label ?? playLabel}
    </Link>
  ) : null;

  const shuffle = music ? (
    <button
      className="btn s ico"
      type="button"
      aria-label="Shuffle"
      title="Shuffle"
      onClick={() => order.length && start(Math.floor(Math.random() * order.length), true)}
    >
      <Icon name="shuffle" size={16} />
    </button>
  ) : order.length ? (
    <button
      className="btn s ico"
      type="button"
      aria-label="Shuffle"
      title="Shuffle"
      onClick={guarded(() => {
        const first = startRun(
          order
            .filter((r) => !r.item?.unavailable && !r.video?.unavailable)
            .map((r) => ({ id: r.itemId, title: rowTitle(r) })),
        );
        if (first) void navigate(first);
      })}
    >
      <Icon name="shuffle" size={16} />
    </button>
  ) : null;

  const status =
    music || pl.unwatchedCount === undefined
      ? undefined
      : watchStatus({
          total: pl.itemCount,
          watched: pl.itemCount - pl.unwatchedCount,
          started: anyStarted(order, ws),
        });
  const watch = status ? (
    <button
      className="btn s mark"
      type="button"
      aria-label={status === "watched" ? MARK_UNWATCHED : MARK_WATCHED}
      title={status === "watched" ? MARK_UNWATCHED : MARK_WATCHED}
      onClick={guarded(async () => {
        await markWatched(session, [pl.id], status !== "watched");
        await Promise.all([refresh(), qc.invalidateQueries({ queryKey: ["statuses"] })]);
      })}
    >
      <WatchIcon status={status} />
    </button>
  ) : null;

  const first = order[0];
  const sections: ReactNode[] = [];
  if (progress)
    sections.push(
      <>
        {first ? (
          <MenuItem
            onSelect={async () => {
              await moveProgress(session, container, {
                index: 0,
                itemId: first.itemId,
                restart: true,
              });
              void navigate(`${startHref(container, first.itemId, 0)}&pos=0`);
            }}
          >
            Start over
          </MenuItem>
        ) : null}
        {progress.itemId ? (
          <MenuItem
            onSelect={async () => {
              await moveProgress(session, container, {
                index: progress.index,
                itemId: progress.itemId!,
                skip: true,
              });
              await refresh();
            }}
          >
            Skip to next
          </MenuItem>
        ) : null}
        <MenuItem
          onSelect={async () => {
            await clearProgress(session, container);
            await refresh();
          }}
        >
          Clear progress
        </MenuItem>
      </>,
    );
  if (!music && to) sections.push(tg.row);
  if (adult)
    sections.push(
      <>
        <AddToPlaylist kind={pl.kind} ids={() => order.map((r) => r.itemId)} as="menu" />
        <AddToStation kind={pl.kind} ids={() => order.map((r) => r.itemId)} as="menu" />
      </>,
    );
  if (owner)
    sections.push(
      <>
        <MenuItem onSelect={() => setDialog({ open: "share" })}>Share</MenuItem>
        {pl.smart ? (
          <MenuItem
            onSelect={async () => {
              const rules = await ok(
                api.GET("/profiles/{profileId}/playlists/{playlistId}/rules", p),
              );
              setDialog({ open: "rules", rules });
            }}
          >
            Edit rules…
          </MenuItem>
        ) : null}
        <MenuItem onSelect={() => setDialog({ open: "rename" })}>Rename</MenuItem>
        <ImageMenuItems
          target={{ playlist: path }}
          playlist={path}
          imageUrl={pl.imageUrl}
          onDone={() => void refresh()}
        />
        <MenuItem onSelect={() => setDialog({ open: "delete" })}>Delete</MenuItem>
      </>,
    );
  const more = sections.length ? (
    <Menu
      label="More"
      trigger={(t) => (
        <button className="btn s ico" type="button" aria-label="More" title="More" {...t}>
          <Icon name="more" size={16} />
        </button>
      )}
    >
      {sections.map((s, n) => (
        <Fragment key={n}>
          {n ? <MenuRule /> : null}
          {s}
        </Fragment>
      ))}
    </Menu>
  ) : null;

  const close = () => setDialog(undefined);
  return (
    <>
      <BackLink to={listPath(pl.kind)}>Playlists</BackLink>
      <div className="detail">
        <PlaylistCover p={pl} cls="sq240" />
        <div className="info">
          <h1 className="big">
            {pl.name}
            {pl.smart ? <SmartBadge /> : null}
          </h1>
          <div className="meta">
            <span>{count(pl)}</span>
            {pl.durationMs ? <span>{minutes(pl.durationMs)}</span> : null}
            {pl.ownerName ? <span>{sharedBy(pl)}</span> : null}
          </div>
          {tg.note}
          <div className="actions crow">
            <div className="lead">
              {play}
              {!music && to ? (
                <span
                  className="span1"
                  title={join(`${target + 1} of ${order.length}`, rowTitle(to))}
                >
                  <b>{`${target + 1} of ${order.length}`}</b>
                  {rowTitle(to) && ` · ${rowTitle(to)}`}
                </span>
              ) : null}
            </div>
            <div className="icons">
              {shuffle}
              {watch}
              <FavoriteStar kind="playlist" id={pl.id} />
              {more}
            </div>
          </div>
          <ErrorLine message={edits.error} />
        </div>
      </div>
      <EntryList
        playlistId={playlistId}
        canEdit={editable(profile, pl)}
        edits={edits}
        on={(e, to, rows) =>
          music
            ? start(
                Math.max(
                  0,
                  rows.findIndex((r) => r.entryId === e.id),
                ),
              )
            : void navigate(to)
        }
        marks={
          music
            ? undefined
            : (e, rows, i, all) => ({
                dot: (
                  <WatchDot
                    status={
                      entryStatus(
                        rows.filter((r) => r.entryId === e.id),
                        ws,
                      ) ?? "watched"
                    }
                  />
                ),
                // A row is numbered when each plays exactly one row, so its number is its place.
                n: all.length === rows.length ? String(i + 1) : undefined,
                current: !!progress && e.id === progress.entryId,
              })
        }
      />
      {dialog?.open === "share" ? (
        <ShareDialog
          playlist={pl}
          onDone={() => {
            close();
            void refresh();
          }}
        />
      ) : null}
      {dialog?.open === "rules" ? (
        <RuleEditor
          heading="Edit rules"
          kind={pl.kind}
          name={pl.name}
          kindChoice="locked"
          rules={dialog.rules}
          save={async (d) => {
            await ok(
              api.PUT("/profiles/{profileId}/playlists/{playlistId}/rules", {
                ...p,
                body: d.rules,
              }),
            );
            if (d.name !== pl.name)
              await ok(
                api.PUT("/profiles/{profileId}/playlists/{playlistId}", {
                  ...p,
                  body: { name: d.name, kind: pl.kind },
                }),
              );
            await refresh();
          }}
          onClose={close}
        />
      ) : null}
      {dialog?.open === "rename" ? (
        <NameDialog
          heading="Rename playlist"
          go="Save"
          value={pl.name}
          act={async (name) => {
            await ok(
              api.PUT("/profiles/{profileId}/playlists/{playlistId}", {
                ...p,
                body: { name, kind: pl.kind },
              }),
            );
            await refresh();
          }}
          onClose={close}
        />
      ) : null}
      {dialog?.open === "delete" ? (
        <ConfirmDelete
          heading={`Delete ${pl.name}?`}
          note="The playlist goes; what it lists stays in your library."
          act={() =>
            ok(api.DELETE("/profiles/{profileId}/playlists/{playlistId}", p)).then(
              async () => {
                await qc.invalidateQueries({ queryKey: ["playlists"] });
                // Stale, not refetched: the page is going, and back must not show it.
                void qc.invalidateQueries({
                  queryKey: ["playlist", playlistId],
                  refetchType: "none",
                });
                void navigate(listPath(pl.kind));
              },
              (x: unknown) => {
                throw x instanceof ApiError && x.status === 409
                  ? new Error(
                      "A station plays this playlist. Delete the station or give it another playlist first.",
                    )
                  : x;
              },
            )
          }
          onClose={close}
        />
      ) : null}
    </>
  );
}
