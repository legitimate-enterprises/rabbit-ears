// The More menu of a details page: what each kind of page holds, as sections of named rows. A
// page supplies the rows each name stands for; a name it does not supply leaves its place, and a
// section with no row is left out, along with the menu when nothing remains.
import { Fragment, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ok, type Schemas } from "@rabbit-ears/core";
import { Icon, Menu, MenuItem, MenuRule } from "@rabbit-ears/web-ui";
import { useWatchTogether, type WatchTogether } from "./together-row";
import { AudienceRows, MenuRow } from "./menu-rows";
import { useSession, type Session } from "../session";

export type MoreKind =
  | "movie"
  | "episode"
  | "video"
  | "song"
  | "show"
  | "season"
  | "album"
  | "artist"
  | "collection"
  | "channel";

export type MoreRow =
  | "startOver"
  | "edition"
  | "skip"
  | "clear"
  | "dismiss"
  | "together"
  | "goShow"
  | "goSeason"
  | "goArtist"
  | "goAlbum"
  | "goChannel"
  | "addPlaylist"
  | "addStation"
  | "for";

export interface MoreFlags {
  adult: boolean;
  /** An item has a resume position, or a collection has progress. */
  started: boolean;
}

const GO: Partial<Record<MoreKind, MoreRow[]>> = {
  episode: ["goShow", "goSeason"],
  season: ["goShow"],
  song: ["goArtist", "goAlbum"],
  album: ["goArtist"],
  video: ["goChannel"],
};
const TOGETHER: MoreKind[] = [
  "movie",
  "episode",
  "video",
  "show",
  "season",
  "channel",
  "collection",
];
const FOR: MoreKind[] = ["movie", "show", "season", "episode", "video", "channel"];
const ITEM: MoreKind[] = ["movie", "episode", "video"];

/**
 * The sections of a More menu, in order: a collection's progress rows while it has progress;
 * Start over and Dismiss while an item is in progress, with a movie's Edition between them, then
 * Watch together; Go to, then Add to playlist and Add to station; For, for an adult. Sections
 * with no row are left out.
 */
export function layout(kind: MoreKind, f: MoreFlags): MoreRow[][] {
  const sections: MoreRow[][] = [
    kind === "collection" && f.started ? ["startOver", "skip", "clear"] : [],
    [
      ...(ITEM.includes(kind) && f.started ? (["startOver"] as const) : []),
      ...(kind === "movie" ? (["edition"] as const) : []),
      ...(ITEM.includes(kind) && f.started ? (["dismiss"] as const) : []),
      ...(TOGETHER.includes(kind) ? (["together"] as const) : []),
    ],
    [...(GO[kind] ?? []), "addPlaylist", "addStation"],
    f.adult && FOR.includes(kind) ? ["for"] : [],
  ];
  return sections.filter((s) => s.length);
}

/**
 * The More button of a page of kind, its menu the sections of layout with the rows names has for
 * each, a rule between sections. between holds rows that follow the Watch together section's
 * place, as the kids' allow lists do. Adding to a playlist or station is for adults.
 */
export function MoreMenu({
  kind,
  started,
  rows,
  between,
}: {
  kind: MoreKind;
  started: boolean;
  rows: Partial<Record<MoreRow, ReactNode>>;
  between?: ReactNode;
}) {
  const adult = useSession().profile.kind === "adult";
  const names = layout(kind, { adult, started });
  const sections = names.map((s) =>
    s
      .filter((n) => adult || (n !== "addPlaylist" && n !== "addStation"))
      .map((n) => [n, rows[n]] as const)
      .filter(([, node]) => node),
  );
  // The allow lists sit after the lead section, before what adds the title elsewhere.
  const at = names.findIndex((s) => s.includes("addPlaylist"));
  sections.splice(Math.max(at, 0), 0, between ? [["between" as MoreRow, between] as const] : []);
  const shown = sections.filter((s) => s.length);
  if (!shown.length) return null;
  return (
    <Menu
      label="More"
      trigger={(t) => (
        <button className="btn s ico" type="button" aria-label="More" title="More" {...t}>
          <Icon name="more" size={16} />
        </button>
      )}
    >
      {shown.map((s, n) => (
        <Fragment key={n}>
          {n ? <MenuRule /> : null}
          {s.map(([name, node]) => (
            <Fragment key={name}>{node}</Fragment>
          ))}
        </Fragment>
      ))}
    </Menu>
  );
}

