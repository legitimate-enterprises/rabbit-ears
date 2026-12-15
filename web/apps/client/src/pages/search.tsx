// Everything matching ?q across the libraries, as the active profile sees it.
import type { ReactNode } from "react";
import { useSearchParams } from "react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ok, paged, type Schemas } from "@rabbit-ears/core";
import { PersonTile } from "../components/browse-tiles";
import { ChannelTile, VideoTile } from "../components/youtube-parts";
import { AlbumTile, ArtistTile } from "../music/tiles";
import { captionOf, Section, Tile, WatchDot } from "../components/tile";
import { useStatuses } from "../hooks/use-statuses";
import { SongRow } from "../music/rows";
import { usePlay } from "../music/play";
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
    // Whether a channel has a video in progress derives from all of them.
    meta: { watch: () => "aggregate" },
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
        <span className="sub">{`“${q}”`}</span>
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
          {r.songs.length ? <Songs songs={r.songs} q={q} /> : null}
          <div className="grid sq">
            {r.albums.map((a) => (
              <AlbumTile key={a.id} album={a} caption={a.artistName} />
            ))}
            {r.artists.map((a) => (
              <ArtistTile key={a.id} artist={a} />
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
      {nothing ? <p className="sub">{`Nothing matches “${q}”.`}</p> : null}
    </>
  );
}

function Songs({ songs, q }: { songs: Schemas["MusicSong"][]; q: string }) {
  const play = usePlay();
  const href = `/search?q=${encodeURIComponent(q)}`;
  return (
    <ol className="tracks">
      {songs.map((s, i) => (
        <SongRow
          key={s.id}
          id={s.id}
          title={s.title}
          sub={`${s.artistName} · ${s.albumTitle}`}
          ms={s.durationMs}
          onPlay={() => play(songs, i, "Search", href)}
        />
      ))}
    </ol>
  );
}
