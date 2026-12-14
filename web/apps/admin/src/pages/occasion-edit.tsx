// One occasion, new or saved: its name, when it shows, the TMDB keywords, phrases and colors
// that dress it, and for a saved one its titles, where a search adds titles by hand.
import { useState, type CSSProperties, type FormEvent, type KeyboardEvent } from "react";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
  useSuspenseQueries,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { SEARCH_DEBOUNCE_MS } from "@rabbit-ears/core/copy";
import { ok, type Schemas } from "@rabbit-ears/core";
import { washBackground } from "@rabbit-ears/core/wash";
import { far, longDate, range, season, startOfDay } from "@rabbit-ears/core/occasion-dates";
import { Art, ErrorLine, Field, Input, messageOf } from "@rabbit-ears/web-ui";
import { Card, Confirming, Dangers, Setting, Sub, Table, Tag } from "../components/common";
import { members } from "../components/occasion-members";
import { useAdmin } from "../session";

type Occasion = Schemas["Occasion"];
type Item = Schemas["Item"];
type Wash = Schemas["OccasionWash"];

const PREVIEW = 10;
const MAX_KEYWORDS = 100;
const MAX_PHRASES = 200;
const MAX_PHRASE = 60;
const WASH: [keyof Wash, string, number, number][] = [
  ["strength", "Strength", 100, 400],
  ["brightness", "Brightness", 0, 60],
  ["sharpness", "Sharpness", 0, 70],
  ["reach", "Reach", 60, 160],
];
// What Add colors starts from: the viewer's palette, for the admin to change.
const NEW_COLORS = ["#2e6b8a", "#6b3a2e", "#5b6b3f"];
const MONTHS = Array.from({ length: 12 }, (_, i) =>
  new Intl.DateTimeFormat("en-US", { month: "long" }).format(new Date(2028, i, 1)),
);

const nameOf = (i: Item) => i.metadata?.title || i.parsedTitle;
const kindOf = (i: Item) => (i.kind === "show" ? "Show" : "Movie");
const yearOf = (i: Item) => i.metadata?.releaseDate?.slice(0, 4) ?? String(i.parsedYear ?? "");
const Thumb = ({ i }: { i: Item }) => (
  <Art
    id={i.id}
    src={i.posterUrl || undefined}
    cls="th"
    style={{ background: "rgba(255,255,255,0.1)" }}
  />
);
// A YYYY-MM-DD date as this browser's local day.
const local = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
// A leap year, so February 29 is a day of February.
const dayOfMonth = (month: number, day: number) =>
  new Date(2028, month - 1, day).getMonth() === month - 1;
const whole = (v: string, min: number, max: number) => {
  const t = v.trim();
  const n = Number(t);
  return t !== "" && Number.isInteger(n) && n >= min && n <= max ? n : undefined;
};
/** Enter in a field adds what it holds; it must not save the form. */
const onEnter = (add: () => void) => (e: KeyboardEvent) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  add();
};

export default function OccasionEditPage() {
  const { id } = useParams();
  return id === "new" ? <Editor key="new" /> : <Saved key={id} id={id!} />;
}

function Saved({ id }: { id: string }) {
  const { api } = useAdmin();
  const [{ data: saved }] = useSuspenseQueries({
    queries: [
      {
        queryKey: ["occasion", id],
        staleTime: 0,
        queryFn: () =>
          ok(api.GET("/occasions/{occasionId}", { params: { path: { occasionId: id } } })),
      },
      { queryKey: ["occasion-members", id], queryFn: () => members(api, id), staleTime: 0 },
    ],
  });
  return <Editor saved={saved} />;
}