/** Watch together for the title Play plays, handed to children: a page with no title to play has none. */
export function WithTogether({
  itemId,
  children,
}: {
  itemId: string;
  children: (tg: WatchTogether) => ReactNode;
}) {
  return <>{children(useWatchTogether(itemId))}</>;
}

/**
 * The For rows of a More menu: a heading that is no row, then a radio row per audience, current
 * checked. clearable adds By rating, checked while current is unset, which clears the mark.
 */
export function ForRows({
  itemId,
  current,
  clearable,
}: {
  itemId: string;
  current?: Schemas["Audience"];
  clearable?: boolean;
}) {
  const { api } = useSession();
  const qc = useQueryClient();
  const path = { params: { path: { itemId } } };
  return (
    <>
      <div className="opt lead" role="presentation">
        <Icon name="users" size={16} />
        <span className="grow">For</span>
      </div>
      <AudienceRows
        current={current}
        indent
        onPick={async (audience) => {
          await ok(api.PUT("/items/{itemId}/audience", { ...path, body: { audience } }));
          await qc.invalidateQueries();
        }}
      />
      {clearable ? (
        <MenuRow
          radio
          indent
          checked={current === undefined}
          onSelect={async () => {
            if (current !== undefined) await ok(api.DELETE("/items/{itemId}/audience", path));
            await qc.invalidateQueries();
          }}
        >
          By rating
        </MenuRow>
      ) : null}
    </>
  );
}

/** The household's kids on a manual allow list, and which of them list the item; none for a kid active. */
export async function allowedFor({ api, me, profile }: Session, itemId: string) {
  const kids =
    profile.kind === "adult"
      ? me.profiles.filter((p) => p.kind === "kid" && p.filterMode === "allow_list")
      : [];
  if (!kids.length) return undefined;
  const { profileIds } = await ok(
    api.GET("/items/{itemId}/allowed-for", { params: { path: { itemId } } }),
  );
  return { kids, listed: profileIds };
}

/** Rows for each of those kids, checked while their list holds the item. */
export function AllowedRows({
  itemId,
  allowed,
}: {
  itemId: string;
  allowed: NonNullable<Awaited<ReturnType<typeof allowedFor>>>;
}) {
  const { api } = useSession();
  const qc = useQueryClient();
  return (
    <>
      <div className="cap" role="presentation">
        Allowed for kids on a list
      </div>
      {allowed.kids.map((k) => {
        const on = allowed.listed.includes(k.id);
        const p = { params: { path: { profileId: k.id, itemId } } };
        return (
          <MenuRow
            key={k.id}
            checked={on}
            onSelect={async () => {
              await ok(
                on
                  ? api.DELETE("/profiles/{profileId}/allowed-items/{itemId}", p)
                  : api.PUT("/profiles/{profileId}/allowed-items/{itemId}", p),
              );
              await qc.invalidateQueries();
            }}
          >
            {k.name}
          </MenuRow>
        );
      })}
    </>
  );
}

/** Takes a title out of progress, keeping whether it was watched. */
export function DismissRow({ itemId }: { itemId: string }) {
  const { api, profile } = useSession();
  const qc = useQueryClient();
  return (
    <MenuItem
      onSelect={async () => {
        await ok(
          api.DELETE("/profiles/{profileId}/watch-state/{itemId}/position", {
            params: { path: { profileId: profile.id, itemId } },
          }),
        );
        await qc.invalidateQueries();
      }}
    >
      Dismiss
    </MenuItem>
  );
}
