// The station editor; an adult's only. A new station's kind is chosen here, once.
import { cloneElement, useId, useState, type FormEvent, type ReactElement } from "react";
import { Link, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, ok, type Schemas } from "@rabbit-ears/core";
import { KIND, TIMING } from "@rabbit-ears/core/format";
import {
  fieldOf,
  formOf,
  inputOf,
  timingOf,
  type Station,
  type Weekday,
} from "@rabbit-ears/core/stations";
import { Brand, ErrorLine, Icon, Input, messageOf } from "@rabbit-ears/web-ui";
import { useSession } from "../session";
import { ConfirmDelete } from "./dialogs";
import { useReschedule } from "./station-dialogs";

type Kind = Schemas["PlaylistKind"];

const DAYS: [Weekday, string][] = [
  ["monday", "Mon"],
  ["tuesday", "Tue"],
  ["wednesday", "Wed"],
  ["thursday", "Thu"],
  ["friday", "Fri"],
  ["saturday", "Sat"],
  ["sunday", "Sun"],
];

/** A label, its control, an optional hint and the error a 400 names the field with. */
function Labelled({
  label,
  name,
  hint,
  error,
  children,
}: {
  label: string;
  name: string;
  hint?: string;
  error?: string;
  children: ReactElement<{ id?: string }>;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, { id })}
      {hint ? <span className="sub hint">{hint}</span> : null}
      <p className="err" role="alert" hidden={!error} data-for={name}>
        {error}
      </p>
    </div>
  );
}

