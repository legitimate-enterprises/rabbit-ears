// Everything matching ?q across the libraries, as the active profile sees it.
import type { ReactNode } from "react";
import { useSearchParams } from "react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ok, paged, type Schemas } from "@rabbit-ears/core";
import { clock } from "@rabbit-ears/core/format";
import { toast } from "@rabbit-ears/web-ui";
import {
  AlbumTile,
  ArtistTile,
  ChannelTile,
  PersonTile,
  VideoTile,
} from "../components/browse-tiles";
import { captionOf, Section, Tile, WatchDot } from "../components/tile";
import { useStatuses } from "../hooks/use-statuses";
import { useSession } from "../session";

type Results = Schemas["SearchResult"];

export default function SearchPage() {
  const q = useSearchParams()[0].get("q")?.trim();
  if (!q)
    return (
      <>
        <h1>Search</h1>
        <p className="sub">Type a title or a name.</p>
      </>
    );
  return <Found q={q} />;
}

const Group = ({ label, cls, children }: { label: string; cls: string; children: ReactNode[] }) =>
  children.length ? (
    <Section label={label}>
      <h2 className="sec">{label}</h2>
      <div className={cls}>{children}</div>
    </Section>
  ) : null;

/** Ids of the channels with a video in progress; the channel API has no such count. */
function ChannelGrid({ channels }: { channels: Schemas["YouTubeChannel"][] }) {
  const { api } = useSession();
  const { data: started } = useSuspenseQuery({
    queryKey: ["started-channels"],
    queryFn: async () =>
      new Set(
        (
          await paged((offset) =>
            ok(
              api.GET("/youtube/videos", {
                params: { query: { inProgress: true, limit: 200, offset } },
              }),
            ),
          )
        ).map((v) => v.channelId),
      ),
    meta: { live: ["watch_state", "playback"] },
  });
  return (
    <div className="grid sq">
      {channels.map((c) => (
        <ChannelTile key={c.id} c={c} started={started.has(c.id)} />
      ))}
    </div>
  );
}

function Found({ q }: { q: string }) {
  const { api } = useSession();
  const { data: r } = useSuspenseQuery({
    queryKey: ["search", q],
    queryFn: () => ok(api.GET("/search", { params: { query: { q } } })),
    meta: { live: ["library"] },
  });
  const status = useStatuses([...r.movies, ...r.episodes, ...r.shows]);
  const tile = (i: Results["movies"][number]) => (
    <Tile key={i.id} item={i} caption={captionOf(i)} mark={<WatchDot status={status(i)} />} />
  );
  const music = r.songs.length || r.albums.length || r.artists.length;
  const youtube = r.videos.length || r.channels.length;
  const nothing = !(
    r.movies.length ||
    r.episodes.length ||
    r.shows.length ||
    music ||
    youtube ||
    r.people.length
  );
  return (
    <>
      <div className="titlerow">
        <h1>Search</h1>
        <span className="sub">{`"${q}"`}</span>
      </div>
      {/* Sections run movies, TV, music, YouTube, then people; within one, the most specific kind first. */}
      <Group label="Movies" cls="grid">
        {r.movies.map(tile)}
      </Group>
      <Group label="TV" cls="grid">
        {[...r.episodes, ...r.shows].map(tile)}
      </Group>
      {music ? (
        <Section label="Music">
          <h2 className="sec">Music</h2>
          {r.songs.length ? <Songs songs={r.songs} /> : null}
          <div className="grid sq">
            {r.albums.map((a) => (
              <AlbumTile key={a.id} a={a} caption={a.artistName} />
            ))}
            {r.artists.map((a) => (
              <ArtistTile key={a.id} a={a} />
            ))}
          </div>
        </Section>
      ) : null}
      {youtube ? (
        <Section label="YouTube">
          <h2 className="sec">YouTube</h2>
          <div className="grid vids">
            {r.videos.map((v) => (
              <VideoTile key={v.id} v={v} withChannel />
            ))}
          </div>
          <ChannelGrid channels={r.channels} />
        </Section>
      ) : null}
      <Group label="People" cls="strip">
        {r.people.map((p) => (
          <PersonTile key={p.id} p={p} />
        ))}
      </Group>
      {nothing ? <p className="sub">{`Nothing matches "${q}".`}</p> : null}
    </>
  );
}

function Songs({ songs }: { songs: Schemas["MusicSong"][] }) {
  return (
    <ol className="tracks">
      {songs.map((s) => (
        <li key={s.id} className="qrow" data-id={s.id}>
          <button
            type="button"
            className="tr"
            // shortcut: the music engine is ported with the music batch; wire its play(songs, index, "Search", href) here.
            onClick={() => toast("Music playback is not ported yet.")}
          >
            <b>
              {s.title}
              <span className="sub">{`${s.artistName} · ${s.albumTitle}`}</span>
            </b>
            <span className="t">{s.durationMs ? clock(s.durationMs / 1000) : ""}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}
