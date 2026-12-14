// The panes that set one thing at a time: Browsing, Playback, This browser, What's new.
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CONTINUE_WATCHING, NEXT_UP } from "@rabbit-ears/core/copy";
import { ok, type Schemas } from "@rabbit-ears/core";
import { day } from "@rabbit-ears/core/changelog";
import { Icon, webChangelog } from "@rabbit-ears/web-ui";
import { remember, remembered } from "../device";
import { useSession, type Me } from "../session";
import { usePrefs } from "./context";
import { Heading, Row, Switch } from "./ui";

type HomeRow = Schemas["HomeRowSetting"];

const HOME_ROWS: Record<HomeRow["kind"], string> = {
  next_up: NEXT_UP,
  on_now: "On now",
  occasion: "Occasions",
  recently_added: "Recently added",
  new_videos: "New from your channels",
};

/**
 * Home's rows after Resume, which is always first: each shown or not, and moved up or down. Each
 * change saves at once and redraws the list in place, focus staying on the control used, or on
 * the row's other move when that one reaches an end.
 */
function HomeRows() {
  const { api, profile } = useSession();
  const { fail } = usePrefs();
  const qc = useQueryClient();
  const [rows, setRows] = useState<HomeRow[]>(profile.homeRows ?? []);
  const list = useRef<HTMLOListElement>(null);
  const focus = useRef<string>(undefined);
  useEffect(() => {
    if (!focus.current) return;
    list.current?.querySelector<HTMLElement>(`[aria-label="${focus.current}"]`)?.focus();
    focus.current = undefined;
  }, [rows]);

  const save = async (next: HomeRow[], to?: string) => {
    focus.current = to;
    setRows(next);
    try {
      const a = await ok(
        api.PUT("/profiles/{profileId}/preferences", {
          params: { path: { profileId: profile.id } },
          body: { homeRows: next },
        }),
      );
      // The profile is read from /me; Home, which orders by it, is read again on its next visit.
      qc.setQueryData<Me>(["me"], (m) => {
        const set = <T extends Schemas["Account"]>(p: T): T =>
          p.id === profile.id ? { ...p, homeRows: a.homeRows } : p;
        return m && { ...m, account: set(m.account), profiles: m.profiles.map(set) };
      });
      void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "me" });
    } catch (x) {
      fail(x);
      setRows(profile.homeRows ?? []);
    }
  };

  return (
    <ol className="homerows" aria-label="Home rows" ref={list}>
      {rows.map((r, i) => {
        const name = HOME_ROWS[r.kind];
        const move = (by: -1 | 1, dir: "up" | "down") => (
          <button
            className="btn s move"
            type="button"
            aria-label={`Move ${name} ${dir}`}
            disabled={!rows[i + by]}
            onClick={() => {
              const next = [...rows];
              [next[i], next[i + by]] = [next[i + by], next[i]];
              const atEnd = !next[i + 2 * by];
              void save(next, `Move ${name} ${atEnd ? (dir === "up" ? "down" : "up") : dir}`);
            }}
          >
            <Icon name={dir === "up" ? "chev" : "down"} />
          </button>
        );
        return (
          <li className="row" key={r.kind}>
            <b>{name}</b>
            <span className="end">
              <input
                type="checkbox"
                role="switch"
                aria-label={name}
                checked={r.enabled}
                onChange={(e) =>
                  void save(
                    rows.map((o) => (o === r ? { ...r, enabled: e.target.checked } : o)),
                    name,
                  )
                }
              />
              {move(-1, "up")}
              {move(1, "down")}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function Browsing() {
  const { profile } = useSession();
  const { save } = usePrefs();
  return (
    <>
      <Heading>Browsing</Heading>
      <Row
        title="Hide kids’ content"
        text="Leaves movies, shows and channels for kids out of what you browse."
      >
        <Switch
          label="Hide kids’ content"
          checked={!!profile.hideKidsContent}
          onChange={(hideKidsContent) => void save({ hideKidsContent })}
        />
      </Row>
      <h3 className="sec">Home</h3>
      <p className="sub">
        {CONTINUE_WATCHING} comes first. Choose which rows follow it, and in what order.
      </p>
      <HomeRows />
    </>
  );
}

/** A language's name in English, else its code. */
const languageName = (code: string) => {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
};

/**
 * The languages of the library's tracks of a kind, and the profile's own when the library no
 * longer has it, after blank; choosing one saves it at once.
 */
function LanguageSelect({
  label,
  field,
  blank,
}: {
  label: string;
  field: "audioLanguage" | "subtitleLanguage";
  blank: string;
}) {
  const { api, profile } = useSession();
  const { save } = usePrefs();
  const own = profile[field] ?? "";
  const [value, setValue] = useState(own);
  // A failed read leaves the profile's own language alone to pick.
  const { data } = useQuery({
    queryKey: ["track-languages"],
    queryFn: () => ok(api.GET("/track-languages")),
  });
  const codes = [
    ...new Set([
      ...((field === "audioLanguage" ? data?.audio : data?.subtitle) ?? []),
      ...(own ? [own] : []),
    ]),
  ].sort();
  return (
    <select
      className="in"
      aria-label={label}
      value={value}
      onChange={(e) => {
        setValue(e.target.value);
        void save({ [field]: e.target.value });
      }}
    >
      <option value="">{blank}</option>
      {codes.map((c) => (
        <option key={c} value={c}>
          {languageName(c)}
        </option>
      ))}
    </select>
  );
}

const SKIP_SECONDS: Schemas["SkipSeconds"][] = [10, 20, 30, 60];

function SkipSelect({
  label,
  field,
}: {
  label: string;
  field: "skipForwardSeconds" | "skipBackSeconds";
}) {
  const { profile } = useSession();
  const { save } = usePrefs();
  const [value, setValue] = useState<Schemas["SkipSeconds"]>(profile[field] ?? 10);
  return (
    <select
      className="in"
      aria-label={label}
      value={value}
      onChange={(e) => {
        const n = Number(e.target.value) as Schemas["SkipSeconds"];
        setValue(n);
        void save({ [field]: n });
      }}
    >
      {SKIP_SECONDS.map((n) => (
        <option key={n} value={n}>
          {n} seconds
        </option>
      ))}
    </select>
  );
}

export function Playback() {
  const { profile } = useSession();
  const { save } = usePrefs();
  return (
    <>
      <Heading>Playback</Heading>
      <Row title="Autoplay" text="Plays what’s up next 10 seconds after a title ends.">
        <Switch
          label="Autoplay"
          checked={profile.autoplay !== false}
          onChange={(autoplay) => void save({ autoplay })}
        />
      </Row>
      <Row title="Audio language" text="Plays a title’s audio in this language when it has it.">
        <LanguageSelect label="Audio language" field="audioLanguage" blank="File’s default" />
      </Row>
      <Row
        title="Subtitle language"
        text="Shows subtitles in this language when the audio is in another, and its forced subtitles when not."
      >
        <LanguageSelect label="Subtitle language" field="subtitleLanguage" blank="Forced only" />
      </Row>
      <Row title="Skip forward" text="How far the player’s forward button and → jump.">
        <SkipSelect label="Skip forward" field="skipForwardSeconds" />
      </Row>
      <Row title="Skip back" text="How far the player’s back button and ← jump.">
        <SkipSelect label="Skip back" field="skipBackSeconds" />
      </Row>
    </>
  );
}

/** Kept in this browser for the signed-in adult, never saved to the server. */
export function ThisBrowser() {
  const { me } = useSession();
  const account = me.account.id;
  const [r, setR] = useState(() => remembered(account));
  const set = (next: Partial<typeof r>) => {
    const all = { ...r, ...next };
    setR(all);
    remember(account, all);
  };
  return (
    <>
      <Heading>This browser</Heading>
      <p className="sub">On this browser, for {me.account.name}’s sign-in.</p>
      <Row
        title="Remember profile"
        text="Opens as the last profile used here instead of at Who’s watching."
      >
        <Switch
          label="Remember profile"
          checked={r.profile}
          onChange={(profile) => set({ profile })}
        />
      </Row>
      <Row title="Skip PIN" text="Opens without asking for that profile’s PIN." hidden={!r.profile}>
        <Switch label="Skip PIN" checked={r.skipPin} onChange={(skipPin) => set({ skipPin })} />
      </Row>
    </>
  );
}

export function WhatsNew() {
  return (
    <>
      <Heading>What’s new</Heading>
      {webChangelog.length ? (
        webChangelog.map((e) => (
          <div className="log" key={e.date}>
            <span className="sub">{day(e.date)}</span>
            <ul>
              {e.changes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </div>
        ))
      ) : (
        <p className="sub">Nothing here yet.</p>
      )}
    </>
  );
}
