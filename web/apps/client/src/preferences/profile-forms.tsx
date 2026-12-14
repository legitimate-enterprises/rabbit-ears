// The forms of Preferences' Household: add or edit a kid, a kid's allowed titles, add an adult,
// and the invite a new adult's join code is shown in.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import {
  ApiError,
  MOVIE_RATINGS,
  ok,
  serverUrl,
  TV_RATINGS,
  type Schemas,
} from "@rabbit-ears/core";
import { title } from "@rabbit-ears/core/data";
import { ErrorLine, Field, Input, messageOf } from "@rabbit-ears/web-ui";
import { useSession } from "../session";
import { Row, Swatches } from "./ui";

const HOUSEHOLD = "/preferences/household";

/** A new adult's join link and code, with whatever finishes the page. */
export function Invite({
  name,
  joinCode: jc,
  done,
}: {
  name: string;
  joinCode: Schemas["JoinCode"];
  done?: ReactNode;
}) {
  const { health } = useSession();
  const url = serverUrl(health.publicUrl ?? location.origin, jc.link) ?? "";
  return (
    <div className="invite">
      <h3 className="sec">Invite {name}</h3>
      <p className="sub">Give them this link or code. They pick a password when they open it.</p>
      <Input type="text" readOnly value={url} aria-label="Join link" />
      <p>
        <b className="code">{jc.code}</b>
      </p>
      <p className="sub">Expires {new Date(jc.expiresAt).toLocaleDateString()}.</p>
      <div className="end">
        {done ?? (
          <Link className="btn p" to={HOUSEHOLD}>
            Done
          </Link>
        )}
      </div>
    </div>
  );
}

export function AddAdult() {
  const { api } = useSession();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [err, setErr] = useState<string>();
  const [invite, setInvite] = useState<Schemas["JoinCode"]>();
  if (invite)
    return (
      <div className="household">
        <Invite name={name} joinCode={invite} />
      </div>
    );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const { joinCode } = await ok(
        api.POST("/household/adults", { body: { name, email, expiresInDays: 7 } }),
      );
      setInvite(joinCode);
    } catch (x) {
      setErr(
        x instanceof ApiError && x.status === 409
          ? "That email already has an account."
          : messageOf(x),
      );
    }
  };
  return (
    <div className="household">
      <form onSubmit={(e) => void submit(e)}>
        <p className="sub">
          Adult accounts have no content restrictions and can manage kid profiles.
        </p>
        <Field label="Name">
          <Input
            type="text"
            required
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Email">
          <Input
            type="email"
            required
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <ErrorLine message={err} />
        <div className="end">
          <Link className="btn s" to={HOUSEHOLD}>
            Cancel
          </Link>
          <button className="btn p" type="submit">
            Add
          </button>
        </div>
      </form>
    </div>
  );
}

