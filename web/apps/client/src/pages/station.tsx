// A station: what it is and what is on, today's schedule, and for its owner the playlist it
// plays. The server decides the order and what is on; this shows onAir as given.
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useInfiniteQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { ok, paged, type Schemas } from "@rabbit-ears/core";
import { KIND, minutes, VIS } from "@rabbit-ears/core/format";
import { caption, clockAt, localDate, programTitle } from "@rabbit-ears/core/stations";
import { Dialog, ErrorLine, Icon, messageOf, toast } from "@rabbit-ears/web-ui";
import { EntryList, useEntryEdits } from "../components/entry-list";
import { RuleEditor } from "../components/rule-editor";
import { StationArt } from "../components/station-tile";
import { useReschedule } from "../components/station-dialogs";
import { ImageButtons } from "../components/station-image";
import { BackLink, Section } from "../components/tile";
import { useSession } from "../session";

type Playlist = Schemas["Playlist"];

/** Whether the profile adds, removes and reorders the playlist's entries; a smart one's follow its rules. */
const editable = (adult: boolean, p: Playlist) => adult && p.access !== "read" && !p.smart;

type Program = Schemas["StationProgram"];

/** Programs by start, the one on now marked. */
function Programs({ programs, on }: { programs: Program[]; on?: Program }) {
  return (
    <ol className="sched">
      {programs.map((p) => {
        const current = !!on && p.startsAt === on.startsAt && p.itemId === on.itemId;
        return (
          <li key={`${p.startsAt}-${p.itemId}`} aria-current={current ? "true" : undefined}>
            <span className="when">{clockAt(p.startsAt)}</span>
            <b>{programTitle(p)}</b>
            {current ? <span className="tag on">On now</span> : null}
            <span className="t">{minutes(p.durationMs)}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** A music station's day is hundreds of songs: from now, a page at a time; Show more reads the next. */
function SongSchedule({ stationId, on }: { stationId: string; on?: Program }) {
  const { api } = useSession();
  // Not suspended: a first render that suspends loses its state, and so the instant.
  const [since] = useState(() => new Date().toISOString());
  const q = useInfiniteQuery({
    queryKey: ["station", stationId, "schedule", since],
    queryFn: ({ pageParam }) =>
      ok(
        api.GET("/stations/{stationId}/schedule", {
          params: {
            path: { stationId },
            query: { date: localDate(), since, limit: 100, offset: pageParam },
          },
        }),
      ),
    initialPageParam: 0,
    getNextPageParam: (p) => p.nextOffset,
    meta: { live: ["station", "playlist"] },
  });
  if (!q.data)
    return q.error ? <ErrorLine message={messageOf(q.error)} /> : <p className="sub">Loading</p>;
  const programs = q.data.pages.flatMap((p) => p.items);
  if (!programs.length) return <p className="sub">Nothing scheduled today.</p>;
  return (
    <>
      <Programs programs={programs} on={on} />
      <button
        type="button"
        className="btn s more"
        hidden={!q.hasNextPage}
        // Disabled while a page is read, so a second click cannot ask for the same offset.
        disabled={q.isFetching}
        onClick={() => void q.fetchNextPage()}
      >
        Show more
      </button>
    </>
  );
}

/** The station's playlist, as a playlist's entries are listed; each edit runs changed. */
function Contents({
  playlistId,
  editable,
  changed,
}: {
  playlistId: string;
  editable: boolean;
  changed: () => void;
}) {
  const navigate = useNavigate();
  const edits = useEntryEdits(playlistId, changed);
  return (
    <>
      <ErrorLine message={edits.error} />
      <EntryList
        playlistId={playlistId}
        canEdit={editable}
        edits={edits}
        on={(_e, href) => href && void navigate(href)}
      />
    </>
  );
}

export default function StationPage() {
  const stationId = useParams().id!;
  const { api, profile } = useSession();
  const qc = useQueryClient();
  const { ask, dialog } = useReschedule();
  const [rules, setRules] = useState<{ current?: Schemas["SmartRules"] }>();
  const [confirm, setConfirm] = useState(false);
  const { data } = useSuspenseQuery({
    queryKey: ["station", stationId],
    queryFn: async () => {
      const path = { params: { path: { stationId } } };
      const s = await ok(api.GET("/stations/{stationId}", path));
      // A music station's day is read from now, a page at a time, by SongSchedule.
      const programs =
        s.kind === "music"
          ? []
          : await paged((offset) =>
              ok(
                api.GET("/stations/{stationId}/schedule", {
                  params: { path: { stationId }, query: { date: localDate(), limit: 200, offset } },
                }),
              ),
            );
      // Only the owner reads the station's playlist: it lives under their profile, theirs or
      // shared with them, and they edit it as that playlist allows.
      const playlist = s.mine
        ? await ok(
            api.GET("/profiles/{profileId}/playlists/{playlistId}", {
              params: { path: { profileId: profile.id, playlistId: s.playlistId } },
            }),
          )
        : undefined;
      return { s, programs, playlist };
    },
    meta: { live: ["station", "playlist"] },
  });
  const { s, programs, playlist: pl } = data;
  const refresh = () => qc.invalidateQueries({ queryKey: ["station", stationId] });
  const own = { params: { path: { profileId: profile.id, playlistId: s.playlistId } } };
  const music = s.kind === "music";
  const on = s.onAir.now;
  const changed = () => ask(s.id, () => void refresh());

  const editRules = async () => {
    try {
      setRules({
        current: await ok(api.GET("/profiles/{profileId}/playlists/{playlistId}/rules", own)),
      });
    } catch (x) {
      toast(messageOf(x));
    }
  };

  return (
    <>
      <BackLink to={`/${s.kind}?view=stations`}>Stations</BackLink>
      <div className="detail">
        <StationArt s={s} cls={music ? "sq240" : "st320"} />
        <div className="info">
          <h1 className="big">{s.name}</h1>
          <div className="meta">
            <span>{`${KIND[s.kind]} station`}</span>
            <span className="tag">{s.rating ?? "None"}</span>
            <span>{VIS[s.visibility]}</span>
          </div>
          <div className="actions">
            <Link className="btn p" to={`/tune/${s.id}`}>
              <Icon name="play" size={16} />
              Tune in
            </Link>
            {s.mine ? (
              <Link className="btn s" to={`/station-edit/${s.id}`}>
                Edit station
              </Link>
            ) : null}
            {pl?.access === "owner" ? (
              s.smart ? (
                <button className="btn s" type="button" onClick={() => void editRules()}>
                  Edit rules…
                </button>
              ) : (
                <button className="btn s" type="button" onClick={() => setConfirm(true)}>
                  Use rules…
                </button>
              )
            ) : null}
            {s.mine ? (
              <ImageButtons
                target={{ station: { stationId } }}
                playlist={{ profileId: profile.id, playlistId: s.playlistId }}
                imageUrl={s.imageUrl}
                done={() => void refresh()}
              />
            ) : null}
          </div>
          <p className="sub">{caption(s).join(" · ")}</p>
        </div>
      </div>
      <Section label="Today">
        <h2 className="sec">Today</h2>
        {music ? (
          <SongSchedule stationId={stationId} on={on} />
        ) : programs.length ? (
          <Programs programs={programs} on={on} />
        ) : (
          <p className="sub">Nothing scheduled today.</p>
        )}
      </Section>
      {pl ? (
        <Section label="Contents">
          <h2 className="sec">Contents</h2>
          <Contents
            playlistId={s.playlistId}
            editable={editable(profile.kind === "adult", pl)}
            changed={changed}
          />
        </Section>
      ) : null}
      {confirm ? (
        <Dialog title="Use rules?" onClose={() => setConfirm(false)}>
          <p className="sub">Replaces this station’s titles with those the rules match.</p>
          <div className="end">
            <button className="btn s" type="button" onClick={() => setConfirm(false)}>
              Cancel
            </button>
            <button
              className="btn p"
              type="button"
              onClick={() => (setConfirm(false), setRules({}))}
            >
              Continue
            </button>
          </div>
        </Dialog>
      ) : null}
      {rules ? (
        <RuleEditor
          heading="Station rules"
          kind={s.kind}
          rules={rules.current}
          onClose={() => setRules(undefined)}
          save={async (d) => {
            await ok(
              api.PUT("/profiles/{profileId}/playlists/{playlistId}/rules", {
                ...own,
                body: d.rules,
              }),
            );
            ask(s.id, () => void refresh());
          }}
        />
      ) : null}
      {dialog}
    </>
  );
}