function Select({
  name,
  options,
  value,
  onChange,
  id,
}: {
  name: string;
  options: [string, string][];
  value: string;
  onChange: (v: string) => void;
  id?: string;
}) {
  return (
    <select
      className="in"
      id={id}
      name={name}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
}

export function StationEditor({ station: s, kind }: { station?: Station; kind: Kind }) {
  const { api, health } = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [f, setF] = useState(() => formOf(s, kind));
  // A new station takes its kind's timing until one is picked.
  const [picked, setPicked] = useState(false);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  const { ask, dialog } = useReschedule();
  const set = (changes: Partial<typeof f>) => setF((was) => ({ ...was, ...changes }));
  const server = f.visibility === "server";
  const back = s ? `/station/${s.id}` : `/${kind}?view=stations`;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setErrs({});
    setError(undefined);
    const body = inputOf(f);
    try {
      const st = await ok(
        s
          ? api.PUT("/stations/{stationId}", { params: { path: { stationId: s.id } }, body })
          : api.POST("/stations", { body }),
      );
      void qc.invalidateQueries({ queryKey: ["stations"] });
      void qc.invalidateQueries({ queryKey: ["station", st.id] });
      const go = () => void navigate(`/station/${st.id}`);
      if (s) ask(st.id, go);
      else go();
    } catch (x) {
      const here: Record<string, string> = {};
      const rest: string[] = [];
      if (x instanceof ApiError && x.fields.length)
        for (const fe of x.fields) {
          const name = fieldOf(fe.field);
          // A station keeps its kind, so the editor has no field to show an error of it on.
          if (
            ["name", "order", "visibility", "timing", "days", "times"].includes(name) ||
            (!s && name === "kind")
          )
            here[name] = fe.message;
          else rest.push(`${fe.field}: ${fe.message}`);
        }
      else rest.push(messageOf(x));
      setErrs(here);
      if (rest.length) setError(rest.join("; "));
    }
  };

  const toggleDay = (d: Weekday) => {
    const on = new Set(f.days);
    if (on.has(d)) on.delete(d);
    else on.add(d);
    set({ days: DAYS.map(([x]) => x).filter((x) => on.has(x)) });
  };
  const setTime = (i: number, k: "from" | "to", v: string) =>
    set({ times: f.times.map((t, n) => (n === i ? { ...t, [k]: v } : t)) });

  return (
    <>
      <header className="top">
        <Brand name={health.serverName ?? "Rabbit Ears"} mark={false} />
      </header>
      <div className="whopage">
        <form className="card station" onSubmit={(e) => void save(e)}>
          <h1>{s ? "Edit station" : "New station"}</h1>
          <div className="cols">
            <div className="col">
              <Labelled label="Name" name="name" error={errs.name}>
                <Input
                  type="text"
                  name="name"
                  required
                  maxLength={100}
                  value={f.name}
                  onChange={(e) => set({ name: e.target.value })}
                />
              </Labelled>
              {s ? null : (
                <Labelled
                  label="Kind"
                  name="kind"
                  hint="Chosen once. Fill it from any title's Add to station."
                  error={errs.kind}
                >
                  <Select
                    name="kind"
                    options={(Object.keys(KIND) as Kind[]).map((k) => [k, KIND[k]])}
                    value={f.kind}
                    onChange={(k) =>
                      set({ kind: k as Kind, ...(picked ? {} : { timing: timingOf(k as Kind) }) })
                    }
                  />
                </Labelled>
              )}
              <div className="row">
                <Labelled label="Order" name="order" error={errs.order}>
                  <Select
                    name="order"
                    options={[
                      ["playlist", "In order"],
                      ["random", "Shuffled"],
                    ]}
                    value={f.order}
                    onChange={(order) => set({ order: order as typeof f.order })}
                  />
                </Labelled>
                <Labelled label="Visibility" name="visibility" error={errs.visibility}>
                  {server ? (
                    <Input type="text" name="visibility" readOnly value="Server" />
                  ) : (
                    <Select
                      name="visibility"
                      options={[
                        ["private", "Private"],
                        ["household", "Household"],
                      ]}
                      value={f.visibility}
                      onChange={(visibility) =>
                        set({ visibility: visibility as typeof f.visibility })
                      }
                    />
                  )}
                </Labelled>
              </div>
              <span className="sub">
                {server
                  ? "Set by a server admin. Every household sees this station."
                  : "Only a server admin can make a station server wide."}
              </span>
              {s ? (
                <div className="rating">
                  <span>
                    <b>Rating</b>
                    <span className="sub">
                      The highest rating in the station. Recalculated daily.
                    </span>
                  </span>
                  <span className="tag">{s.rating ?? "None"}</span>
                </div>
              ) : null}
            </div>
            <div className="col">
              <fieldset>
                <legend>Schedule</legend>
                <label className="opt">
                  <input
                    type="radio"
                    name="schedule"
                    value="continuous"
                    checked={!f.chosen}
                    onChange={() => set({ chosen: false })}
                  />
                  <span>
                    <b>Continuous</b>
                    <span className="sub">On every day, all day.</span>
                  </span>
                </label>
                <label className="opt">
                  <input
                    type="radio"
                    name="schedule"
                    value="chosen"
                    checked={f.chosen}
                    onChange={() => set({ chosen: true })}
                  />
                  <span>
                    <b>Chosen days and times</b>
                    <span className="sub">
                      Server time. A program still playing when a time range ends plays to its end.
                    </span>
                    <div className="chosen" hidden={!f.chosen}>
                      <div className="chips" role="group" aria-label="Days">
                        {DAYS.map(([d, label]) => (
                          <button
                            key={d}
                            className="chip"
                            type="button"
                            aria-pressed={f.days.includes(d)}
                            onClick={() => toggleDay(d)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <p className="err" role="alert" hidden={!errs.days} data-for="days">
                        {errs.days}
                      </p>
                      <div className="ranges">
                        {f.times.map((t, i) => (
                          <div className="range" key={i}>
                            <Input
                              type="time"
                              aria-label="From"
                              value={t.from}
                              onChange={(e) => setTime(i, "from", e.target.value)}
                            />
                            <span className="sub">to</span>
                            <Input
                              type="time"
                              aria-label="To"
                              value={t.to}
                              onChange={(e) => setTime(i, "to", e.target.value)}
                            />
                            <button
                              className="pb"
                              type="button"
                              aria-label="Remove time range"
                              title="Remove"
                              onClick={() => set({ times: f.times.filter((_, n) => n !== i) })}
                            >
                              <Icon name="x" size={16} />
                            </button>
                          </div>
                        ))}
                        <button
                          className="link"
                          type="button"
                          onClick={() => set({ times: [...f.times, { from: "", to: "" }] })}
                        >
                          Add a time range
                        </button>
                      </div>
                      <p className="err" role="alert" hidden={!errs.times} data-for="times">
                        {errs.times}
                      </p>
                    </div>
                  </span>
                </label>
              </fieldset>
              <Labelled
                label="Timing"
                name="timing"
                hint="When each program starts after the one before ends."
                error={errs.timing}
              >
                <Select
                  name="timing"
                  options={(Object.keys(TIMING) as (keyof typeof TIMING)[]).map((t) => [
                    t,
                    TIMING[t],
                  ])}
                  value={f.timing}
                  onChange={(timing) => (
                    setPicked(true),
                    set({ timing: timing as typeof f.timing })
                  )}
                />
              </Labelled>
            </div>
          </div>
          <ErrorLine message={error} />
          <div className="row">
            {s ? (
              <button className="btn s danger" type="button" onClick={() => setDeleting(true)}>
                Delete station
              </button>
            ) : (
              <span />
            )}
            <div className="end">
              <Link className="btn s" to={back}>
                Cancel
              </Link>
              <button className="btn p" type="submit">
                Save
              </button>
            </div>
          </div>
        </form>
      </div>
      {s && deleting ? (
        <ConfirmDelete
          heading={`Delete ${s.name}?`}
          note="The station and its schedule go. What it plays stays in your library."
          act={() =>
            ok(api.DELETE("/stations/{stationId}", { params: { path: { stationId: s.id } } })).then(
              () => {
                void qc.invalidateQueries({ queryKey: ["stations"] });
                qc.removeQueries({ queryKey: ["station", s.id] });
                void navigate(`/${s.kind}?view=stations`);
              },
            )
          }
          onClose={() => setDeleting(false)}
        />
      ) : null}
      {dialog}
    </>
  );
}