/** The titles a kid on an allow list may see, with a title search to add more. */
function AllowList({ profileId, hidden }: { profileId: string; hidden: boolean }) {
  const { api } = useSession();
  const [list, setList] = useState<{ id: string; label: string }[]>();
  const [found, setFound] = useState<Schemas["Item"][]>([]);
  const [q, setQ] = useState("");
  const [err, setErr] = useState<string>();
  const gen = useRef(0);
  const path = (itemId: string) => ({ params: { path: { profileId, itemId } } });

  useEffect(() => {
    let live = true;
    void (async () => {
      const { itemIds } = await ok(
        api.GET("/profiles/{profileId}/allowed-items", { params: { path: { profileId } } }),
      );
      // A YouTube channel is allowed too, and /items answers only movies and shows.
      const labels = await Promise.all(
        itemIds.map((itemId) =>
          ok(api.GET("/items/{itemId}", { params: { path: { itemId } } })).then(title, () =>
            ok(
              api.GET("/youtube/channels/{channelId}", { params: { path: { channelId: itemId } } }),
            ).then(
              (c) => c.title,
              () => "Untitled",
            ),
          ),
        ),
      );
      if (live) setList(itemIds.map((id, n) => ({ id, label: labels[n] })));
    })().catch((e: unknown) => live && setErr(messageOf(e)));
    return () => void (live = false);
  }, [api, profileId]);

  const search = async (value: string) => {
    setQ(value);
    const mine = ++gen.current;
    const term = value.trim();
    // A kind each: episode titles are all "SxxExx" and would crowd the page.
    const hits = term
      ? (
          await Promise.all(
            (["movie", "show"] as const).map((kind) =>
              ok(api.GET("/items", { params: { query: { q: term, kind, limit: 20 } } })),
            ),
          )
        ).flatMap((p) => p.items)
      : [];
    if (mine === gen.current) setFound(hits);
  };
  const row = (key: string, label: string, action: string, on: () => Promise<unknown>) => (
    <li key={key}>
      <b>{label}</b>
      <button
        className="btn s"
        type="button"
        onClick={() => void on().catch((e: unknown) => setErr(messageOf(e)))}
      >
        {action}
      </button>
    </li>
  );
  return (
    <div className="allow" hidden={hidden}>
      <b>Allowed titles</b>
      <ul className="members">
        {list?.length === 0 ? <li className="sub">No titles yet.</li> : null}
        {list?.map((t) =>
          row(t.id, t.label, "Remove", async () => {
            await ok(api.DELETE("/profiles/{profileId}/allowed-items/{itemId}", path(t.id)));
            setList((l) => l?.filter((x) => x.id !== t.id));
          }),
        )}
      </ul>
      <Input
        type="search"
        aria-label="Find a title to add"
        placeholder="Find a title"
        value={q}
        onChange={(e) => void search(e.target.value)}
      />
      <ul className="members">
        {found.map((i) =>
          row(i.id, title(i), "Add", async () => {
            await ok(api.PUT("/profiles/{profileId}/allowed-items/{itemId}", path(i.id)));
            setFound([]);
            setQ("");
            // A change edits the rows in place; asking for every title again would be a request each.
            setList((l) => [
              ...(l ?? []).filter((x) => x.id !== i.id),
              { id: i.id, label: title(i) },
            ]);
          }),
        )}
      </ul>
      <ErrorLine message={err} />
    </div>
  );
}