function Editor({ saved }: { saved?: Occasion }) {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const today = startOfDay(new Date());
  const year = today.getFullYear();
  const [current, setCurrent] = useState(saved);

  const [name, setName] = useState(saved?.name ?? "");
  const [active, setActive] = useState(saved?.active ?? true);
  const [fixed, setFixed] = useState(saved?.dates === undefined);
  const [month, setMonth] = useState(saved?.month ?? 1);
  const [day, setDay] = useState(String(saved?.day ?? ""));
  const [dates, setDates] = useState(saved?.dates ?? []);
  const [date, setDate] = useState("");
  const [dateErr, setDateErr] = useState<string>();
  const [before, setBefore] = useState(String(saved?.daysBefore ?? 0));
  const [after, setAfter] = useState(String(saved?.daysAfter ?? 0));
  const [keywords, setKeywords] = useState(saved?.keywordIds ?? []);
  const [keyword, setKeyword] = useState("");
  const [keywordErr, setKeywordErr] = useState<string>();
  const [phrases, setPhrases] = useState(saved?.phrases ?? []);
  const [phrase, setPhrase] = useState("");
  const [phraseErr, setPhraseErr] = useState<string>();
  const [colors, setColors] = useState(saved?.colors ?? []);
  // A new occasion has the server's defaults once saved.
  const [wash, setWash] = useState<Wash | undefined>(saved && { ...saved.wash });
  const [err, setErr] = useState<string>();
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  const addDate = () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return setDateErr("Choose a date to add.");
    if (dates.some((x) => x.slice(0, 4) === date.slice(0, 4)))
      return setDateErr(`${date.slice(0, 4)} already has a date.`);
    setDates([...dates, date].sort());
    setDate("");
    setDateErr(undefined);
  };
  const addKeyword = () => {
    const v = keyword.trim();
    const n = Number(v);
    if (!/^\d+$/.test(v) || !Number.isSafeInteger(n) || n < 1)
      return setKeywordErr("A keyword id is a whole number above 0.");
    if (keywords.includes(n)) return setKeywordErr(`Keyword ${n} is already listed.`);
    if (keywords.length >= MAX_KEYWORDS)
      return setKeywordErr(`An occasion holds at most ${MAX_KEYWORDS} keywords.`);
    setKeywords([...keywords, n]);
    setKeyword("");
    setKeywordErr(undefined);
  };
  const addPhrase = () => {
    const v = phrase.trim();
    if (!v || [...v].length > MAX_PHRASE)
      return setPhraseErr(`A phrase is 1 to ${MAX_PHRASE} characters.`);
    if (phrases.some((p) => p.toLowerCase() === v.toLowerCase()))
      return setPhraseErr(`“${v}” is already listed.`);
    if (phrases.length >= MAX_PHRASES)
      return setPhraseErr(`An occasion holds at most ${MAX_PHRASES} phrases.`);
    setPhrases([...phrases, v]);
    setPhrase("");
    setPhraseErr(undefined);
  };

  const b = whole(before, 0, 90);
  const f = whole(after, 0, 90);
  const d = whole(day, 1, 31);
  // Nothing to show while a field is not yet a valid one.
  const known =
    b !== undefined && f !== undefined && (!fixed || (d !== undefined && dayOfMonth(month, d)));
  const w = known
    ? season({ ...(fixed ? { month, day: d } : { dates }), daysBefore: b, daysAfter: f }, today)
        .window
    : undefined;
  const shows = !known
    ? ""
    : w
      ? `Shows from ${longDate(w.first, far(w.first, today))} through ${longDate(w.last, far(w.last, today))}.`
      : `No date for ${year}.`;

  const head = current && season(current, today);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setNote("");
    const n = name.trim();
    const bad =
      !n || [...n].length > 100
        ? "Name must be 1 to 100 characters."
        : b === undefined
          ? "Days before must be a whole number from 0 to 90."
          : f === undefined
            ? "Days after must be a whole number from 0 to 90."
            : !fixed && !dates.length
              ? "Add at least one date."
              : fixed && (d === undefined || !dayOfMonth(month, d))
                ? "Day must be a day of that month."
                : undefined;
    setErr(bad);
    if (bad) return;
    const body = {
      name: n,
      ...(fixed ? { month, day: d } : { dates: [...dates] }),
      daysBefore: b!,
      daysAfter: f!,
      active,
      keywordIds: [...keywords],
      phrases: [...phrases],
      colors: [...colors],
      ...(wash ? { wash: { ...wash } } : {}),
    };
    setSaving(true);
    try {
      const out = await ok(
        saved === undefined
          ? api.POST("/occasions", { body })
          : api.PUT("/occasions/{occasionId}", {
              params: { path: { occasionId: saved.id } },
              body,
            }),
      );
      void qc.invalidateQueries({ queryKey: ["occasions"] });
      if (saved === undefined) return void navigate(`/occasions/${out.id}`);
      qc.setQueryData(["occasion", saved.id], out);
      setCurrent(out);
      setNote("Saved");
    } catch (x) {
      setErr(messageOf(x));
    } finally {
      setSaving(false);
    }
  };

  const preview = {
    "--wash": wash ? (washBackground(colors, wash, ["cqw", "cqh"]) ?? "none") : "none",
  } as CSSProperties;

  return (
    <div className="stack">
      <Link className="back" to="/occasions">
        ‹ Occasions
      </Link>
      <div className="head">
        <h1>{current?.name ?? "New occasion"}</h1>
        {current && head ? (
          <span>
            {!current.active && <Tag kind="warn">Off</Tag>}
            {current.active && head.inSeason && <Tag kind="ok">In season today</Tag>}
            <Sub>{head.window ? `Shows ${range(head.window, today)}` : `No date for ${year}`}</Sub>
          </span>
        ) : (
          <span />
        )}
      </div>
      <form className="stack" noValidate onSubmit={submit}>
        <Card title="Occasion">
          <div className="occgrid">
            <div className="col">
              <Field label="Name">
                <Input
                  type="text"
                  maxLength={100}
                  value={name}
                  onChange={(e) => setName(e.currentTarget.value)}
                />
              </Field>
              <div className="field">
                <label className="check">
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="Active"
                    checked={active}
                    onChange={(e) => setActive(e.currentTarget.checked)}
                  />
                  Active
                </label>
              </div>
              <div className="field" role="radiogroup" aria-labelledby="o-anchor">
                <span className="lb" id="o-anchor">
                  Dates
                </span>
                <div className={fixed ? "opt on" : "opt"}>
                  <label>
                    <input
                      type="radio"
                      name="anchor"
                      checked={fixed}
                      onChange={() => setFixed(true)}
                    />
                    Fixed date
                  </label>
                  <div className="optbody">
                    <select
                      className="in"
                      aria-label="Month"
                      disabled={!fixed}
                      value={month}
                      onChange={(e) => setMonth(Number(e.currentTarget.value))}
                    >
                      {MONTHS.map((m, i) => (
                        <option key={m} value={i + 1}>
                          {m}
                        </option>
                      ))}
                    </select>
                    <Input
                      type="number"
                      aria-label="Day"
                      min={1}
                      max={31}
                      style={{ width: 80 }}
                      disabled={!fixed}
                      value={day}
                      onChange={(e) => setDay(e.currentTarget.value)}
                    />
                    <Sub>Every year</Sub>
                  </div>
                </div>
                <div className={fixed ? "opt" : "opt on"}>
                  <label>
                    <input
                      type="radio"
                      name="anchor"
                      checked={!fixed}
                      onChange={() => setFixed(false)}
                    />
                    Moves each year
                  </label>
                  <div className="optbody dates">
                    <div className="chips" role="list" aria-label="Dates">
                      {dates.map((x) => (
                        <span key={x} className="kw" role="listitem">
                          {longDate(local(x), true)}
                          <button
                            type="button"
                            className="x"
                            aria-label={`Remove date ${x}`}
                            onClick={() => setDates(dates.filter((y) => y !== x))}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                    <div className="row">
                      <Input
                        type="date"
                        aria-label="Date to add"
                        disabled={fixed}
                        value={date}
                        onChange={(e) => setDate(e.currentTarget.value)}
                        onKeyDown={onEnter(addDate)}
                      />
                      <button type="button" className="ib" onClick={addDate}>
                        Add date
                      </button>
                    </div>
                    <ErrorLine message={dateErr} />
                  </div>
                </div>
              </div>
            </div>
            <div className="col">
              <div className="pair">
                <Field label="Days before">
                  <Input
                    type="number"
                    min={0}
                    max={90}
                    value={before}
                    onChange={(e) => setBefore(e.currentTarget.value)}
                  />
                </Field>
                <Field label="Days after">
                  <Input
                    type="number"
                    min={0}
                    max={90}
                    value={after}
                    onChange={(e) => setAfter(e.currentTarget.value)}
                  />
                </Field>
              </div>
              <Sub>{shows}</Sub>
              <div className="field">
                <span className="lb" id="o-kw">
                  TMDB keyword ids
                </span>
                <div className="chips" role="list" aria-labelledby="o-kw">
                  {keywords.map((k) => (
                    <span key={k} className="kw" role="listitem">
                      {String(k)}
                      <button
                        type="button"
                        className="x"
                        aria-label={`Remove keyword ${k}`}
                        onClick={() => setKeywords(keywords.filter((x) => x !== k))}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
                <div className="row">
                  <input
                    className="in"
                    aria-label="Keyword id to add"
                    inputMode="numeric"
                    placeholder="Keyword id"
                    style={{ width: 160 }}
                    value={keyword}
                    onChange={(e) => setKeyword(e.currentTarget.value)}
                    onKeyDown={onEnter(addKeyword)}
                  />
                  <button type="button" className="ib" onClick={addKeyword}>
                    Add
                  </button>
                </div>
                <ErrorLine message={keywordErr} />
                <Sub>
                  Movies and shows tagged with any of these on TMDB join automatically, on the next
                  metadata refresh.
                </Sub>
              </div>
            </div>
          </div>
          <div className="field">
            <span className="lb" id="o-ph">
              Phrases
            </span>
            <div className="chips" role="list" aria-labelledby="o-ph">
              {phrases.map((p) => (
                <span key={p} className="phrase" role="listitem">
                  {p}
                  <button
                    type="button"
                    className="x"
                    aria-label={`Remove phrase ${p}`}
                    onClick={() => setPhrases(phrases.filter((x) => x !== p))}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
            <div className="row">
              <input
                className="in"
                aria-label="Phrase to add"
                placeholder="Ho, Ho, Ho!"
                style={{ width: 240 }}
                value={phrase}
                onChange={(e) => setPhrase(e.currentTarget.value)}
                onKeyDown={onEnter(addPhrase)}
              />
              <button type="button" className="ib" onClick={addPhrase}>
                Add phrase
              </button>
            </div>
            <ErrorLine message={phraseErr} />
          </div>
          <div className="field">
            <span className="lb">Colors</span>
            <div className="row">
              {colors.length ? (
                <>
                  {colors.map((c, i) => (
                    <input
                      key={i}
                      className="swatch"
                      type="color"
                      aria-label={`Color ${i + 1}`}
                      value={c}
                      onChange={(e) => {
                        const v = e.currentTarget.value;
                        setColors(colors.map((x, j) => (j === i ? v : x)));
                      }}
                    />
                  ))}
                  <button type="button" className="ib" onClick={() => setColors([])}>
                    Clear colors
                  </button>
                </>
              ) : (
                <>
                  <Sub>None: the occasion’s page keeps the plain background.</Sub>
                  <button type="button" className="ib" onClick={() => setColors([...NEW_COLORS])}>
                    Add colors
                  </button>
                </>
              )}
            </div>
            <div>
              {colors.length > 0 && wash ? (
                <div className="washedit">
                  <div className="washpreview">
                    <div className="wash" aria-hidden="true" style={preview} />
                  </div>
                  {WASH.map(([key, label, min, max]) => (
                    <Field key={key} label={label}>
                      <input
                        type="range"
                        min={min}
                        max={max}
                        step={1}
                        value={wash[key]}
                        onChange={(e) => {
                          const v = Number(e.currentTarget.value);
                          setWash({ ...wash, [key]: v });
                        }}
                      />
                    </Field>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </Card>
        {saved ? <TitlesCard occasionId={saved.id} /> : null}
        <div className="row actions">
          <span className="sub note">{note}</span>
          <Link className="ib" to="/occasions">
            Cancel
          </Link>
          <button type="submit" className="ib p" disabled={saving}>
            Save
          </button>
        </div>
        <ErrorLine message={err} />
        {saved ? (
          <Dangers>
            <Setting
              label="Delete occasion"
              caption="Its titles added or removed by hand are forgotten with it."
            >
              <Confirming
                label="Delete"
                question={`Delete ${current!.name}? Its titles added or removed by hand are forgotten with it.`}
                run={async () => {
                  await ok(
                    api.DELETE("/occasions/{occasionId}", {
                      params: { path: { occasionId: saved.id } },
                    }),
                  );
                  void qc.invalidateQueries({ queryKey: ["occasions"] });
                  void navigate("/occasions");
                }}
              />
            </Setting>
          </Dangers>
        ) : null}
      </form>
    </div>
  );
}

/** Every member with its source, a search that adds titles by hand, and a remove per row. */
function TitlesCard({ occasionId }: { occasionId: string }) {
  const { api } = useAdmin();
  const qc = useQueryClient();
  const { data: list } = useSuspenseQuery({
    queryKey: ["occasion-members", occasionId],
    staleTime: 0,
    queryFn: () => members(api, occasionId),
  });
  const [all, setAll] = useState(false);
  const [err, setErr] = useState<string>();
  const [text, setText] = useState("");
  const [searched, setSearched] = useState("");
  const path = (i: Item) => ({ params: { path: { occasionId, itemId: i.id } } });

  // The search runs once typing pauses for SEARCH_DEBOUNCE_MS; results stay until the next answer.
  const [timer, setTimer] = useState<ReturnType<typeof setTimeout>>();
  const type = (v: string) => {
    clearTimeout(timer);
    setText(v);
    if (!v.trim()) return setSearched("");
    setTimer(setTimeout(() => setSearched(v.trim()), SEARCH_DEBOUNCE_MS));
  };
  const search = useQuery({
    queryKey: ["occasion-search", searched],
    queryFn: async () => {
      const r = await ok(
        api.GET("/admin/search", { params: { query: { q: searched, limit: 10 } } }),
      );
      return [...r.movies, ...r.shows];
    },
    enabled: !!searched,
    placeholderData: keepPreviousData,
  });
  const hits = text.trim() && searched ? search.data : undefined;

  // After any change the list and its counts are read again.
  const change = async (run: () => Promise<{ response: Response; error?: unknown }>) => {
    setErr(undefined);
    try {
      await ok(run());
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["occasion-members", occasionId] }),
        qc.invalidateQueries({ queryKey: ["occasions"] }),
      ]);
    } catch (x) {
      setErr(messageOf(x));
    }
  };

  const byKeyword = list.filter((m) => m.via === "keyword").length;
  const shown = all ? list : list.slice(0, PREVIEW);
  const have = new Set(list.map((m) => m.item.id));
  return (
    <section className="group" aria-label="Titles">
      <h2>
        Titles
        <Tag>{String(list.length)}</Tag>
        <Sub>{`${byKeyword} by keyword · ${list.length - byKeyword} added`}</Sub>
      </h2>
      <div className="card">
        <input
          className="in search"
          type="search"
          placeholder="Add a movie or show"
          aria-label="Add a movie or show"
          value={text}
          onChange={(e) => type(e.currentTarget.value)}
          onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
        />
        <div>
          {hits ? (
            hits.length ? (
              <ul className="found">
                {hits.map((i) => (
                  <li key={i.id}>
                    <Thumb i={i} />
                    <span>
                      <b>{nameOf(i)}</b>
                      <Sub>{`${yearOf(i)} · ${kindOf(i)}`}</Sub>
                    </span>
                    {have.has(i.id) ? (
                      <Tag>In this occasion</Tag>
                    ) : (
                      <button
                        type="button"
                        className="ib"
                        aria-label={`Add ${nameOf(i)}`}
                        onClick={() =>
                          void change(() =>
                            api.PUT("/occasions/{occasionId}/members/{itemId}", path(i)),
                          )
                        }
                      >
                        Add
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="sub found">No movie or show matches.</p>
            )
          ) : null}
        </div>
        <ErrorLine message={err ?? (search.error ? messageOf(search.error) : undefined)} />
        <div>
          <Table
            cols={["Title", "Type", "Year", "Source", ""]}
            empty="No titles yet."
            rows={shown.map((m) => [
              <span key="t" className="who">
                <Thumb i={m.item} />
                <b>{nameOf(m.item)}</b>
              </span>,
              kindOf(m.item),
              yearOf(m.item),
              m.via === "keyword" ? (
                <Tag key="s">Keyword</Tag>
              ) : (
                <Tag key="s" kind="warn">
                  Added
                </Tag>
              ),
              <button
                key="x"
                type="button"
                className="x"
                aria-label={`Remove ${nameOf(m.item)}`}
                onClick={() =>
                  void change(() =>
                    api.DELETE("/occasions/{occasionId}/members/{itemId}", path(m.item)),
                  )
                }
              >
                ×
              </button>,
            ])}
          />
          {list.length > shown.length ? (
            <button type="button" className="ib" onClick={() => setAll(true)}>
              {`Show all ${list.length}`}
            </button>
          ) : null}
          <Sub>
            A title removed here stays out even if it carries a keyword, and is listed nowhere.
            Search for it to add it back.
          </Sub>
        </div>
      </div>
    </section>
  );
}