/** Add a kid, or edit one when given; either returns to Preferences' Household. */
export function KidForm({ kid }: { kid?: Schemas["Account"] }) {
  const { api, reload } = useSession();
  const navigate = useNavigate();
  const [name, setName] = useState(kid?.name ?? "");
  const [birthday, setBirthday] = useState(kid?.birthday ?? "");
  const [help, setHelp] = useState("");
  const [color, setColor] = useState(kid?.color);
  const [mode, setMode] = useState<Schemas["FilterMode"]>(kid?.filterMode ?? "ratings");
  const [movie, setMovie] = useState<Schemas["MovieRating"]>(kid?.movieCeiling ?? MOVIE_RATINGS[0]);
  const [tv, setTv] = useState<Schemas["TvRating"]>(kid?.tvCeiling ?? TV_RATINGS[0]);
  const [needPin, setNeedPin] = useState(!!kid?.hasPin);
  const [pin, setPin] = useState("");
  const [err, setErr] = useState<string>();
  // A kid added before a later step failed; the next try saves that kid again.
  const saved = useRef(kid);

  const suggest = async (value: string) => {
    setBirthday(value);
    if (!value) return;
    try {
      const s = await ok(
        api.GET("/ratings/suggestion", { params: { query: { birthday: value } } }),
      );
      setMovie(s.movieCeiling);
      setTv(s.tvCeiling);
      setHelp(
        `${name || "They"} ${name ? "is" : "are"} ${s.age}. Suggested: max movie rating ${s.movieCeiling}, max TV rating ${s.tvCeiling}.`,
      );
    } catch (e) {
      setHelp(messageOf(e));
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const body = {
        name,
        birthday,
        filterMode: mode,
        ...(color ? { color } : {}),
        ...(mode === "ratings" ? { movieCeiling: movie, tvCeiling: tv } : {}),
      };
      const now = await ok(
        saved.current
          ? api.PUT("/profiles/{profileId}", {
              params: { path: { profileId: saved.current.id } },
              body,
            })
          : api.POST("/profiles", { body }),
      );
      saved.current = now;
      const path = { profileId: now.id };
      if (needPin && (pin || !kid?.hasPin))
        await ok(api.PUT("/profiles/{profileId}/pin", { params: { path }, body: { pin } }));
      else if (!needPin && kid?.hasPin)
        await ok(api.DELETE("/profiles/{profileId}/pin", { params: { path } }));
      // Who's watching and Household read the household from /me.
      void navigate(HOUSEHOLD);
      await reload();
    } catch (x) {
      setErr(messageOf(x));
    }
  };

  const radio = (v: Schemas["FilterMode"], label: string, text: string, extra?: ReactNode) => (
    <label className="opt">
      <input type="radio" name="filter" checked={mode === v} onChange={() => setMode(v)} />
      <span>
        <b>{label}</b>
        {text ? <span className="sub">{text}</span> : null}
        {extra}
      </span>
    </label>
  );

  return (
    <form onSubmit={(e) => void submit(e)}>
      {kid ? null : (
        <p className="sub">They will appear next to you on every device in your household.</p>
      )}
      <div className="field">
        <label htmlFor="kn">Name</label>
        <Input
          id="kn"
          type="text"
          required
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="kb">Birthday</label>
        <Input
          id="kb"
          type="date"
          required
          max={new Date().toISOString().slice(0, 10)}
          value={birthday}
          onChange={(e) => void suggest(e.target.value)}
        />
        <span className="sub">{help}</span>
      </div>
      <div className="field">
        <span className="lbl">Color</span>
        <Swatches value={color} onPick={setColor} />
      </div>
      <fieldset>
        <legend>Filter</legend>
        {radio(
          "ratings",
          "Ratings",
          "",
          <div className="row" hidden={mode !== "ratings"}>
            <label>
              Max movie rating
              <select
                className="in"
                id="mc"
                value={movie}
                onChange={(e) => setMovie(e.target.value as Schemas["MovieRating"])}
              >
                {MOVIE_RATINGS.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <label>
              Max TV rating
              <select
                className="in"
                id="tc"
                value={tv}
                onChange={(e) => setTv(e.target.value as Schemas["TvRating"])}
              >
                {TV_RATINGS.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
          </div>,
        )}
        {radio("allow_list", "Only titles I choose", "Nothing shows until you add it.")}
      </fieldset>
      <p className="sub">Explicit songs are hidden from kids.</p>
      {kid ? <AllowList profileId={kid.id} hidden={mode !== "allow_list"} /> : null}
      <Row title="Require a PIN" text="Only you can set or change it.">
        <input
          type="checkbox"
          role="switch"
          aria-label="Require a PIN"
          checked={needPin}
          onChange={(e) => {
            setNeedPin(e.target.checked);
            // A hidden field cannot show why it blocks the submit.
            if (!e.target.checked) setPin("");
          }}
        />
      </Row>
      <Input
        type="password"
        inputMode="numeric"
        maxLength={4}
        pattern="[0-9]{4}"
        aria-label="PIN"
        hidden={!needPin}
        required={needPin && !kid?.hasPin}
        autoComplete="off"
        placeholder={kid?.hasPin ? "Leave blank to keep the PIN" : ""}
        value={pin}
        onChange={(e) => setPin(e.target.value)}
      />
      <ErrorLine message={err} />
      <div className="end">
        <Link className="btn s" to={HOUSEHOLD}>
          Cancel
        </Link>
        <button className="btn p" type="submit">
          {kid ? "Save" : name ? `Add ${name}` : "Add kid"}
        </button>
      </div>
    </form>
  );
}
